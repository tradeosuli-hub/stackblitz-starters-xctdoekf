/**
 * Desk feeds. Bitunix public klines only for price. CoinGecko basket for dominance PROXY.
 * Missing feeds stay unavailable. Nothing is invented.
 */

import { secureGetJson } from '../runtime/httpClient.js';
import { validateKlines } from '../runtime/validate.js';

const BASKET = [
  'bitcoin', 'ethereum', 'tether', 'usd-coin', 'binancecoin', 'ripple', 'solana',
  'tron', 'dogecoin', 'cardano', 'avalanche-2', 'chainlink', 'polkadot', 'litecoin',
  'bitcoin-cash', 'stellar', 'uniswap', 'near', 'the-open-network', 'shiba-inu'
];

const TF_MS = { '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000 };

let basketCache = null;
let basketAt = 0;
let seriesCache = null;
let seriesAt = 0;
const BASKET_TTL = 10 * 60_000;
const SERIES_TTL = 45 * 60_000;
const SERIES_STALE_MS = 60 * 60_000;
const HOUR_MS = 3_600_000;
const FLAT_PP = 0.05;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function mapBitunix(data) {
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

export async function fetchBitunixKlines(symbol, interval, minBars) {
  const url = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${symbol}&interval=${interval}&limit=200`;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const data = await secureGetJson(url, { timeoutMs: 12_000 });
      let klines = mapBitunix(data);
      if (klines.length < minBars && klines.length) {
        const oldest = klines[0].timestamp;
        await sleep(120);
        const olderUrl = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${symbol}&interval=${interval}&limit=200&endTime=${oldest - 1}`;
        const older = mapBitunix(await secureGetJson(olderUrl, { timeoutMs: 12_000 }));
        const byTs = new Map();
        for (const k of older.concat(klines)) byTs.set(k.timestamp, k);
        klines = [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
      }
      if (klines.length < Math.min(minBars, 60)) {
        throw new Error(`bitunix ${symbol} ${interval}: ${klines.length} bars`);
      }
      return {
        source: 'bitunix_futures',
        mode: 'live',
        label: 'LIVE',
        interval,
        klines: validateKlines(klines, { minBars: Math.min(minBars, 60) })
      };
    } catch (e) {
      lastErr = e;
      if (!/rate_limited/i.test(String(e.message)) || attempt === 2) break;
      await sleep(700 * (attempt + 1));
    }
  }
  throw lastErr;
}

export async function fetchBitunixTicker(symbol) {
  const data = await secureGetJson(
    `https://fapi.bitunix.com/api/v1/futures/market/tickers?symbols=${symbol}`,
    { timeoutMs: 8000 }
  );
  const px = parseFloat(data?.data?.[0]?.lastPrice || data?.data?.[0]?.last);
  if (!Number.isFinite(px) || px <= 0) throw new Error('bitunix ticker unavailable');
  return { price: px, source: 'bitunix_futures', label: 'LIVE', mode: 'live' };
}

