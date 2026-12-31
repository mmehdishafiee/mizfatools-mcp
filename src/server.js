import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { MizfaClient, MizfaError } from './client.js';
import {
  chunk,
  compactKeyword,
  compactPlannerRow,
  countBy,
  dedupeKeywords,
  fetchAllPages,
  num,
  rowDifficulty,
  rowRank,
  rowVolume,
  summarizeKeywords,
  summarizeResearchRows,
} from './analytics.js';

const SERVER_VERSION = '1.0.0';

const INSTRUCTIONS = `Mizfa Tools SEO MCP server (unofficial, open-source).

Wraps the official Mizfa Tools REST API (https://api.mizfa.tools, header X-API-Key):
- Domains & tracked keywords: /api/v1/domains, /api/v1/domains/keywords, /api/v1/domains/related
- Languages & locations: /api/v1/languages/get, /api/v1/locations/get
- Keyword planner: /api/v1/keyword_planner/live | task_post | task_ready
- Search volume: /api/v1/search_volume/live | task_post | task_ready

Hard limits per API key: max 1 request / 3s and 20 requests / minute. This server serialises and paces
every request automatically, so prefer the high-level tools (mizfa_keyword_research, mizfa_bulk_search_volume,
mizfa_domain_keywords_summary, mizfa_domain_opportunities) over many manual low-level calls.

Quotas are deducted from the Mizfa Tools plan (keyword planner / search volume / SERP calls) or AI wallet.
Requires MIZFA_API_KEY. Create one at https://panel.mizfa.tools/settings/api-key.

For panel-only tools (Site Audit, SERP, Backlinks, Page Speed, AI Tracker, GSC), use the official
Mizfa Tools MCP server at https://mcp.mizfa.tools/agents (OAuth) — this server covers the public REST API.`;

