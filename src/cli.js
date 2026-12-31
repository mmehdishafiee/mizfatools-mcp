#!/usr/bin/env node
/**
 * mizfa — small CLI around the Mizfa Tools REST API.
 * Useful for debugging / scripting outside MCP clients.
 *
 *   export MIZFA_API_KEY=...
 *   mizfa languages
 *   mizfa domains
 *   mizfa find-domain example.com
 *   mizfa summary <domain_id>
 *   mizfa planner "خرید کفش" --deep --limit 20
 *   mizfa volume "کفش چرم" "کفش ورزشی"
 */
import { readFileSync } from 'node:fs';
import { MizfaClient, MizfaError } from './client.js';
import {
  chunk,
  dedupeKeywords,
  fetchAllPages,
  summarizeKeywords,
  summarizeResearchRows,
} from './analytics.js';

const argv = process.argv.slice(2);
const command = argv[0];

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

const out = (obj) => process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);

function usage() {
  console.log(`mizfa — CLI for Mizfa Tools API (https://api.mizfa.tools)

Env:
  MIZFA_API_KEY   required. Create at https://panel.mizfa.tools/settings/api-key

Commands:
  languages
  locations
  lookup <query>
  domains [--page N]
  find-domain <query>
  keywords <domain_id> [--page N] [--columns a,b,c]
  related <domain_id> [--page N]
  summary <domain_id>
  opportunities <domain_id> [--rank-min 4] [--rank-max 20] [--min-volume 0] [--max-difficulty 100] [--limit 30]
  planner <keyword> [--lang fa] [--loc ir] [--deep] [--min-volume 0] [--max-difficulty 100] [--limit 50]
  volume <kw...> [--file keywords.txt] [--lang fa] [--loc ir]
  call <path> [json-body]

Output is JSON. Rate limits (20/min, 1/3s) are enforced automatically.`);
}

