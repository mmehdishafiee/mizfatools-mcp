/**
 * Pure helper functions: pagination, normalisation and SEO analytics.
 * No network code here so it is easy to unit-test.
 */

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Search volume of a row, preferring Mizfa's own estimate and falling back to Google Ads volume. */
export const rowVolume = (r) => num(r.search_volume_miztols) || num(r.search_volume) || 0;

/** Difficulty 0..100 or null when unknown. */
export const rowDifficulty = (r) => (typeof r.difficulty === 'number' ? r.difficulty : null);

/** Rank as a positive integer, or 0 when unranked / unknown. */
export const rowRank = (r) => {
  const v = Number(r.rank);
  return Number.isFinite(v) && v >= 1 && v <= 100 ? Math.round(v) : 0;
};

/**
 * Approximate CTR by organic position (used only for directional traffic estimates).
 * Values are a conservative blend of widely published desktop/mobile CTR studies.
 */
export function ctrForRank(rank) {
  if (!rank || rank < 1) return 0;
  const table = [0.28, 0.15, 0.1, 0.07, 0.055, 0.045, 0.037, 0.03, 0.025, 0.02];
  if (rank <= 10) return table[rank - 1];
  if (rank <= 20) return 0.01;
  if (rank <= 50) return 0.003;
  return 0;
}

export const estimateTraffic = (row) => Math.round(rowVolume(row) * ctrForRank(rowRank(row)));

export function dedupeKeywords(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const kw = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!kw) continue;
    const key = kw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
  }
  return out;
}

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function countBy(list, fn) {
  const map = {};
  for (const item of list) {
    const key = fn(item);
    if (key === undefined || key === null || key === '') continue;
    map[key] = (map[key] || 0) + 1;
  }
  return map;
}

function topEntries(map, limit = 10) {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

/** Fetch every page of a paginated endpoint. `fetchPage(page)` must return `{ data: { rows, total } }`. */
export async function fetchAllPages(fetchPage, { maxPages = 50, maxRows = Infinity } = {}) {
  const rows = [];
  let total = 0;
  let pagesFetched = 0;
  let truncated = false;
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await fetchPage(page);
    const data = res?.data ?? {};
    const pageRows = Array.isArray(data.rows) ? data.rows : [];
    total = num(data.total) || total;
    pagesFetched += 1;
    rows.push(...pageRows);
    if (pageRows.length === 0) break;
    if (rows.length >= total) break;
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    if (page === maxPages) truncated = true;
  }
  if (rows.length > maxRows) rows.length = maxRows;
  return { rows, total, pages_fetched: pagesFetched, truncated };
}

/**
 * Summarise a list of tracked keywords for a domain (rows from /domains/keywords).
 * Rank buckets follow Google's 10-result pages; unranked = no rank in top 100.
 */
