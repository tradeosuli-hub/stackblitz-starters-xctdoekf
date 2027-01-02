/**
 * Env-only secrets. Values are never logged or returned by APIs.
 */

const SECRET_ENV_NAMES = [
  'COINGECKO_API_KEY',
  'CMC_API_KEY',
  'COINGLASS_API_KEY',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_CHAT_ID',
  'TRADINGVIEW_SESSION',
  'USDT_D_FEED_TOKEN'
];

export function envFlag(name, fallback = '') {
  const v = process.env[name];
  return v == null || v === '' ? fallback : String(v);
}

export function optionalSecret(name) {
  const v = process.env[name];
  if (v == null) return '';
  const t = String(v).trim();
  return t;
}

export function secretPresence() {
  const out = {};
  for (const name of SECRET_ENV_NAMES) {
    out[name] = Boolean(optionalSecret(name));
  }
  return out;
}

export function redact(text) {
  let s = String(text ?? '');
  for (const name of SECRET_ENV_NAMES) {
    const v = optionalSecret(name);
    if (v && v.length >= 6) s = s.split(v).join(`[redacted:${name}]`);
  }
  return s.replace(/(api[_-]?key|token|secret|authorization)=([^&\s]+)/gi, '$1=[redacted]');
}

export function assertNoOrderEnv() {
  const banned = ['EXCHANGE_API_KEY', 'EXCHANGE_API_SECRET', 'BINANCE_API_SECRET', 'BITUNIX_API_SECRET'];
  const present = banned.filter((n) => optionalSecret(n));
  return {
    orderPlacement: false,
    analysisOnly: true,
    exchangeSecretsPresent: present.length > 0,
    ignoredSecretNames: present
  };
}
