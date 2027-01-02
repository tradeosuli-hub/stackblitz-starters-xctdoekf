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
const BASKET_TTL = 20 * 60_000;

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

export async function loadBasketDominance() {
  const now = Date.now();
  if (basketCache && now - basketAt < BASKET_TTL && basketCache.usdtD != null) return basketCache;

  let spot = null;
  try {
    spot = await basketSpot();
  } catch (e) {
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

  // One markets call is the live basket print. The 20-coin hourly chart series
  // exhausts the public CoinGecko budget, so regime stays closed unless that
  // series is already cached from a successful earlier build.
  const snapSpot = {
    ok: false,
    label: 'PROXY',
    status: 'proxy',
    usdtD: spot.usdtD,
    btcD: spot.btcD,
    regime: 'INSUFFICIENT',
    reason: 'چاپ سبد PROXY آماده است؛ سری ساعتی برای رژیم در این نوبت ساخته نشد',
    note: 'CoinGecko basket market-cap share, not TradingView CRYPTOCAP',
    cryptocap: 'unavailable',
    coins: spot.coins,
    refreshedAt: new Date().toISOString()
  };
  basketCache = snapSpot;
  basketAt = now;
  return snapSpot;
}

export function tfMs(interval) {
  return TF_MS[interval] || 900_000;
}
