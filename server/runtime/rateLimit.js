/**
 * Simple in-memory token buckets. Process-local; fail closed when empty.
 */

const buckets = new Map();

function now() {
  return Date.now();
}

function refill(key, ratePerMin, burst) {
  const rate = Number(ratePerMin || 30);
  const cap = Number(burst || Math.max(4, Math.ceil(rate / 4)));
  const refillPerMs = rate / 60_000;
  const t = now();
  let b = buckets.get(key);
  if (!b) {
    b = { tokens: cap, updated: t };
    buckets.set(key, b);
  }
  const elapsed = Math.max(0, t - b.updated);
  b.tokens = Math.min(cap, b.tokens + elapsed * refillPerMs);
  b.updated = t;
  return b;
}

export function takeToken(key, { ratePerMin, burst } = {}) {
  const b = refill(key, ratePerMin, burst);
  if (b.tokens < 1) {
    const err = new Error(`rate_limited:${key}`);
    err.status = 429;
    throw err;
  }
  b.tokens -= 1;
}

export async function waitForToken(key, { ratePerMin, burst, maxWaitMs = 4000 } = {}) {
  const start = now();
  while (now() - start <= maxWaitMs) {
    const b = refill(key, ratePerMin, burst);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  const err = new Error(`rate_limited:${key}`);
  err.status = 429;
  throw err;
}

export function hostRate(host) {
  if (host.includes('coingecko')) return { ratePerMin: 12, burst: 6 };
  if (host.includes('yahoo')) return { ratePerMin: 12, burst: 3 };
  if (host.includes('bitunix')) return { ratePerMin: 120, burst: 30 };
  return { ratePerMin: 90, burst: 24 };
}

export function ipRateLimit({ windowMs = 60_000, max = 90 } = {}) {
  const hits = new Map();
  return function rateLimit(req, res, next) {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const t = Date.now();
    let row = hits.get(ip);
    if (!row || t - row.start > windowMs) {
      row = { start: t, n: 0 };
      hits.set(ip, row);
    }
    row.n += 1;
    if (row.n > max) {
      res.status(429).json({ error: 'rate_limited', analysisOnly: true });
      return;
    }
    next();
  };
}
