/**
 * Public market candles — no API keys.
 * LIVE: Bitunix futures (primary) → Binance futures (fallback)
 * DEMO: labeled synthetic only when MARKET_DATA_MODE=auto and both venues fail.
 */

import { secureGetJson } from '../runtime/httpClient.js';
import { parseInterval, parseLimit, parseSymbol, validateKlines } from '../runtime/validate.js';
import { markSource } from '../runtime/sourceHealth.js';

function mapBinance(rows) {
  if (!Array.isArray(rows)) throw new Error('binance_klines_shape');
  return rows.map((c) => ({
    timestamp: Number(c[0]),
    open: parseFloat(c[1]),
    high: parseFloat(c[2]),
    low: parseFloat(c[3]),
    close: parseFloat(c[4]),
    volume: parseFloat(c[5])
  }));
}

async function fetchBinance(symbol, interval, limit) {
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const data = await secureGetJson(url, { timeoutMs: 12_000 });
  const klines = validateKlines(mapBinance(data), { minBars: 10 });
  markSource('klines_binance', {
    mode: 'live',
    label: 'LIVE',
    ok: true,
    lastOkAt: new Date().toISOString(),
    detail: `${symbol} ${interval}`
  });
  return { source: 'binance_futures', mode: 'live', klines };
}

async function fetchBitunix(symbol, interval, limit) {
  const lim = Math.min(limit, 200);
  const url = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${symbol}&interval=${interval}&limit=${lim}`;
  const data = await secureGetJson(url, { timeoutMs: 12_000 });
  if (Number(data.code) !== 0 || !data.data?.length) {
    throw new Error(data.msg || 'bitunix empty');
  }
  const klines = data.data
    .map((x) => ({
      timestamp: Number(x.time) * (String(x.time).length > 12 ? 1 : 1000),
      open: parseFloat(x.open),
      high: parseFloat(x.high),
      low: parseFloat(x.low),
      close: parseFloat(x.close),
      volume: parseFloat(x.baseVol || x.quoteVol || 0)
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
  const clean = validateKlines(klines, { minBars: 10 });
  markSource('klines_bitunix', {
    mode: 'live',
    label: 'LIVE',
    ok: true,
    lastOkAt: new Date().toISOString(),
    lastError: null,
    detail: `${symbol} ${interval} n=${clean.length}`
  });
  return { source: 'bitunix_futures', mode: 'live', klines: clean };
}

function synthetic(symbol, interval, limit) {
  const tfMs = interval === '4h' ? 14_400_000 : interval === '1h' ? 3600_000 : interval === '5m' ? 300_000 : 900_000;
  const now = Date.now() - tfMs;
  const klines = [];
  let price = symbol.startsWith('BTC') ? 45000 : symbol.startsWith('ETH') ? 3200 : 150;
  for (let i = limit; i >= 1; i--) {
    const t = now - i * tfMs;
    const drift = Math.sin(i / 9) * 0.004 + (Math.random() - 0.5) * 0.006;
    const open = price;
    const close = price * (1 + drift);
    const high = Math.max(open, close) * (1 + Math.random() * 0.003);
    const low = Math.min(open, close) * (1 - Math.random() * 0.003);
    klines.push({ timestamp: t, open, high, low, close, volume: 1000 + Math.random() * 5000 });
    price = close;
  }
  return { source: 'synthetic', mode: 'demo', klines };
}

export async function getKlines(rawSymbol, rawInterval = '15m', rawLimit = 200) {
  const symbol = parseSymbol(rawSymbol);
  const interval = parseInterval(rawInterval);
  const limit = parseLimit(rawLimit, { min: 20, max: 200, fallback: 200 });
  const prefer = process.env.MARKET_DATA_MODE || 'auto';
  if (prefer === 'demo') {
    markSource('klines', { mode: 'demo', label: 'DEMO', ok: true, detail: 'MARKET_DATA_MODE=demo' });
    return synthetic(symbol, interval, limit);
  }

  const order = (process.env.KLINE_PRIMARY || 'bitunix').toLowerCase() === 'binance'
    ? [fetchBinance, fetchBitunix]
    : [fetchBitunix, fetchBinance];

  const errors = [];
  for (const fn of order) {
    try {
      const out = await fn(symbol, interval, limit);
      markSource('klines', {
        mode: 'live',
        label: 'LIVE',
        ok: true,
        lastOkAt: new Date().toISOString(),
        detail: `${out.source} ${symbol}`
      });
      return out;
    } catch (e) {
      errors.push(e.message);
    }
  }
  markSource('klines_binance', {
    mode: 'blocked',
    label: 'BLOCKED',
    ok: false,
    lastError: errors.join(' | '),
    detail: 'binance/bitunix fallback exhausted'
  });
  if (prefer === 'live') throw new Error(`بازار زنده قطع: ${errors.join(' | ')}`);
  const s = synthetic(symbol, interval, limit);
  s.fallbackReason = errors.join(' | ');
  markSource('klines', { mode: 'demo', label: 'DEMO', ok: true, detail: s.fallbackReason });
  return s;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchBinanceRange(symbol, interval, endTimeMs, limit = 1500) {
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&endTime=${endTimeMs}&limit=${Math.min(limit, 1500)}`;
  const data = await secureGetJson(url, { timeoutMs: 12_000 });
  return mapBinance(data);
}

