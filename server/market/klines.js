/**
 * دادهٔ بازار عمومی — بدون کلید
 * LIVE: Binance Futures (اصلی) → Bitunix (پشتیبان)
 */

import axios from 'axios';

const binance = axios.create({
  baseURL: 'https://fapi.binance.com',
  timeout: 12000,
  headers: { 'User-Agent': 'pul-sakhtan-trader/1.0 (analysis-only)' }
});

const bitunix = axios.create({
  baseURL: 'https://fapi.bitunix.com',
  timeout: 12000,
  headers: { 'User-Agent': 'pul-sakhtan-trader/1.0 (analysis-only)' }
});

function mapBinance(rows) {
  return rows.map((c) => ({
    timestamp: c[0],
    open: parseFloat(c[1]),
    high: parseFloat(c[2]),
    low: parseFloat(c[3]),
    close: parseFloat(c[4]),
    volume: parseFloat(c[5])
  }));
}

async function fetchBinance(symbol, interval, limit) {
  const { data } = await binance.get('/fapi/v1/klines', {
    params: { symbol, interval, limit }
  });
  return { source: 'binance_futures', mode: 'live', klines: mapBinance(data) };
}

async function fetchBitunix(symbol, interval, limit) {
  const { data } = await bitunix.get('/api/v1/futures/market/kline', {
    params: { symbol, interval, limit: Math.min(limit, 200) }
  });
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
  return { source: 'bitunix_futures', mode: 'live', klines };
}

function synthetic(symbol, interval, limit) {
  const tfMs = interval === '1h' ? 3600_000 : 900_000;
  const now = Date.now() - tfMs; // last closed-ish
  const klines = [];
  let price = symbol.startsWith('BTC') ? 90000 : symbol.startsWith('ETH') ? 3200 : 150;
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

/**
 * @returns {{ source: string, mode: 'live'|'demo', klines: array }}
 */
export async function getKlines(symbol, interval = '15m', limit = 200) {
  const prefer = process.env.MARKET_DATA_MODE || 'auto';
  if (prefer === 'demo') return synthetic(symbol, interval, limit);

  // در این محیط اغلب Binance قطع و Bitunix باز است — Bitunix اول
  const order = (process.env.KLINE_PRIMARY || 'bitunix').toLowerCase() === 'binance'
    ? [fetchBinance, fetchBitunix]
    : [fetchBitunix, fetchBinance];

  let errors = [];
  for (const fn of order) {
    try {
      return await fn(symbol, interval, limit);
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (prefer === 'live') throw new Error(`بازار زنده قطع: ${errors.join(' | ')}`);
  const s = synthetic(symbol, interval, limit);
  s.fallbackReason = errors.join(' | ');
  return s;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchBinanceRange(symbol, interval, endTimeMs, limit = 1500) {
  const { data } = await binance.get('/fapi/v1/klines', {
    params: {
      symbol,
      interval,
      endTime: endTimeMs,
      limit: Math.min(limit, 1500)
    }
  });
  return mapBinance(data);
}

async function fetchBitunixRange(symbol, interval, endTimeMs, limit = 200) {
  const { data } = await bitunix.get('/api/v1/futures/market/kline', {
    params: {
      symbol,
      interval,
      limit: Math.min(limit, 200),
      endTime: endTimeMs
    }
  });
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

/**
 * Paginated historical klines (public Bitunix / Binance). Ascending by timestamp.
 * @param {string} symbol
 * @param {'15m'|'1h'|string} interval
 * @param {{ days?: number, endTime?: number, minBars?: number }} [opts]
 * @returns {Promise<{ source: string, mode: 'live', klines: array, pages: number }>}
 */
export async function getHistoricalKlines(symbol, interval = '15m', opts = {}) {
  const days = Number(opts.days || process.env.BACKTEST_DAYS || 14);
  const endTime = Number(opts.endTime || Date.now());
  const tfMs = interval === '1h' || interval === '60m' ? 3600_000 : 900_000;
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
      return { source: venue.name, mode: 'live', klines, pages };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`historical klines failed for ${symbol} ${interval}: ${lastErr?.message || lastErr}`);
}

export async function getTickerPrice(symbol) {
  try {
    const { data } = await binance.get('/fapi/v1/ticker/price', { params: { symbol } });
    return { mode: 'live', source: 'binance_futures', price: parseFloat(data.price) };
  } catch {
    return null;
  }
}
