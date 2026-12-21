/**
 * Allowlisted HTTPS fetch with timeout, size cap, rate limit, no redirects.
 */

import { parseSafeUrl } from './allowlist.js';
import { hostRate, waitForToken } from './rateLimit.js';
import { optionalSecret, redact } from './secrets.js';

const DEFAULT_TIMEOUT_MS = Number(process.env.AGENT_HTTP_TIMEOUT_MS || 10_000);
const MAX_BYTES = Number(process.env.AGENT_HTTP_MAX_BYTES || 1_500_000);

function headersFor(url, extra = {}) {
  const headers = {
    Accept: extra.Accept || 'application/json,text/xml,text/plain,*/*',
    'User-Agent': 'pul-sakhtan-agents/1.0 (analysis-only)',
    ...extra
  };
  if (url.hostname.includes('coingecko')) {
    const key = optionalSecret('COINGECKO_API_KEY');
    if (key) headers['x-cg-demo-api-key'] = key;
  }
  return headers;
}

export async function secureFetch(rawUrl, { timeoutMs = DEFAULT_TIMEOUT_MS, headers, signal } = {}) {
  const url = parseSafeUrl(rawUrl);
  const rate = hostRate(url.hostname);
  await waitForToken(`out:${url.hostname}`, {
    ...rate,
    maxWaitMs: url.hostname.includes('coingecko') ? 8000 : 4000
  });

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: headersFor(url, headers),
      signal: ac.signal
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`redirect_blocked:${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('response_too_large');
    const text = buf.toString('utf8');
    return { status: res.status, ok: res.ok, url: url.toString(), text, headers: res.headers };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? `timeout:${url.hostname}` : redact(err.message);
    const wrapped = new Error(msg);
    wrapped.cause = err;
    throw wrapped;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export async function secureGetJson(rawUrl, opts) {
  const res = await secureFetch(rawUrl, opts);
  if (!res.ok) throw new Error(`http_${res.status}:${new URL(res.url).hostname}`);
  try {
    return JSON.parse(res.text);
  } catch {
    throw new Error('invalid_json');
  }
}

export async function secureGetText(rawUrl, opts) {
  const res = await secureFetch(rawUrl, {
    ...opts,
    headers: { Accept: 'application/rss+xml,application/xml,text/xml,text/plain,*/*', ...(opts?.headers || {}) }
  });
  if (!res.ok) throw new Error(`http_${res.status}:${new URL(res.url).hostname}`);
  return res.text;
}
