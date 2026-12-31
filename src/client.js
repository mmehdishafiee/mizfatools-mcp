/**
 * Mizfa Tools REST API client with built-in rate limiting and retries.
 *
 * Docs: https://mizfa.tools/docs/api/
 * Base URL: https://api.mizfa.tools
 * Auth: X-API-Key header
 * Limits (per API key): max 20 requests / 60s and max 1 request / 3s.
 */

export const DEFAULT_BASE_URL = 'https://api.mizfa.tools';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class MizfaError extends Error {
  constructor(message, { code, httpStatus, path, body, hint } = {}) {
    super(message);
    this.name = 'MizfaError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.path = path;
    this.body = body;
    this.hint = hint;
  }

  toJSON() {
    return {
      error: this.name,
      message: this.message,
      code: this.code ?? null,
      http_status: this.httpStatus ?? null,
      path: this.path ?? null,
      hint: this.hint ?? null,
    };
  }
}

function hintFor(code, httpStatus) {
  if (httpStatus === 401 || code === 401) {
    return 'Missing or invalid API key. Create one at https://panel.mizfa.tools/settings/api-key and set MIZFA_API_KEY.';
  }
  if (code === 4030) {
    return 'This domain is not accessible with the current account/API key. Check the domain_id or use mizfa_find_domain.';
  }
  if (code === 4031) {
    return 'The keyword tracker subscription for this domain has expired. Renew the tracker add-on in the panel.';
  }
  if (code === 402 || httpStatus === 402) {
    return 'Insufficient quota or AI wallet balance for this call. Check your plan quota in the panel.';
  }
  if (httpStatus === 403 || code === 403) {
    return 'Forbidden. Most likely a rate limit hit (max 20 req/min and 1 req/3s) or a plan/access restriction. Wait a few seconds and retry.';
  }
  if (httpStatus === 400 || code === 400) {
    return 'Validation error. Check required fields (keyword, language_code, location_code, keywords, task_id, domain_id).';
  }
  if (httpStatus === 404 || code === 404) {
    return 'Not found. Check the domain_id or task_id.';
  }
  if (httpStatus === 429) {
    return 'Too many requests. Wait and retry — the client already paces requests, so this may be shared with other tools using the same API key.';
  }
  return undefined;
}

/**
 * Serializes requests so that we never exceed:
 *  - minIntervalMs between two consecutive requests (default 3200ms > 3s)
 *  - maxPerMinute requests in any rolling 60s window (default 20)
 */
export class RateLimiter {
  constructor({ minIntervalMs = 3200, maxPerMinute = 20, now = Date.now, sleepImpl = sleep } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.maxPerMinute = maxPerMinute;
    this.now = now;
    this.sleep = sleepImpl;
    this.timestamps = [];
    this.lastRequestAt = 0;
    this.queue = Promise.resolve();
  }

  async acquire() {
    for (;;) {
      const now = this.now();
      this.timestamps = this.timestamps.filter((t) => now - t < 60_000);
      const waitInterval = this.lastRequestAt + this.minIntervalMs - now;
      const waitWindow =
        this.timestamps.length >= this.maxPerMinute
          ? this.timestamps[0] + 60_000 - now
          : 0;
      const wait = Math.max(waitInterval, waitWindow, 0);
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      this.lastRequestAt = now;
      this.timestamps.push(now);
      return;
    }
  }

  /** Run `task` after acquiring a slot. Tasks are queued in order. */
  run(task) {
    const result = this.queue.then(async () => {
      await this.acquire();
      return task();
    });
    // Keep the queue alive even if a task rejects.
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export class MizfaClient {
  constructor({
    apiKey = process.env.MIZFA_API_KEY,
    baseUrl = process.env.MIZFA_API_BASE_URL || DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    limiter,
    maxRetries = 2,
  } = {}) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetch = fetchImpl;
    this.limiter = limiter || new RateLimiter();
    this.maxRetries = maxRetries;
  }

  requireKey() {
    if (!this.apiKey) {
      throw new MizfaError(
        'MIZFA_API_KEY is not set. Create an API key at https://panel.mizfa.tools/settings/api-key and expose it as the MIZFA_API_KEY environment variable.',
        { code: 'NO_API_KEY', hint: 'Set MIZFA_API_KEY in your MCP client env or shell.' },
      );
    }
  }

  /**
   * POST a JSON request to an API path.
   * @param {string} path e.g. "/api/v1/domains"
   * @param {object} [body]
   */
  async post(path, body = {}) {
    this.requireKey();
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        return await this.limiter.run(() => this._requestOnce(path, body));
      } catch (err) {
        const retryable =
          err instanceof MizfaError &&
          (err.httpStatus === 429 ||
            err.httpStatus >= 500 ||
            err.code === 'NETWORK_ERROR');
        if (!retryable || attempt > this.maxRetries) throw err;
        await sleep(2000 * attempt);
      }
    }
  }

  async _requestOnce(path, body) {
    const url = this.baseUrl + path;
    let res;
    try {
      res = await this.fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-API-Key': this.apiKey,
        },
        body: JSON.stringify(body ?? {}),
      });
    } catch (cause) {
      throw new MizfaError(`Network error calling ${path}: ${cause?.message || cause}`, {
        code: 'NETWORK_ERROR',
        path,
        hint: 'Check network connectivity to api.mizfa.tools (from inside Iran it is reachable without VPN).',
      });
    }

    const raw = await res.text();
    let json;
    try {
      json = raw ? JSON.parse(raw) : {};
    } catch {
      json = undefined;
    }

    const code = json?.code;
    const okHttp = res.ok;
    const okCode = code === undefined || code === 200 || code === 201;
    if (!okHttp || !okCode) {
      const msg =
        json?.msg ||
        (json ? `Request failed with code ${code}` : `Request failed with HTTP ${res.status}`);
      throw new MizfaError(msg, {
        code: code ?? res.status,
        httpStatus: res.status,
        path,
        body: json ?? raw.slice(0, 500),
        hint: hintFor(code, res.status),
      });
    }

    if (json === undefined) {
      throw new MizfaError(`Invalid JSON response from ${path}`, {
        code: 'INVALID_JSON',
        httpStatus: res.status,
        path,
        body: raw.slice(0, 500),
      });
    }
    return json;
  }
}