async function fetchBitunixRange(symbol, interval, endTimeMs, limit = 200) {
  const url = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${symbol}&interval=${interval}&limit=${Math.min(limit, 200)}&endTime=${endTimeMs}`;
  const data = await secureGetJson(url, { timeoutMs: 12_000 });
  if (Number(data.code) !== 0 || !data.data?.length) {
    throw new Error(data.msg || 'bitunix empty');
  }
  return data.data
    .map((x) => ({
      timestamp: Number(x.time) * (String(x.time).length > 12 ? 1 : 1000),
      open: parseFloat(x.open),
      high: parseFloat(x.high),
      low: parseFloat(x.low),
      close: parseFloat(x.close),
      volume: parseFloat(x.baseVol || x.quoteVol || 0)
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

export async function getHistoricalKlines(rawSymbol, rawInterval = '15m', opts = {}) {
  const symbol = parseSymbol(rawSymbol);
  const interval = parseInterval(rawInterval);
  const days = Number(opts.days || process.env.BACKTEST_DAYS || 14);
  const endTime = Number(opts.endTime || Date.now());
  const tfMs = interval === '1h' || interval === '60m' ? 3600_000 : interval === '4h' ? 14_400_000 : 900_000;
  const targetBars = Number(opts.minBars || Math.ceil((days * 86400_000) / tfMs) + 20);
  const prefer = (process.env.KLINE_PRIMARY || 'bitunix').toLowerCase();

  const fetchers = prefer === 'binance'
    ? [
      { name: 'binance_futures', page: 1500, fn: fetchBinanceRange },
      { name: 'bitunix_futures', page: 200, fn: fetchBitunixRange }
    ]
    : [
      { name: 'bitunix_futures', page: 200, fn: fetchBitunixRange },
      { name: 'binance_futures', page: 1500, fn: fetchBinanceRange }
    ];

  let lastErr = null;
  for (const venue of fetchers) {
    try {
      const byTs = new Map();
      let cursor = endTime;
      let pages = 0;
      const maxPages = Math.ceil(targetBars / Math.max(1, venue.page)) + 4;

      while (byTs.size < targetBars && pages < maxPages) {
        const batch = await venue.fn(symbol, interval, cursor, venue.page);
        if (!batch.length) break;
        for (const k of batch) byTs.set(k.timestamp, k);
        pages += 1;
        const oldest = Math.min(...batch.map((k) => k.timestamp));
        const nextCursor = oldest - 1;
        if (nextCursor >= cursor) break;
        cursor = nextCursor;
        if (batch.length < Math.min(venue.page, 50)) break;
        await sleep(120);
      }

      const klines = [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
      if (klines.length < 80) {
        throw new Error(`${venue.name}: only ${klines.length} bars`);
      }
      const clean = validateKlines(klines, { minBars: 80 });
      return { source: venue.name, mode: 'live', klines: clean, pages };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`historical klines failed for ${symbol} ${interval}: ${lastErr?.message || lastErr}`);
}

export async function getTickerPrice(rawSymbol) {
  const symbol = parseSymbol(rawSymbol);
  try {
    const data = await secureGetJson(
      `https://fapi.bitunix.com/api/v1/futures/market/tickers?symbols=${symbol}`,
      { timeoutMs: 8000 }
    );
    const px = parseFloat(data?.data?.[0]?.lastPrice || data?.data?.[0]?.last);
    if (Number.isFinite(px) && px > 0) {
      markSource('ticker', { mode: 'live', label: 'LIVE', ok: true, detail: `bitunix ${symbol}` });
      return { mode: 'live', source: 'bitunix_futures', price: px };
    }
  } catch {
    /* fallback */
  }
  try {
    const inst = symbol.replace('USDT', '-USDT-SWAP');
    const data = await secureGetJson(`https://www.okx.com/api/v5/market/ticker?instId=${inst}`, { timeoutMs: 8000 });
    const px = parseFloat(data?.data?.[0]?.last);
    if (Number.isFinite(px) && px > 0) {
      markSource('ticker', { mode: 'live', label: 'LIVE', ok: true, detail: `okx ${symbol}` });
      return { mode: 'live', source: 'okx_swap', price: px };
    }
  } catch {
    /* fallback */
  }
  try {
    const data = await secureGetJson(
      `https://fapi.binance.com/fapi/v1/ticker/price?symbol=${symbol}`,
      { timeoutMs: 8000 }
    );
    const px = parseFloat(data.price);
    if (Number.isFinite(px) && px > 0) {
      return { mode: 'live', source: 'binance_futures', price: px };
    }
  } catch {
    /* none */
  }
  markSource('ticker', { mode: 'blocked', label: 'BLOCKED', ok: false, detail: symbol });
  return null;
}
