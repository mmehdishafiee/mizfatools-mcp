import assert from 'node:assert/strict';
import { RateLimiter, MizfaClient, MizfaError } from '../src/client.js';
import {
  ctrForRank,
  dedupeKeywords,
  estimateTraffic,
  fetchAllPages,
  rowRank,
  summarizeKeywords,
  summarizeResearchRows,
} from '../src/analytics.js';

// --- dedupe / normalize
assert.deepEqual(dedupeKeywords([' a ', 'A', 'b  c', '', 'b c']), ['a', 'b c']);

// --- rank parsing
assert.equal(rowRank({ rank: 0 }), 0);
assert.equal(rowRank({ rank: '7' }), 7);
assert.equal(rowRank({ rank: 101 }), 0);
assert.equal(rowRank({ rank: null }), 0);

// --- CTR / traffic
assert.equal(ctrForRank(1), 0.28);
assert.equal(ctrForRank(0), 0);
assert.equal(estimateTraffic({ rank: 1, search_volume_miztols: 1000 }), 280);

// --- keyword summary
const rows = [
  { title: 'k1', rank: 1, search_volume_miztols: 1000, difficulty: 20, intent: ['C'], device_type: 1 },
  { title: 'k2', rank: 7, search_volume_miztols: 500, difficulty: 30, intent: ['I'], device_type: 2, change_rank: 5 },
  { title: 'k3', rank: 15, search_volume_miztols: 200, difficulty: 10, intent: ['C'], device_type: 1, change_rank: -3, have_cannibal: true },
  { title: 'k4', rank: 0, search_volume_miztols: 100, difficulty: null, intent: ['N'], device_type: 1, have_conflict_with_landing_url: true },
];
const s = summarizeKeywords(rows);
assert.equal(s.keywords_total, 4);
assert.equal(s.ranked, 3);
assert.equal(s.unranked, 1);
assert.equal(s.rank_distribution.top_3, 1);
assert.equal(s.rank_distribution.positions_4_10, 1);
assert.equal(s.rank_distribution.positions_11_20, 1);
assert.equal(s.rank_distribution.unranked, 1);
assert.equal(s.average_rank.ranked_only, 7.67);
assert.equal(s.average_rank.depth_50, 18.5); // (1+7+15+51)/4
assert.equal(s.cannibalization.keywords_with_cannibalization, 1);
assert.equal(s.cannibalization.keywords_with_landing_url_conflict, 1);
assert.equal(s.top_gainers[0].keyword, 'k2');
assert.equal(s.top_losers[0].keyword, 'k3');
assert.equal(s.low_hanging_fruit[0].keyword, 'k2'); // rank 7, volume 500
assert.equal(s.low_hanging_fruit[1].keyword, 'k3'); // rank 15, volume 200
assert.equal(s.device_split.mobile, 1);

// --- research summary scoring
const research = summarizeResearchRows([
  { keyword: 'easy', search_volume_miztols: 1000, difficulty: 10, intent: 'C' },
  { keyword: 'hard', search_volume_miztols: 1000, difficulty: 90, intent: 'I' },
]);
assert.equal(research.rows, 2);
assert.equal(research.total_search_volume, 2000);
assert.equal(research.top_opportunities[0].keyword, 'easy');

// --- fetchAllPages
const pages = {
  1: { data: { rows: [1, 2], total: 5 } },
  2: { data: { rows: [3, 4], total: 5 } },
  3: { data: { rows: [5], total: 5 } },
};
const all = await fetchAllPages(async (p) => pages[p], { maxPages: 10 });
assert.deepEqual(all.rows, [1, 2, 3, 4, 5]);
assert.equal(all.total, 5);
assert.equal(all.truncated, false);

// --- RateLimiter with fake clock
{
  let now = 0;
  const slept = [];
  const limiter = new RateLimiter({
    minIntervalMs: 3000,
    maxPerMinute: 20,
    now: () => now,
    sleepImpl: async (ms) => {
      slept.push(ms);
      now += ms;
    },
  });
  const times = [];
  for (let i = 0; i < 21; i += 1) {
    await limiter.run(async () => times.push(now));
  }
  for (let i = 1; i < times.length; i += 1) {
    assert.ok(times[i] - times[i - 1] >= 3000, `interval ${i} was ${times[i] - times[i - 1]}`);
  }
  // 21st request must be at least 60s after the 1st due to the 20/min window
  assert.ok(times[20] - times[0] >= 60_000);
  assert.ok(slept.length > 0);
}

// --- Client error mapping
{
  const client = new MizfaClient({
    apiKey: 'dummy',
    baseUrl: 'https://example.invalid',
    limiter: new RateLimiter({ minIntervalMs: 0, maxPerMinute: 1000 }),
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ code: 4031, msg: 'اعتبار افزونه ردیاب تمام شده', data: null }),
    }),
  });
  await assert.rejects(
    () => client.post('/api/v1/domains/keywords', { domain_id: 'x' }),
    (err) => err instanceof MizfaError && err.code === 4031 && /tracker subscription/i.test(err.hint),
  );
}

// --- missing API key
{
  const client = new MizfaClient({ apiKey: '' });
  await assert.rejects(
    () => client.post('/api/v1/domains', { page: 1 }),
    (err) => err instanceof MizfaError && err.code === 'NO_API_KEY',
  );
}

console.log('unit tests passed');
