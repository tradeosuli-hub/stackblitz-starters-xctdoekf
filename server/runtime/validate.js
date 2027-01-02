/**
 * Inbound and market-data validation. Fail closed on bad input.
 */

const SYMBOL_RE = /^[A-Z0-9]{2,20}USDT$/;
const INTERVALS = new Set(['1m', '3m', '5m', '15m', '1h', '4h']);
const ID_RE = /^[A-Za-z0-9._:-]{3,80}$/;

export function parseSymbol(raw) {
  const symbol = String(raw || '').trim().toUpperCase();
  if (!SYMBOL_RE.test(symbol)) {
    const err = new Error('invalid_symbol');
    err.status = 400;
    throw err;
  }
  return symbol;
}

export function parseInterval(raw, fallback = '15m') {
  const interval = String(raw || fallback).trim();
  if (!INTERVALS.has(interval)) {
    const err = new Error('invalid_interval');
    err.status = 400;
    throw err;
  }
  return interval;
}

export function parseLimit(raw, { min = 1, max = 200, fallback = 100 } = {}) {
  const n = raw == null || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    const err = new Error('invalid_limit');
    err.status = 400;
    throw err;
  }
  return n;
}

export function parseMode(raw, allowed = ['auto', 'live', 'demo'], fallback = 'auto') {
  const mode = String(raw || fallback).trim().toLowerCase();
  if (!allowed.includes(mode)) {
    const err = new Error('invalid_mode');
    err.status = 400;
    throw err;
  }
  return mode;
}

export function parseRecordId(raw) {
  const id = String(raw || '').trim();
  if (!ID_RE.test(id)) {
    const err = new Error('invalid_id');
    err.status = 400;
    throw err;
  }
  return id;
}

export function parseNote(raw) {
  const note = String(raw || '').slice(0, 240);
  return note.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function sanitizeKline(k) {
  const timestamp = Number(k.timestamp);
  const open = Number(k.open);
  const close = Number(k.close);
  let high = Number(k.high);
  let low = Number(k.low);
  const volume = Number(k.volume);
  if (![timestamp, open, high, low, close, volume].every(Number.isFinite)) {
    throw new Error('klines_non_finite');
  }
  high = Math.max(high, open, close);
  low = Math.min(low, open, close);
  return { timestamp, open, high, low, close, volume };
}

export function validateKlines(klines, { minBars = 1 } = {}) {
  if (!Array.isArray(klines) || klines.length < minBars) {
    throw new Error('klines_too_short');
  }
  let prev = -Infinity;
  const out = [];
  for (const raw of klines) {
    const k = sanitizeKline(raw);
    if (k.timestamp <= prev) throw new Error('klines_not_sorted');
    if (k.high < k.low) throw new Error('klines_ohlc_invalid');
    if (k.open <= 0 || k.close <= 0 || k.high <= 0 || k.low <= 0) throw new Error('klines_non_positive');
    prev = k.timestamp;
    out.push(k);
  }
  return out;
}

export function finiteNumber(value, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}