async function main() {
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    usage();
    return;
  }
  const client = new MizfaClient();
  const { flags, positional } = parseFlags(argv.slice(1));

  switch (command) {
    case 'languages': {
      out((await client.post('/api/v1/languages/get', {})).data);
      return;
    }
    case 'locations': {
      out((await client.post('/api/v1/locations/get', {})).data);
      return;
    }
    case 'lookup': {
      const q = String(positional[0] || '').toLowerCase();
      const [langs, locs] = await Promise.all([
        client.post('/api/v1/languages/get', {}),
        client.post('/api/v1/locations/get', {}),
      ]);
      const match = (i) =>
        String(i.code).toLowerCase().includes(q) ||
        String(i.fa_name || '').toLowerCase().includes(q) ||
        String(i.en_name || '').toLowerCase().includes(q);
      out({ languages: (langs.data || []).filter(match), locations: (locs.data || []).filter(match) });
      return;
    }
    case 'domains': {
      out(await client.post('/api/v1/domains', { page: Number(flags.page || 1) }));
      return;
    }
    case 'find-domain': {
      const query = String(positional[0] || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
      const all = await fetchAllPages((page) => client.post('/api/v1/domains', { page }), { maxPages: 10 });
      out(all.rows.filter((d) => JSON.stringify(d).toLowerCase().includes(query)));
      return;
    }
    case 'keywords': {
      const domain_id = positional[0];
      if (!domain_id) throw new Error('domain_id is required');
      const body = { domain_id, page: Number(flags.page || 1) };
      if (flags.columns) body.columns = String(flags.columns).split(',').map((s) => s.trim()).filter(Boolean);
      out(await client.post('/api/v1/domains/keywords', body));
      return;
    }
    case 'related': {
      const domain_id = positional[0];
      if (!domain_id) throw new Error('domain_id is required');
      out(await client.post('/api/v1/domains/related', { domain_id, page: Number(flags.page || 1) }));
      return;
    }
    case 'summary': {
      const domain_id = positional[0];
      if (!domain_id) throw new Error('domain_id is required');
      const all = await fetchAllPages((page) => client.post('/api/v1/domains/keywords', { domain_id, page }), {
        maxPages: 50,
        maxRows: 5000,
      });
      out({ domain_id, fetched: all.rows.length, total: all.total, truncated: all.truncated, summary: summarizeKeywords(all.rows) });
      return;
    }
    case 'opportunities': {
      const domain_id = positional[0];
      if (!domain_id) throw new Error('domain_id is required');
      const rankMin = Number(flags['rank-min'] || 4);
      const rankMax = Number(flags['rank-max'] || 20);
      const minVolume = Number(flags['min-volume'] || 0);
      const maxDifficulty = Number(flags['max-difficulty'] || 100);
      const limit = Number(flags.limit || 30);
      const all = await fetchAllPages((page) => client.post('/api/v1/domains/keywords', { domain_id, page }), {
        maxPages: 50,
        maxRows: 5000,
      });
      const scored = all.rows
        .filter((r) => {
          const rank = Number(r.rank) || 0;
          const vol = Number(r.search_volume_miztols) || Number(r.search_volume) || 0;
          const diff = typeof r.difficulty === 'number' ? r.difficulty : null;
          return rank >= rankMin && rank <= rankMax && vol >= minVolume && (diff === null || diff <= maxDifficulty);
        })
        .map((r) => {
          const rank = Number(r.rank);
          const vol = Number(r.search_volume_miztols) || Number(r.search_volume) || 0;
          const diff = typeof r.difficulty === 'number' ? r.difficulty : null;
          const ease = diff === null ? 0.5 : 1 - diff / 100;
          const score = Math.round(Math.log10(vol + 1) * ease * (rank <= 10 ? 1 : 0.8) * 100) / 10;
          return { keyword: r.title, rank, volume: vol, difficulty: diff, intent: r.intent, landing_url: r.landing_url, opportunity_score: score };
        })
        .sort((a, b) => b.opportunity_score - a.opportunity_score);
      out({ domain_id, scanned: all.rows.length, opportunities: scored.slice(0, limit) });
      return;
    }
    case 'planner': {
      const keyword = positional.join(' ');
      if (!keyword) throw new Error('keyword is required');
      const language_code = String(flags.lang || 'fa');
      const location_code = String(flags.loc || 'ir');
      const min_volume = Number(flags['min-volume'] || 0);
      const max_difficulty = Number(flags['max-difficulty'] || 100);
      const limit = Number(flags.limit || 50);
      let rows;
      let meta = {};
      if (flags.deep) {
        const posted = await client.post('/api/v1/keyword_planner/task_post', { keyword, language_code, location_code });
        const task_id = posted.data?.task_id;
        if (!task_id) throw new Error('task_post did not return task_id');
        rows = [];
        let total = 0;
        for (let page = 1; page <= 20; page += 1) {
          let res;
          for (let attempt = 0; attempt < 30; attempt += 1) {
            res = await client.post('/api/v1/keyword_planner/task_ready', { task_id, page: 1, perPage: 100 });
            const status = String(res.data?.status || '').toLowerCase();
            if (!status || status === 'finished' || status === 'completed' || status === 'done') break;
            await new Promise((r) => setTimeout(r, 4000));
          }
          if (page === 1) {
            rows = res.data?.rows || [];
            total = Number(res.data?.total) || rows.length;
            meta = { task_id, status: res.data?.status, num_of_keywords: res.data?.num_of_keywords };
          } else {
            const pageRes = await client.post('/api/v1/keyword_planner/task_ready', { task_id, page, perPage: 100 });
            const pageRows = pageRes.data?.rows || [];
            if (pageRows.length === 0) break;
            rows.push(...pageRows);
          }
          if (rows.length >= total) break;
        }
      } else {
        const res = await client.post('/api/v1/keyword_planner/live', { keyword, language_code, location_code });
        rows = res.data?.rows || [];
        meta = { task_id: res.data?.task_id, num_of_keywords: res.data?.num_of_keywords };
      }
      const filtered = rows.filter((r) => {
        const vol = Number(r.search_volume_miztols) || Number(r.search_volume) || 0;
        const diff = typeof r.difficulty === 'number' ? r.difficulty : null;
        return vol >= min_volume && (diff === null || diff <= max_difficulty);
      });
      const summary = summarizeResearchRows(filtered);
      out({ keyword, language_code, location_code, meta, fetched: rows.length, filtered: filtered.length, summary, rows: summary.top_opportunities.slice(0, limit) });
      return;
    }
    case 'volume': {
      let keywords = positional;
      if (flags.file) {
        keywords = keywords.concat(
          readFileSync(String(flags.file), 'utf8')
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean),
        );
      }
      const unique = dedupeKeywords(keywords);
      if (unique.length === 0) throw new Error('provide keywords as arguments or --file');
      const language_code = String(flags.lang || 'fa');
      const location_code = String(flags.loc || 'ir');
      const rows = [];
      for (const part of chunk(unique, 100)) {
        const res = await client.post('/api/v1/search_volume/live', { keywords: part, language_code, location_code });
        rows.push(...(res.data?.rows || []));
      }
      out({
        requested: unique.length,
        returned: rows.length,
        total_search_volume: rows.reduce((a, r) => a + (Number(r.search_volume) || 0), 0),
        rows,
      });
      return;
    }
    case 'call': {
      const path = positional[0];
      if (!path) throw new Error('path is required, e.g. /api/v1/domains');
      const body = positional[1] ? JSON.parse(positional[1]) : {};
      out(await client.post(path, body));
      return;
    }
    default:
      usage();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  if (err instanceof MizfaError) {
    console.error(JSON.stringify(err.toJSON(), null, 2));
  } else {
    console.error(err?.stack || String(err));
  }
  process.exit(1);
});