export function summarizeKeywords(rows) {
  const total = rows.length;
  const ranked = rows.filter((r) => rowRank(r) > 0);
  const buckets = {
    top_3: 0,
    positions_4_10: 0,
    positions_11_20: 0,
    positions_21_50: 0,
    positions_51_100: 0,
    unranked: 0,
  };
  let sumRank = 0;
  let sumDepth50 = 0;
  let sumDepth100 = 0;
  let estTraffic = 0;
  for (const r of rows) {
    const rank = rowRank(r);
    if (rank === 0) buckets.unranked += 1;
    else if (rank <= 3) buckets.top_3 += 1;
    else if (rank <= 10) buckets.positions_4_10 += 1;
    else if (rank <= 20) buckets.positions_11_20 += 1;
    else if (rank <= 50) buckets.positions_21_50 += 1;
    else buckets.positions_51_100 += 1;
    if (rank > 0) sumRank += rank;
    sumDepth50 += rank > 0 && rank <= 50 ? rank : 51;
    sumDepth100 += rank > 0 ? rank : 101;
    estTraffic += estimateTraffic(r);
  }
  const round = (n) => Math.round(n * 100) / 100;
  const avg = (sum, denom) => (denom > 0 ? round(sum / denom) : null);

  const cannibal = rows.filter((r) => r.have_cannibal === true);
  const conflicts = rows.filter((r) => r.have_conflict_with_landing_url === true);

  const movers = ranked
    .filter((r) => Number.isFinite(Number(r.change_rank)) && Number(r.change_rank) !== 0)
    .sort((a, b) => Math.abs(Number(b.change_rank)) - Math.abs(Number(a.change_rank)));

  const opportunities = rows
    .filter((r) => {
      const rank = rowRank(r);
      return rank >= 4 && rank <= 20 && rowVolume(r) > 0;
    })
    .sort((a, b) => rowVolume(b) - rowVolume(a));

  const topByVolume = [...rows].sort((a, b) => rowVolume(b) - rowVolume(a));

  return {
    keywords_total: total,
    ranked: ranked.length,
    unranked: buckets.unranked,
    rank_distribution: buckets,
    average_rank: {
      ranked_only: avg(sumRank, ranked.length),
      depth_50: avg(sumDepth50, total),
      depth_100: avg(sumDepth100, total),
    },
    estimated_monthly_traffic: estTraffic,
    estimated_traffic_note:
      'Directional estimate: Mizfa search volume × a generic CTR-by-position curve; not a forecast.',
    cannibalization: {
      keywords_with_cannibalization: cannibal.length,
      keywords_with_landing_url_conflict: conflicts.length,
      top: cannibal
        .sort((a, b) => rowVolume(b) - rowVolume(a))
        .slice(0, 10)
        .map(compactKeyword),
    },
    top_gainers: movers
      .filter((r) => Number(r.change_rank) > 0)
      .slice(0, 10)
      .map((r) => ({ ...compactKeyword(r), change_rank: Number(r.change_rank) })),
    top_losers: movers
      .filter((r) => Number(r.change_rank) < 0)
      .slice(0, 10)
      .map((r) => ({ ...compactKeyword(r), change_rank: Number(r.change_rank) })),
    low_hanging_fruit: opportunities.slice(0, 15).map(compactKeyword),
    top_by_volume: topByVolume.slice(0, 10).map(compactKeyword),
    device_split: countBy(rows, (r) => (Number(r.device_type) === 2 ? 'mobile' : 'desktop')),
    intent_distribution: countBy(rows, (r) => (Array.isArray(r.intent) ? r.intent.join('+') : r.intent)),
    location_distribution: countBy(rows, (r) => r.location || r.location_code),
  };
}

export function compactKeyword(r) {
  return {
    keyword: r.title ?? r.keyword,
    rank: rowRank(r) || null,
    previous_rank: Number(r.previous_rank) || null,
    change_rank: Number(r.change_rank) || 0,
    volume: rowVolume(r),
    difficulty: rowDifficulty(r),
    intent: r.intent ?? null,
    purpose: r.purpose ?? null,
    landing_url: r.landing_url ?? null,
    found_url: r.found_url ?? null,
    device: Number(r.device_type) === 2 ? 'mobile' : 'desktop',
  };
}

export function compactPlannerRow(r) {
  return {
    keyword: r.keyword,
    volume: rowVolume(r),
    search_volume: num(r.search_volume),
    difficulty: rowDifficulty(r),
    competition: r.competition ?? null,
    competition_index: r.competition_index ?? null,
    intent: r.intent ?? null,
    purpose: r.purpose ?? null,
    cpc_max: r.max_cost_per_click ?? null,
    cpc_min: r.min_cost_per_click ?? null,
    keyword_order: r.keyword_order ?? null,
  };
}

/** Summarise keyword-planner or search-volume rows. */
export function summarizeResearchRows(rows) {
  const volumes = rows.map(rowVolume);
  const difficulties = rows.map(rowDifficulty).filter((d) => d !== null);
  const sumVolume = volumes.reduce((a, b) => a + b, 0);
  const intents = countBy(rows, (r) => r.intent);
  const purposes = countBy(rows, (r) => r.purpose);
  const round = (n) => Math.round(n * 100) / 100;

  const scored = rows
    .map((r) => {
      const volume = rowVolume(r);
      const difficulty = rowDifficulty(r);
      const ease = difficulty === null ? 50 : 100 - difficulty;
      // Opportunity score: log-scaled volume × ease. Higher = better quick win.
      const score = Math.round(Math.log10(Math.max(volume, 1) + 1) * ease * 10) / 10;
      return { ...compactPlannerRow(r), opportunity_score: score };
    })
    .sort((a, b) => b.opportunity_score - a.opportunity_score);

  return {
    rows: rows.length,
    total_search_volume: sumVolume,
    average_volume: rows.length ? Math.round(sumVolume / rows.length) : 0,
    average_difficulty: difficulties.length ? round(difficulties.reduce((a, b) => a + b, 0) / difficulties.length) : null,
    intent_distribution: topEntries(intents),
    purpose_distribution: topEntries(purposes),
    top_opportunities: scored.slice(0, 20),
  };
}

export function formatSummaryText(title, summary) {
  return `${title}\n${JSON.stringify(summary, null, 2)}`;
}