export function createServer({ client = new MizfaClient() } = {}) {
  const server = new McpServer(
    { name: 'mizfatools-mcp', version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );

  // ---------------------------------------------------------------- helpers
  const ok = (payload) => ({
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
  });

  const fail = (err) => {
    const payload =
      err instanceof MizfaError
        ? err.toJSON()
        : { error: err?.name || 'Error', message: err?.message || String(err) };
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
  };

  const guarded = (handler) => async (args) => {
    try {
      return ok(await handler(args));
    } catch (err) {
      return fail(err);
    }
  };

  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };

  // Shared schemas
  const sortSchema = z
    .object({
      column: z.string().describe('Column name to sort by, e.g. "url", "title", "rank", "search_volume"'),
      order: z.enum(['ASC', 'DESC']).default('DESC').describe('Sort direction'),
    })
    .optional()
    .describe('Optional sort: { column, order }');

  const filtersSchema = z
    .record(z.string(), z.any())
    .optional()
    .describe(
      'Optional filters object keyed by field name. Each field: { filterModes: [{ mode: "equals"|"notEquals"|"contains"|"like"|"startsWith"|"endsWith"|"greaterThan"|"greaterThanOrEqual"|"lessThan"|"lessThanOrEqual", value: string }], operator: "AND"|"OR" }. Example: { "url": { filterModes: [{ mode: "contains", value: "blog" }], operator: "AND" } }',
    );

  const columnsSchema = z
    .array(z.string())
    .optional()
    .describe('Optional whitelist of output fields to reduce payload size. Omit for all fields.');

  const langSchema = z.string().min(2).default('fa').describe('Language code, e.g. "fa" or "en"');
  const locSchema = z.string().min(2).default('ir').describe('Location code, e.g. "ir" or "us"');

  const cleanBody = (obj) => {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined && v !== null) out[k] = v;
    }
    return out;
  };

  // ------------------------------------------------------- API: domains
  server.registerTool(
    'mizfa_list_domains',
    {
      title: 'List tracked domains',
      description:
        'List the domains belonging to the account (POST /api/v1/domains). Returns rows [{id, url, show_name, slug}] and total. Max 100 per page. Use mizfa_find_domain to resolve a domain_id by name/URL.',
      inputSchema: {
        page: z.number().int().min(1).default(1).describe('Page number (1-based, max 100 domains per page)'),
        sort: sortSchema,
        filters: filtersSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ page, sort, filters }) => {
      const res = await client.post('/api/v1/domains', cleanBody({ page, sort, filters }));
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_list_domain_keywords',
    {
      title: 'List tracked keywords of a domain',
      description:
        'List tracked keywords for a domain_id (POST /api/v1/domains/keywords). Up to 100 rows per page; total is the full count. Rich fields: rank, previous_rank, best_rank, worst_rank, average_rank, change_rank, search_volume_miztols, difficulty, intent, purpose, landing_url, found_url, have_cannibal, have_conflict_with_landing_url, ranks_trand, etc. Use columns to keep output small.',
      inputSchema: {
        domain_id: z.string().min(1).describe('Domain id (from mizfa_list_domains / mizfa_find_domain)'),
        page: z.number().int().min(1).default(1).describe('Page number (max 100 keywords per page)'),
        sort: sortSchema,
        filters: filtersSchema,
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ domain_id, page, sort, filters, columns }) => {
      const res = await client.post(
        '/api/v1/domains/keywords',
        cleanBody({ domain_id, page, sort, filters, columns }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_list_related_keywords',
    {
      title: 'List related keywords of a domain',
      description:
        'List related keywords for a domain_id (POST /api/v1/domains/related). Up to 50 rows per page. Fields: related, words_count, importance, search_volume_miztols, language_code, location_code, trend_search_volume.',
      inputSchema: {
        domain_id: z.string().min(1).describe('Domain id'),
        page: z.number().int().min(1).default(1).describe('Page number (max 50 rows per page)'),
        sort: sortSchema,
        filters: filtersSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ domain_id, page, sort, filters }) => {
      const res = await client.post(
        '/api/v1/domains/related',
        cleanBody({ domain_id, page, sort, filters }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  // ------------------------------------------------ API: languages / locations
  let codeCache;
  async function loadCodes() {
    if (!codeCache || Date.now() - codeCache.at > 60 * 60 * 1000) {
      const [langs, locs] = await Promise.all([
        client.post('/api/v1/languages/get', {}),
        client.post('/api/v1/locations/get', {}),
      ]);
      codeCache = { at: Date.now(), languages: langs.data ?? [], locations: locs.data ?? [] };
    }
    return codeCache;
  }

  server.registerTool(
    'mizfa_get_languages',
    {
      title: 'List supported languages',
      description:
        'List all supported language codes (POST /api/v1/languages/get). Each item: {code, fa_name, en_name}. Needed for keyword_planner and search_volume language_code.',
      inputSchema: {},
      annotations: readOnly,
    },
    guarded(async () => {
      const res = await client.post('/api/v1/languages/get', {});
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_get_locations',
    {
      title: 'List supported locations',
      description:
        'List all supported location codes (POST /api/v1/locations/get). Each item: {code, fa_name, en_name}. Needed for keyword_planner and search_volume location_code.',
      inputSchema: {},
      annotations: readOnly,
    },
    guarded(async () => {
      const res = await client.post('/api/v1/locations/get', {});
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_lookup_codes',
    {
      title: 'Lookup language/location codes',
      description:
        'Search supported languages and locations by code or Persian/English name (cached for 1 hour). Use this to resolve a country/language name to the code expected by keyword_planner and search_volume.',
      inputSchema: {
        query: z.string().min(1).describe('Code or name to search, e.g. "ایران", "fa", "United States"'),
        kind: z.enum(['both', 'language', 'location']).default('both').describe('Restrict the search'),
      },
      annotations: readOnly,
    },
    guarded(async ({ query, kind }) => {
      const { languages, locations } = await loadCodes();
      const q = query.trim().toLowerCase();
      const match = (item) =>
        String(item.code).toLowerCase().includes(q) ||
        String(item.fa_name ?? '').toLowerCase().includes(q) ||
        String(item.en_name ?? '').toLowerCase().includes(q);
      return {
        query,
        languages: kind === 'location' ? [] : languages.filter(match),
        locations: kind === 'language' ? [] : locations.filter(match),
      };
    }),
  );

  // ------------------------------------------------ API: keyword planner
  server.registerTool(
    'mizfa_keyword_planner_live',
    {
      title: 'Keyword planner (live)',
      description:
        'Run the keyword planner synchronously and get up to 100 keyword ideas immediately (POST /api/v1/keyword_planner/live). Rows include search_volume, search_volume_miztols, competition, competition_index, difficulty, intent, purpose, CPC, CTR, trend. For more than 100 results use mizfa_keyword_planner_task_post + task_ready, or simply mizfa_keyword_research with mode="deep".',
      inputSchema: {
        keyword: z.string().min(1).describe('Seed keyword'),
        language_code: langSchema,
        location_code: locSchema,
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ keyword, language_code, location_code, columns }) => {
      const res = await client.post(
        '/api/v1/keyword_planner/live',
        cleanBody({ keyword, language_code, location_code, columns }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_keyword_planner_task_post',
    {
      title: 'Keyword planner (queue task)',
      description:
        'Queue a keyword planner task (POST /api/v1/keyword_planner/task_post). Returns data.task_id only. Poll with mizfa_keyword_planner_task_ready. Use for more than 100 results or paginated output.',
      inputSchema: {
        keyword: z.string().min(1).describe('Seed keyword'),
        language_code: langSchema,
        location_code: locSchema,
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ keyword, language_code, location_code, columns }) => {
      const res = await client.post(
        '/api/v1/keyword_planner/task_post',
        cleanBody({ keyword, language_code, location_code, columns }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_keyword_planner_task_ready',
    {
      title: 'Keyword planner (task result)',
      description:
        'Fetch status and paginated results of a keyword planner task (POST /api/v1/keyword_planner/task_ready). Pass task_id from task_post; use page/perPage to paginate. data.status is typically "finished".',
      inputSchema: {
        task_id: z.string().min(1).describe('Task id returned by task_post'),
        page: z.number().int().min(1).default(1).describe('Page number'),
        perPage: z.number().int().min(1).max(200).default(50).describe('Rows per page'),
        sort: sortSchema,
        filters: z.record(z.string(), z.any()).optional().describe('Optional filters object'),
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ task_id, page, perPage, sort, filters, columns }) => {
      const res = await client.post(
        '/api/v1/keyword_planner/task_ready',
        cleanBody({ task_id, page, perPage, sort, filters, columns }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  // ------------------------------------------------ API: search volume
  server.registerTool(
    'mizfa_search_volume_live',
    {
      title: 'Search volume (live)',
      description:
        'Get search volume synchronously for 1–100 keywords in one request (POST /api/v1/search_volume/live). For more keywords or auto-chunking use mizfa_bulk_search_volume.',
      inputSchema: {
        keywords: z.array(z.string().min(1)).min(1).max(100).describe('1 to 100 keywords'),
        language_code: langSchema,
        location_code: locSchema,
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ keywords, language_code, location_code, columns }) => {
      const res = await client.post(
        '/api/v1/search_volume/live',
        cleanBody({ keywords, language_code, location_code, columns }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_search_volume_task_post',
    {
      title: 'Search volume (queue task)',
      description:
        'Queue a search volume task for 1–200 keywords (POST /api/v1/search_volume/task_post). Returns data.task_id. Poll with mizfa_search_volume_task_ready.',
      inputSchema: {
        keywords: z.array(z.string().min(1)).min(1).max(200).describe('1 to 200 keywords'),
        language_code: langSchema,
        location_code: locSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ keywords, language_code, location_code }) => {
      const res = await client.post(
        '/api/v1/search_volume/task_post',
        cleanBody({ keywords, language_code, location_code }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  server.registerTool(
    'mizfa_search_volume_task_ready',
    {
      title: 'Search volume (task result)',
      description:
        'Fetch status and paginated results of a search volume task (POST /api/v1/search_volume/task_ready). Pass task_id from task_post; use page/perPage to paginate.',
      inputSchema: {
        task_id: z.string().min(1).describe('Task id returned by task_post'),
        page: z.number().int().min(1).default(1).describe('Page number'),
        perPage: z.number().int().min(1).max(200).default(50).describe('Rows per page'),
        sort: sortSchema,
        filters: z.record(z.string(), z.any()).optional().describe('Optional filters object'),
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ task_id, page, perPage, sort, filters, columns }) => {
      const res = await client.post(
        '/api/v1/search_volume/task_ready',
        cleanBody({ task_id, page, perPage, sort, filters, columns }),
      );
      return { data: res.data, msg: res.msg, code: res.code };
    }),
  );

  // ------------------------------------------------------- Expert tools
  server.registerTool(
    'mizfa_find_domain',
    {
      title: 'Find domain id by name/URL',
      description:
        'Resolve a domain name, URL or slug to its domain_id (and show_name/url). Fetches the account domains (up to 10 pages) and matches case-insensitively. Run this first when the user names a site instead of giving a domain_id.',
      inputSchema: {
        query: z.string().min(1).describe('Domain name, URL, slug or id, e.g. "example.com"'),
        limit: z.number().int().min(1).max(50).default(10).describe('Max matches to return'),
      },
      annotations: readOnly,
    },
    guarded(async ({ query, limit }) => {
      const all = await fetchAllPages(
        (page) => client.post('/api/v1/domains', { page }),
        { maxPages: 10, maxRows: 1000 },
      );
      const q = query.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
      const norm = (s) => String(s ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
      const matches = all.rows.filter(
        (d) =>
          norm(d.url) === q ||
          norm(d.url).includes(q) ||
          norm(d.show_name).includes(q) ||
          norm(d.slug).includes(q) ||
          String(d.id) === query.trim(),
      );
      return {
        query,
        matches: matches.slice(0, limit),
        total_domains_scanned: all.rows.length,
        account_total: all.total,
        truncated: all.truncated,
      };
    }),
  );

  server.registerTool(
    'mizfa_domain_keywords_summary',
    {
      title: 'Domain keyword performance summary',
      description:
        'Fetch all tracked keywords of a domain (auto-paginated) and compute an SEO summary: rank distribution (top3 / 4-10 / 11-20 / 21-50 / 51-100 / unranked), average rank (ranked-only, depth-50, depth-100), estimated monthly traffic (directional), cannibalization and landing-url conflicts, top gainers/losers, low-hanging fruit (positions 4–20), top keywords by volume, device/intent/location splits. Ideal first call for any domain analysis.',
      inputSchema: {
        domain_id: z.string().min(1).describe('Domain id'),
        max_pages: z.number().int().min(1).max(100).default(50).describe('Safety cap on pages fetched (100 keywords/page)'),
        max_keywords: z.number().int().min(1).max(10000).default(5000).describe('Safety cap on keywords analysed'),
        include_rows: z.boolean().default(false).describe('Include the raw keyword rows in the response (large)'),
      },
      annotations: readOnly,
    },
    guarded(async ({ domain_id, max_pages, max_keywords, include_rows }) => {
      const all = await fetchAllPages(
        (page) => client.post('/api/v1/domains/keywords', { domain_id, page }),
        { maxPages: max_pages, maxRows: max_keywords },
      );
      const summary = summarizeKeywords(all.rows);
      return {
        domain_id,
        total_reported_by_api: all.total,
        fetched: all.rows.length,
        truncated: all.truncated || all.rows.length < all.total,
        summary,
        ...(include_rows ? { rows: all.rows } : {}),
      };
    }),
  );

  server.registerTool(
    'mizfa_domain_opportunities',
    {
      title: 'Domain SEO opportunities (quick wins)',
      description:
        'Scan all tracked keywords of a domain and return prioritised opportunities: low-hanging fruit (positions 4–20 with volume, filtered by max difficulty / min volume), cannibalization keywords, landing-url conflicts, biggest gainers/losers, and striking-distance keywords. Each opportunity gets an opportunity_score = log10(volume+1) × (1 − difficulty/100) × position factor.',
      inputSchema: {
        domain_id: z.string().min(1).describe('Domain id'),
        rank_min: z.number().int().min(1).max(100).default(4).describe('Minimum current rank for opportunities'),
        rank_max: z.number().int().min(1).max(100).default(20).describe('Maximum current rank for opportunities'),
        min_volume: z.number().min(0).default(0).describe('Minimum search volume'),
        max_difficulty: z.number().min(0).max(100).default(100).describe('Maximum keyword difficulty (0–100)'),
        limit: z.number().int().min(1).max(200).default(30).describe('Max opportunities returned'),
        max_pages: z.number().int().min(1).max(100).default(50).describe('Safety cap on pages fetched'),
        max_keywords: z.number().int().min(1).max(10000).default(5000).describe('Safety cap on keywords analysed'),
      },
      annotations: readOnly,
    },
    guarded(async ({ domain_id, rank_min, rank_max, min_volume, max_difficulty, limit, max_pages, max_keywords }) => {
      const all = await fetchAllPages(
        (page) => client.post('/api/v1/domains/keywords', { domain_id, page }),
        { maxPages: max_pages, maxRows: max_keywords },
      );
      const rows = all.rows;
      const inRange = rows.filter((r) => {
        const rank = rowRank(r);
        if (rank < rank_min || rank > rank_max) return false;
        if (rowVolume(r) < min_volume) return false;
        const diff = rowDifficulty(r);
        if (diff !== null && diff > max_difficulty) return false;
        return true;
      });
      const scored = inRange
        .map((r) => {
          const rank = rowRank(r);
          const volume = rowVolume(r);
          const diff = rowDifficulty(r);
          const ease = diff === null ? 0.5 : 1 - diff / 100;
          const positionFactor = rank <= 10 ? 1 : 0.8;
          const score = Math.round(Math.log10(volume + 1) * ease * positionFactor * 100) / 10;
          return { ...compactKeyword(r), opportunity_score: score };
        })
        .sort((a, b) => b.opportunity_score - a.opportunity_score);

      const cannibal = rows.filter((r) => r.have_cannibal === true);
      const conflicts = rows.filter((r) => r.have_conflict_with_landing_url === true);
      const movers = rows
        .filter((r) => rowRank(r) > 0 && Number.isFinite(Number(r.change_rank)) && Number(r.change_rank) !== 0)
        .sort((a, b) => Math.abs(Number(b.change_rank)) - Math.abs(Number(a.change_rank)));

      return {
        domain_id,
        scanned: rows.length,
        total_reported_by_api: all.total,
        truncated: all.truncated || rows.length < all.total,
        filters: { rank_min, rank_max, min_volume, max_difficulty },
        opportunities: scored.slice(0, limit),
        opportunities_count: scored.length,
        cannibalization: {
          count: cannibal.length,
          keywords: cannibal.sort((a, b) => rowVolume(b) - rowVolume(a)).slice(0, limit).map(compactKeyword),
        },
        landing_url_conflicts: {
          count: conflicts.length,
          keywords: conflicts.sort((a, b) => rowVolume(b) - rowVolume(a)).slice(0, limit).map(compactKeyword),
        },
        top_gainers: movers
          .filter((r) => Number(r.change_rank) > 0)
          .slice(0, 15)
          .map((r) => ({ ...compactKeyword(r), change_rank: Number(r.change_rank) })),
        top_losers: movers
          .filter((r) => Number(r.change_rank) < 0)
          .slice(0, 15)
          .map((r) => ({ ...compactKeyword(r), change_rank: Number(r.change_rank) })),
      };
    }),
  );

  async function waitForTask(kind, taskId, { perPage = 100, maxPages = 20, maxWaitSeconds = 120, pollSeconds = 4 } = {}) {
    const postPath =
      kind === 'planner' ? '/api/v1/keyword_planner/task_ready' : '/api/v1/search_volume/task_ready';
    const deadline = Date.now() + maxWaitSeconds * 1000;
    let last;
    let pages = [];
    let timedOut = false;
    const pending = new Set(['pending', 'processing', 'queued', 'running', 'in_progress', 'in-progress', 'started', 'waiting']);

    for (;;) {
      last = await client.post(postPath, { task_id: taskId, page: 1, perPage });
      const data = last.data ?? {};
      const status = String(data.status ?? '').toLowerCase();
      const ready = status === '' || status === 'finished' || status === 'completed' || status === 'done' || status === 'success' || !pending.has(status);
      if (ready && Array.isArray(data.rows) && data.rows.length > 0) break;
      if (ready && status && !pending.has(status)) break;
      if (Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      await new Promise((r) => setTimeout(r, pollSeconds * 1000));
    }

    pages = Array.isArray(last?.data?.rows) ? last.data.rows : [];
    const total = num(last?.data?.total) || pages.length;
    if (!timedOut) {
      for (let page = 2; page <= maxPages && pages.length < total; page += 1) {
        const res = await client.post(postPath, { task_id: taskId, page, perPage });
        const rows = Array.isArray(res.data?.rows) ? res.data.rows : [];
        if (rows.length === 0) break;
        pages.push(...rows);
        last = res;
      }
    }
    return { data: last?.data ?? {}, rows: pages, timed_out: timedOut, truncated: pages.length < total && !timedOut };
  }

  server.registerTool(
    'mizfa_keyword_research',
    {
      title: 'Keyword research (planner + filters + scoring)',
      description:
        'Expert keyword research in one call. Runs the keyword planner for a seed keyword: mode="live" returns up to 100 ideas immediately; mode="deep" queues a task, polls until finished and fetches all pages (up to max_rows). Then filters by min_volume / max_difficulty / intent, scores every keyword (opportunity_score = log10(volume+1) × ease), and returns summary + top rows. Use this instead of calling planner endpoints manually.',
      inputSchema: {
        keyword: z.string().min(1).describe('Seed keyword'),
        language_code: langSchema,
        location_code: locSchema,
        mode: z.enum(['live', 'deep']).default('live').describe('live = up to 100 results now; deep = queued task, all results'),
        min_volume: z.number().min(0).default(0).describe('Minimum search volume filter'),
        max_difficulty: z.number().min(0).max(100).default(100).describe('Maximum difficulty filter (0–100)'),
        intent: z.array(z.string()).optional().describe('Optional intent filter, e.g. ["C"] or ["I","C"]'),
        limit: z.number().int().min(1).max(200).default(50).describe('Max rows returned'),
        max_rows: z.number().int().min(100).max(5000).default(2000).describe('Deep mode: max rows to fetch'),
        max_wait_seconds: z.number().int().min(10).max(600).default(120).describe('Deep mode: max seconds to wait for the task'),
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ keyword, language_code, location_code, mode, min_volume, max_difficulty, intent, limit, max_rows, max_wait_seconds, columns }) => {
      let allRows;
      let meta;
      let timedOut = false;
      let taskId;
      if (mode === 'live') {
        const res = await client.post(
          '/api/v1/keyword_planner/live',
          cleanBody({ keyword, language_code, location_code, columns }),
        );
        const data = res.data ?? {};
        allRows = Array.isArray(data.rows) ? data.rows : [];
        taskId = data.task_id;
        meta = {
          task_id: taskId,
          num_of_keywords: data.num_of_keywords,
          sum_of_search_volumes: data.sum_of_search_volumes,
          ctr_rank_one_desktop: data.ctr_rank_one_desktop,
          ctr_rank_one_mobile: data.ctr_rank_one_mobile,
          max_cost_per_click: data.max_cost_per_click,
          min_cost_per_click: data.min_cost_per_click,
          status: data.status,
        };
      } else {
        const posted = await client.post(
          '/api/v1/keyword_planner/task_post',
          cleanBody({ keyword, language_code, location_code, columns }),
        );
        taskId = posted.data?.task_id;
        if (!taskId) throw new Error('task_post did not return a task_id');
        const perPage = 100;
        const maxPages = Math.max(1, Math.ceil(max_rows / perPage));
        const result = await waitForTask('planner', taskId, { perPage, maxPages, maxWaitSeconds: max_wait_seconds });
        allRows = result.rows;
        timedOut = result.timed_out;
        meta = {
          task_id: taskId,
          num_of_keywords: result.data?.num_of_keywords,
          sum_of_search_volumes: result.data?.sum_of_search_volumes,
          ctr_rank_one_desktop: result.data?.ctr_rank_one_desktop,
          ctr_rank_one_mobile: result.data?.ctr_rank_one_mobile,
          max_cost_per_click: result.data?.max_cost_per_click,
          min_cost_per_click: result.data?.min_cost_per_click,
          status: result.data?.status,
        };
      }

      const intents = (intent || []).map((s) => String(s).toUpperCase());
      const filtered = allRows.filter((r) => {
        if (rowVolume(r) < min_volume) return false;
        const diff = rowDifficulty(r);
        if (diff !== null && diff > max_difficulty) return false;
        if (intents.length > 0) {
          const rowIntents = (Array.isArray(r.intent) ? r.intent : [r.intent]).filter(Boolean).map((x) => String(x).toUpperCase());
          if (!rowIntents.some((x) => intents.includes(x))) return false;
        }
        return true;
      });

      const summary = summarizeResearchRows(filtered);
      return {
        keyword,
        language_code,
        location_code,
        mode,
        task_id: taskId,
        timed_out: timedOut,
        fetched_rows: allRows.length,
        filtered_rows: filtered.length,
        meta,
        filters: { min_volume, max_difficulty, intent: intents },
        summary,
        rows: summary.top_opportunities.slice(0, limit),
      };
    }),
  );

  server.registerTool(
    'mizfa_bulk_search_volume',
    {
      title: 'Bulk search volume (auto-chunked)',
      description:
        'Get search volume for an arbitrary keyword list. Deduplicates and normalises keywords, splits them into chunks of 100 and calls /api/v1/search_volume/live for each chunk with automatic rate-limit pacing (max 1 req/3s, 20 req/min), then merges rows. Handles up to 1000 keywords. Returns per-keyword rows plus totals (sum volume, intent split, missing keywords).',
      inputSchema: {
        keywords: z.array(z.string().min(1)).min(1).max(1000).describe('Keyword list (1–1000 items; duplicates are removed)'),
        language_code: langSchema,
        location_code: locSchema,
        include_rows: z.boolean().default(true).describe('Return merged rows (false = summary only)'),
        columns: columnsSchema,
      },
      annotations: readOnly,
    },
    guarded(async ({ keywords, language_code, location_code, include_rows, columns }) => {
      const unique = dedupeKeywords(keywords);
      const chunks = chunk(unique, 100);
      const rows = [];
      const chunkSummaries = [];
      const errors = [];
      for (let i = 0; i < chunks.length; i += 1) {
        try {
          const res = await client.post(
            '/api/v1/search_volume/live',
            cleanBody({ keywords: chunks[i], language_code, location_code, columns }),
          );
          const data = res.data ?? {};
          const chunkRows = Array.isArray(data.rows) ? data.rows : [];
          rows.push(...chunkRows);
          chunkSummaries.push({
            chunk: i + 1,
            requested: chunks[i].length,
            returned: chunkRows.length,
            total_search_volume: num(data.sum_of_search_volumes),
            task_id: data.task_id,
          });
        } catch (err) {
          errors.push({ chunk: i + 1, keywords: chunks[i].length, error: err?.message || String(err), code: err?.code ?? null });
          if (err instanceof MizfaError && err.code === 'NO_API_KEY') break;
        }
      }
      const returnedKeywords = new Set(rows.map((r) => String(r.keyword ?? '').toLowerCase()));
      const missing = unique.filter((k) => !returnedKeywords.has(k.toLowerCase()));
      const totalVolume = rows.reduce((a, r) => a + num(r.search_volume), 0);
      const totalVolumeMizfa = rows.reduce((a, r) => a + num(r.search_volume_miztols), 0);
      return {
        language_code,
        location_code,
        requested: keywords.length,
        deduped: unique.length,
        chunks: chunks.length,
        returned: rows.length,
        missing_count: missing.length,
        missing_keywords: missing.slice(0, 100),
        total_search_volume: totalVolume,
        total_search_volume_miztols: totalVolumeMizfa,
        intent_distribution: countBy(rows, (r) => r.intent),
        chunk_summaries: chunkSummaries,
        errors,
        ...(include_rows ? { rows } : {}),
      };
    }),
  );

  server.registerTool(
    'mizfa_list_all_related_keywords',
    {
      title: 'All related keywords of a domain (auto-paginated)',
      description:
        'Fetch all related keywords of a domain across pages (POST /api/v1/domains/related), with optional sorting and filtering. Returns rows plus total/truncated flags. Related keywords are great for FAQ questions and long-tail ideation.',
      inputSchema: {
        domain_id: z.string().min(1).describe('Domain id'),
        max_pages: z.number().int().min(1).max(100).default(20).describe('Safety cap on pages (50 rows/page)'),
        max_rows: z.number().int().min(1).max(5000).default(1000).describe('Safety cap on rows'),
        sort: sortSchema,
        filters: filtersSchema,
        min_volume: z.number().min(0).default(0).describe('Client-side minimum search_volume_miztols filter'),
      },
      annotations: readOnly,
    },
    guarded(async ({ domain_id, max_pages, max_rows, sort, filters, min_volume }) => {
      const all = await fetchAllPages(
        (page) => client.post('/api/v1/domains/related', cleanBody({ domain_id, page, sort, filters })),
        { maxPages: max_pages, maxRows: max_rows },
      );
      const rows = min_volume > 0 ? all.rows.filter((r) => num(r.search_volume_miztols) >= min_volume) : all.rows;
      return {
        domain_id,
        total_reported_by_api: all.total,
        fetched: all.rows.length,
        returned: rows.length,
        truncated: all.truncated || all.rows.length < all.total,
        rows,
      };
    }),
  );

  return server;
}
