# mizfatools-mcp

An open-source **MCP (Model Context Protocol) server + CLI** for the [Mizfa Tools](https://mizfa.tools) SEO API — built so an AI assistant can work like a senior SEO specialist: keyword research, search-volume validation, tracked-keyword analysis, cannibalization detection and prioritised quick-win lists.

> Unofficial community project. Not affiliated with Mizfa Tools. Uses the public REST API documented at <https://mizfa.tools/docs/api/>.

---

## What it does

- Wraps **all 11 endpoints** of the Mizfa Tools REST API (`https://api.mizfa.tools`):
  - Domains: `/api/v1/domains`, `/api/v1/domains/keywords`, `/api/v1/domains/related`
  - Languages & locations: `/api/v1/languages/get`, `/api/v1/locations/get`
  - Keyword planner: `/api/v1/keyword_planner/live | task_post | task_ready`
  - Search volume: `/api/v1/search_volume/live | task_post | task_ready`
- Adds **expert SEO tools** that combine endpoints, paginate, de-duplicate, pace requests and score opportunities.
- **Respects the API limits automatically**: max 1 request / 3s and 20 requests / minute per key, with retries on 429/5xx.
- Clean, actionable error messages for `401`, `402`, `4030` (no domain access), `4031` (tracker expired), rate limits, etc.
- Ships with a **CLI** (`mizfa`) for debugging and scripting.

### Tools exposed over MCP (18)

| Tool | What it does |
| --- | --- |
| `mizfa_list_domains` | List account domains (paginated, sortable, filterable). |
| `mizfa_list_domain_keywords` | List tracked keywords of a domain (100/page, `columns` to trim output). |
| `mizfa_list_related_keywords` | List related keywords of a domain (50/page). |
| `mizfa_get_languages` | Supported language codes. |
| `mizfa_get_locations` | Supported location codes. |
| `mizfa_lookup_codes` | Resolve a country/language name to its code (cached 1h). |
| `mizfa_keyword_planner_live` | Planner synchronously — up to 100 keyword ideas. |
| `mizfa_keyword_planner_task_post` | Queue a planner task (for >100 results). |
| `mizfa_keyword_planner_task_ready` | Fetch paginated planner task results. |
| `mizfa_search_volume_live` | Search volume for 1–100 keywords in one call. |
| `mizfa_search_volume_task_post` | Queue a search-volume task for 1–200 keywords. |
| `mizfa_search_volume_task_ready` | Fetch paginated search-volume task results. |
| `mizfa_find_domain` | Resolve a domain name/URL/slug to its `domain_id`. |
| `mizfa_domain_keywords_summary` | Full-domain summary: rank buckets, avg rank (ranked/depth-50/depth-100), directional traffic estimate, cannibalization, conflicts, gainers/losers, low-hanging fruit, top by volume, intent/device splits. |
| `mizfa_domain_opportunities` | Prioritised quick wins (positions 4–20), cannibalization & landing-URL conflicts, top movers. |
| `mizfa_keyword_research` | One-call keyword research: live or deep (task + polling + pagination), filters (volume/difficulty/intent), opportunity scoring. |
| `mizfa_bulk_search_volume` | Search volume for up to 1000 keywords — de-duplicated, chunked by 100, rate-limit paced, merged. |
| `mizfa_list_all_related_keywords` | All related keywords of a domain across pages. |

#### Opportunity score

Both `mizfa_keyword_research` and `mizfa_domain_opportunities` rank keywords with:

```
opportunity_score = log10(volume + 1) × ease × position_factor
ease            = 1 − difficulty/100   (0.5 when difficulty is unknown)
position_factor = 1.0 for positions 1–10, 0.8 for 11–20
```

It favours high-volume, low-difficulty keywords that are already close to page one.

#### Estimated traffic (directional only)

`mizfa_domain_keywords_summary` estimates monthly traffic as `search_volume × ctr(position)` using a generic CTR curve (28%, 15%, 10%, 7%, 5.5%, 4.5%, 3.7%, 3%, 2.5%, 2%, then 1% for 11–20 and 0.3% for 21–50). It is a prioritisation aid, not a forecast.

---

## Requirements

- Node.js **18+**
- A Mizfa Tools account with an API key: <https://panel.mizfa.tools/settings/api-key>
- An active plan for quota-based calls (keyword planner / search volume are deducted from the monthly plan quota; see <https://mizfa.tools/docs/finance/subscription-guide/>).

## Install

```bash
git clone https://github.com/mmehdishafiee/mizfatools-mcp.git
cd mizfatools-mcp
npm install
```

Or run straight from GitHub with npx (no clone):

```bash
MIZFA_API_KEY=your_key npx -y github:mmehdishafiee/mizfatools-mcp
```

## Configure your MCP client

Set the environment variable `MIZFA_API_KEY`. Optional: `MIZFA_API_BASE_URL` (default `https://api.mizfa.tools`).

### Claude Desktop / Claude Code

`claude_desktop_config.json` (or `.mcp.json`):

```json
{
  "mcpServers": {
    "mizfatools-api": {
      "command": "node",
      "args": ["/absolute/path/to/mizfatools-mcp/src/index.js"],
      "env": { "MIZFA_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

### Cursor

`.cursor/mcp.json` (or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "mizfatools-api": {
      "command": "node",
      "args": ["/absolute/path/to/mizfatools-mcp/src/index.js"],
      "env": { "MIZFA_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

### ZCode

Add to `~/.zcode/cli/config.json` under `mcp.servers`:

```json
"mizfatools-api": {
  "type": "stdio",
  "command": "node",
  "args": ["C:\\path\\to\\mizfatools-mcp\\src\\index.js"],
  "env": { "MIZFA_API_KEY": "YOUR_API_KEY" },
  "enabled": true
}
```

### Codex / ChatGPT desktop

Add an MCP server with **Type: Streamable HTTP** is for the official Mizfa MCP. For this stdio server, use the Codex CLI config (`~/.codex/config.toml`):

```toml
[mcp_servers.mizfatools-api]
command = "node"
args = ["/absolute/path/to/mizfatools-mcp/src/index.js"]

[mcp_servers.mizfatools-api.env]
MIZFA_API_KEY = "YOUR_API_KEY"
```

> **This server vs the official Mizfa MCP**
> - This server (stdio, `X-API-Key`) covers the **public REST API**: keyword planner, search volume, domains/keywords, related keywords.
> - The official hosted MCP (`https://mcp.mizfa.tools/agents`, OAuth) exposes the **panel tools**: Site Audit, SERP, Backlinks, Page Speed, AI Tracker, GSC, etc.
> - They complement each other — connect both for full coverage. See <https://mizfa.tools/docs/mcp/>.

## CLI

```bash
export MIZFA_API_KEY=your_key

mizfa languages
mizfa lookup ایران
mizfa domains
mizfa find-domain example.com
mizfa summary <domain_id>
mizfa opportunities <domain_id> --min-volume 100 --max-difficulty 40
mizfa planner "خرید کفش چرم" --deep --limit 20
mizfa volume "کفش چرم" "کفش ورزشی" --lang fa --loc ir
mizfa volume --file keywords.txt
mizfa call /api/v1/domains '{"page":1}'
```

Every command prints JSON. Run `node src/cli.js help` for the full list.

## API reference (cheat sheet)

Base URL: `https://api.mizfa.tools` · Auth: `X-API-Key` header · All endpoints are `POST` JSON · Response shape: `{ code, msg, data }`.

| Endpoint | Body | Notes |
| --- | --- | --- |
| `/api/v1/domains` | `{ page, sort?, filters? }` | max 100/page |
| `/api/v1/domains/keywords` | `{ domain_id, page?, sort?, filters?, columns? }` | max 100/page; business codes `4030` no access, `4031` tracker expired (HTTP 403) |
| `/api/v1/domains/related` | `{ domain_id, page?, sort?, filters? }` | max 50/page |
| `/api/v1/languages/get` | none | `[{code, fa_name, en_name}]` |
| `/api/v1/locations/get` | none | `[{code, fa_name, en_name}]` |
| `/api/v1/keyword_planner/live` | `{ keyword, language_code, location_code, columns? }` | up to 100 rows |
| `/api/v1/keyword_planner/task_post` | `{ keyword, language_code, location_code, columns? }` | returns `task_id` |
| `/api/v1/keyword_planner/task_ready` | `{ task_id, page?, perPage?, sort?, filters?, columns? }` | default perPage 50 |
| `/api/v1/search_volume/live` | `{ keywords[1..100], language_code, location_code, columns? }` | |
| `/api/v1/search_volume/task_post` | `{ keywords[1..200], language_code, location_code }` | returns `task_id` |
| `/api/v1/search_volume/task_ready` | `{ task_id, page?, perPage?, sort?, filters?, columns? }` | |

`sort`: `{ column, order: "ASC"|"DESC" }` · `filters`: `{ "<field>": { filterModes: [{ mode, value }], operator: "AND"|"OR" } }` with modes `equals, notEquals, contains, like, startsWith, endsWith, greaterThan, greaterThanOrEqual, lessThan, lessThanOrEqual`.

Rate limits (per API key, X-API-Key path): **20 requests / minute** and **1 request / 3 seconds**. The official MCP path (JWT) has no such per-key throttle.

## Error handling

Errors are returned as MCP tool errors with JSON `{ error, message, code, http_status, path, hint }`:

| Code | Meaning | Hint |
| --- | --- | --- |
| `NO_API_KEY` | `MIZFA_API_KEY` not set | Create a key in the panel and set the env var |
| `401` | Invalid/missing key | Check the key |
| `402` | Quota/wallet exhausted | Top up plan or AI wallet |
| `4030` | No access to that domain | Check `domain_id` (`mizfa_find_domain`) |
| `4031` | Tracker add-on expired for the domain | Renew the keyword tracker add-on |
| `403` | Rate limit or plan restriction | Wait a few seconds and retry |
| `400` | Validation error | Check required fields |

## Development

```bash
npm test   # unit tests + MCP stdio smoke test
```

Project layout:

```
src/client.js      REST client, rate limiter (1/3s, 20/min), retries, error mapping
src/analytics.js   pure helpers: pagination, summaries, scoring, CTR curve
src/server.js      MCP server + 18 tools
src/index.js       stdio entry point
src/cli.js         mizfa CLI
test/unit.mjs      unit tests
test/smoke.mjs     MCP client smoke test (lists tools, checks graceful 401)
```

## Disclaimer

This is an independent, unofficial integration. "Mizfa Tools" and its API belong to their respective owners. API quotas and prices are set by Mizfa Tools and may change — check <https://mizfa.tools/docs/> for the latest.

## License

MIT