async function basketSpot() {
  const ids = BASKET.join(',');
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids}&per_page=50&page=1&sparkline=false`;
  const rows = await secureGetJson(url, { timeoutMs: 12_000 });
  if (!Array.isArray(rows) || !rows.length) throw new Error('basket spot empty');
  const byId = new Map(rows.map((r) => [r.id, Number(r.market_cap)]));
  let total = 0;
  for (const coin of BASKET) {
    const cap = byId.get(coin);
    if (!Number.isFinite(cap) || cap <= 0) throw new Error(`basket spot missing ${coin}`);
    total += cap;
  }
  const usdt = byId.get('tether');
  const btc = byId.get('bitcoin');
  return {
    usdtD: (100 * usdt) / total,
    btcD: (100 * btc) / total,
    coins: BASKET.length
  };
}

function hourBucket(ts) {
  return Math.floor(Number(ts) / HOUR_MS) * HOUR_MS;
}

function direction(change) {
  if (!Number.isFinite(change)) return 'flat';
  if (change > FLAT_PP) return 'up';
  if (change < -FLAT_PP) return 'down';
  return 'flat';
}

export function regimeFromDominanceSeries(hourly, now = Date.now()) {
  const closed = (hourly || []).filter((row) => row.t + HOUR_MS <= now && Number.isFinite(row.usdtD) && Number.isFinite(row.btcD));
  if (closed.length < 60) {
    return {
      ok: false,
      regime: 'INSUFFICIENT',
      bars1h: closed.length,
      reason: `سری ساعتی سبد ${closed.length} کندل بسته دارد؛ رژیم دست‌کم ۶۰ کندل می‌خواهد`
    };
  }
  const last = closed[closed.length - 1];
  const prev = closed[closed.length - 2];
  const usdt1h = last.usdtD - prev.usdtD;
  const btc1h = last.btcD - prev.btcD;
  const usdtDir = direction(usdt1h);
  const btcDir = direction(btc1h);

  const buckets = new Map();
  for (const row of closed) {
    const key = Math.floor(row.t / (4 * HOUR_MS)) * (4 * HOUR_MS);
    const bucket = buckets.get(key) || [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  const closed4h = [...buckets.entries()]
    .filter(([, rows]) => rows.length === 4)
    .sort((a, b) => a[0] - b[0])
    .map(([, rows]) => rows[rows.length - 1]);
  if (closed4h.length < 2) {
    return {
      ok: false,
      regime: 'INSUFFICIENT',
      bars1h: closed.length,
      bars4h: closed4h.length,
      reason: `سری ۴ ساعته سبد ${closed4h.length} کندل بسته دارد`
    };
  }
  const usdt4h = closed4h[closed4h.length - 1].usdtD - closed4h[closed4h.length - 2].usdtD;
  const usdt4hDir = direction(usdt4h);

  let regime = usdtDir === 'down' ? 'BULLISH' : usdtDir === 'up' ? 'BEARISH' : 'RANGE';
  if ((usdtDir === 'up' && usdt4hDir === 'down') || (usdtDir === 'down' && usdt4hDir === 'up')) {
    regime = 'TRANSITION';
  }
  const open = regime === 'BULLISH' || regime === 'BEARISH' || regime === 'RANGE';
  return {
    ok: open,
    regime,
    bars1h: closed.length,
    bars4h: closed4h.length,
    usdt1hChange: usdt1h,
    btc1hChange: btc1h,
    usdt4hChange: usdt4h,
    usdt1hDir: usdtDir,
    btc1hDir: btcDir,
    usdt4hDir,
    seriesUsdtD: last.usdtD,
    seriesBtcD: last.btcD,
    reason: open
      ? `رژیم از سری ساعتی سبد PROXY: USDT.D یک‌ساعته ${usdtDir}، BTC.D یک‌ساعته ${btcDir}، USDT.D چهارساعته ${usdt4hDir}`
      : `رژیم ${regime}: جهت ۱ ساعته و ۴ ساعته USDT.D یکی نیست`
  };
}

async function coinHourlyCaps(id) {
  const url = `https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=7&interval=hourly`;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const data = await secureGetJson(url, { timeoutMs: 12_000 });
      const caps = Array.isArray(data?.market_caps) ? data.market_caps : [];
      const byHour = new Map();
      for (const point of caps) {
        const cap = Number(point?.[1]);
        if (!Number.isFinite(cap) || cap <= 0) continue;
        byHour.set(hourBucket(point[0]), cap);
      }
      if (byHour.size < 60) throw new Error(`${id} hourly caps ${byHour.size}`);
      return byHour;
    } catch (e) {
      lastErr = e;
      if (attempt === 2) break;
      await sleep(/rate_limited|http_429/.test(String(e.message)) ? 8000 : 1200);
    }
  }
  throw lastErr;
}

async function buildBasketSeries() {
  const maps = [];
  for (const id of BASKET) {
    maps.push(await coinHourlyCaps(id));
    await sleep(5200);
  }
  const hours = [...maps[0].keys()].sort((a, b) => a - b);
  const hourly = [];
  for (const t of hours) {
    let total = 0;
    let complete = true;
    const caps = [];
    for (const map of maps) {
      const cap = map.get(t);
      if (!Number.isFinite(cap)) {
        complete = false;
        break;
      }
      caps.push(cap);
      total += cap;
    }
    if (!complete || !(total > 0)) continue;
    hourly.push({
      t,
      usdtD: (100 * caps[BASKET.indexOf('tether')]) / total,
      btcD: (100 * caps[BASKET.indexOf('bitcoin')]) / total
    });
  }
  return hourly;
}

async function loadSeries() {
  const now = Date.now();
  if (seriesCache && now - seriesAt < SERIES_TTL) return seriesCache;
  try {
    const hourly = await buildBasketSeries();
    const regime = regimeFromDominanceSeries(hourly, now);
    if (regime.regime === 'INSUFFICIENT') throw new Error(regime.reason);
    seriesCache = { hourly, regime, builtAt: now };
    seriesAt = now;
    return seriesCache;
  } catch (e) {
    if (seriesCache && now - seriesAt < SERIES_STALE_MS) {
      return {
        ...seriesCache,
        stale: true,
        reason: `سری تازه نیامد؛ آخرین سری سالم نگه داشته شد: ${e.message}`
      };
    }
    throw e;
  }
}

export async function loadBasketDominance() {
  const now = Date.now();
  if (basketCache && now - basketAt < BASKET_TTL && basketCache.usdtD != null && basketCache.regime !== 'INSUFFICIENT') {
    return basketCache;
  }

  let spot = null;
  try {
    spot = await basketSpot();
  } catch (e) {
    if (seriesCache && now - seriesAt < SERIES_STALE_MS && seriesCache.regime?.ok) {
      const kept = {
        ok: true,
        label: 'PROXY',
        status: 'proxy',
        usdtD: seriesCache.regime.seriesUsdtD,
        btcD: seriesCache.regime.seriesBtcD,
        regime: seriesCache.regime.regime,
        reason: `چاپ لحظه‌ای سبد نیامد؛ آخرین سری سالم PROXY نگه داشته شد: ${e.message}`,
        note: 'CoinGecko basket market-cap share, not TradingView CRYPTOCAP',
        cryptocap: 'unavailable',
        bars1h: seriesCache.regime.bars1h,
        bars4h: seriesCache.regime.bars4h,
        refreshedAt: new Date(seriesAt).toISOString()
      };
      basketCache = kept;
      basketAt = now;
      return kept;
    }
    const failed = {
      ok: false,
      label: 'PROXY',
      status: 'unavailable',
      usdtD: null,
      btcD: null,
      regime: 'INSUFFICIENT',
      reason: e.message,
      note: 'CoinGecko basket, not TradingView CRYPTOCAP',
      cryptocap: 'unavailable'
    };
    basketCache = failed;
    basketAt = now;
    return failed;
  }

  let series = null;
  let seriesError = null;
  try {
    series = await loadSeries();
  } catch (e) {
    seriesError = e.message;
  }

  if (!series) {
    const snapSpot = {
      ok: false,
      label: 'PROXY',
      status: 'proxy',
      usdtD: spot.usdtD,
      btcD: spot.btcD,
      regime: 'INSUFFICIENT',
      reason: `چاپ سبد PROXY آماده است؛ سری ساعتی بار نشد: ${seriesError}`,
      note: 'CoinGecko basket market-cap share, not TradingView CRYPTOCAP',
      cryptocap: 'unavailable',
      coins: spot.coins,
      refreshedAt: new Date().toISOString()
    };
    basketCache = snapSpot;
    basketAt = now;
    return snapSpot;
  }

  const reg = series.regime;
  const snap = {
    ok: reg.ok,
    label: 'PROXY',
    status: 'proxy',
    usdtD: spot.usdtD,
    btcD: spot.btcD,
    regime: reg.regime,
    reason: series.stale ? series.reason : reg.reason,
    note: 'CoinGecko basket market-cap share, not TradingView CRYPTOCAP',
    cryptocap: 'unavailable',
    coins: spot.coins,
    bars1h: reg.bars1h,
    bars4h: reg.bars4h,
    usdt1hChange: reg.usdt1hChange,
    btc1hChange: reg.btc1hChange,
    usdt4hChange: reg.usdt4hChange,
    usdt1hDir: reg.usdt1hDir,
    btc1hDir: reg.btc1hDir,
    usdt4hDir: reg.usdt4hDir,
    stale: Boolean(series.stale),
    refreshedAt: new Date().toISOString()
  };
  basketCache = snap;
  basketAt = now;
  return snap;
}

export function tfMs(interval) {
  return TF_MS[interval] || 900_000;
}
