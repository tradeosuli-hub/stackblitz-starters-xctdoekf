/**
 * Outbound SSRF guard: agents may only call allowlisted HTTPS hosts.
 */

const DEFAULT_HOSTS = [
  'fapi.bitunix.com',
  'openapi.bitunix.com',
  'fapi.binance.com',
  'api.binance.com',
  'api.coingecko.com',
  'pro-api.coingecko.com',
  'www.okx.com',
  'api.gateio.ws',
  'api.coinbase.com',
  'api.alternative.me',
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'stablecoins.llama.fi',
  'www.coindesk.com',
  'cointelegraph.com'
];

function extraHosts() {
  const raw = process.env.FEED_ALLOW_HOSTS || '';
  return raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h) && !h.includes('..') && !/^\d/.test(h));
}

export function allowedHosts() {
  return new Set([...DEFAULT_HOSTS, ...extraHosts()]);
}

export function parseSafeUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error('invalid_url');
  }
  if (url.protocol !== 'https:') throw new Error('https_only');
  if (url.username || url.password) throw new Error('url_credentials_forbidden');
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('local_host_forbidden');
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    throw new Error('ip_literal_forbidden');
  }
  if (!allowedHosts().has(host)) throw new Error(`host_not_allowlisted:${host}`);
  return url;
}
