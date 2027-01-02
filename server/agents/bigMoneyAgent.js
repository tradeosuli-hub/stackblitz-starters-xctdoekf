/**
 * Big-money context: public Bitunix/OKX/Gate books, funding, OI, liquidations,
 * Coinbase vs Bitunix premium. Never emits signals.
 */

import { secureGetJson } from '../runtime/httpClient.js';
import { finiteNumber } from '../runtime/validate.js';
import { markSource } from '../runtime/sourceHealth.js';

function wallStats(levels, mid, side) {
  const rows = (levels || [])
    .map((lv) => {
      const px = Number(Array.isArray(lv) ? lv[0] : lv.price);
      const qty = Number(Array.isArray(lv) ? lv[1] : lv.volume ?? lv.sz);
      return { px, qty, notional: px * qty };
    })
    .filter((r) => Number.isFinite(r.px) && Number.isFinite(r.qty) && r.px > 0 && r.qty > 0);
  if (!rows.length || !mid) return { maxNotional: null, nearUsd: 0, count: 0 };
  const band = rows.filter((r) => Math.abs(r.px - mid) / mid <= 0.03);
  const max = band.reduce((m, r) => (r.notional > m ? r.notional : m), 0);
  const nearUsd = band.reduce((s, r) => s + r.notional, 0);
  return { side, maxNotional: max || null, nearUsd, count: band.length };
}

async function bitunixBook(symbol, signal) {
  const data = await secureGetJson(
    `https://fapi.bitunix.com/api/v1/futures/market/depth?symbol=${symbol}&limit=50`,
    { signal, timeoutMs: 8000 }
  );
  if (Number(data.code) !== 0) throw new Error(data.msg || 'bitunix_depth');
  return data.data;
}

async function bitunixTicker(symbol, signal) {
  const data = await secureGetJson(
    `https://fapi.bitunix.com/api/v1/futures/market/tickers?symbols=${symbol}`,
    { signal, timeoutMs: 8000 }
  );
  if (Number(data.code) !== 0 || !data.data?.[0]) throw new Error(data.msg || 'bitunix_ticker');
  return data.data[0];
}

async function bitunixFunding(symbol, signal) {
  const data = await secureGetJson(
    `https://fapi.bitunix.com/api/v1/futures/market/funding_rate?symbol=${symbol}`,
    { signal, timeoutMs: 8000 }
  );
  if (Number(data.code) !== 0) throw new Error(data.msg || 'bitunix_funding');
  return data.data;
}

export const bigMoneyAgent = {
  id: 'bigmoney',
  group: 'context',
  role: 'big_money',
  contextOnly: true,
  async run({ signal }) {
    const symbols = ['BTCUSDT', 'ETHUSDT'];
    const coins = {};
    const errors = [];
    let liveBits = 0;

    for (const symbol of symbols) {
      const row = { symbol, walls: null, funding: null, oi: null, liq: null };
      try {
        const [book, ticker, funding] = await Promise.all([
          bitunixBook(symbol, signal),
          bitunixTicker(symbol, signal),
          bitunixFunding(symbol, signal)
        ]);
        const last = finiteNumber(ticker.lastPrice || ticker.last, { min: 0 });
        row.last = last;
        row.walls = {
          venue: 'bitunix_futures',
          bids: wallStats(book.bids, last, 'bid'),
          asks: wallStats(book.asks, last, 'ask')
        };
        row.funding = {
          venue: 'bitunix_futures',
          rate: finiteNumber(funding.fundingRate, { min: -5, max: 5 }),
          mark: finiteNumber(funding.markPrice, { min: 0 })
        };
        liveBits += 1;
      } catch (e) {
        errors.push(`${symbol}:bitunix:${e.message}`);
      }

      try {
        const inst = symbol.replace('USDT', '-USDT-SWAP');
        const oi = await secureGetJson(
          `https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${inst}`,
          { signal, timeoutMs: 8000 }
        );
        const fund = await secureGetJson(
          `https://www.okx.com/api/v5/public/funding-rate?instId=${inst}`,
          { signal, timeoutMs: 8000 }
        );
        row.oi = {
          venue: 'okx_swap',
          oiUsd: finiteNumber(oi?.data?.[0]?.oiUsd, { min: 0 }),
          fundingRate: finiteNumber(fund?.data?.[0]?.fundingRate, { min: -1, max: 1 })
        };
        liveBits += 1;
      } catch (e) {
        errors.push(`${symbol}:okx:${e.message}`);
      }

      try {
        const contract = symbol.replace('USDT', '_USDT');
        const stats = await secureGetJson(
          `https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=${contract}&interval=1h&limit=2`,
          { signal, timeoutMs: 8000 }
        );
        const last = Array.isArray(stats) ? stats.at(-1) : null;
        row.liq = last
          ? {
            venue: 'gate_futures',
            longLiqUsd: finiteNumber(last.long_liq_usd ?? last.long_liq_size, { min: 0 }),
            shortLiqUsd: finiteNumber(last.short_liq_usd ?? last.short_liq_size, { min: 0 }),
            openInterest: finiteNumber(last.open_interest, { min: 0 })
          }
          : null;
        if (row.liq) liveBits += 1;
      } catch (e) {
        errors.push(`${symbol}:gate:${e.message}`);
      }

      coins[symbol] = row;
    }

    let premium = null;
    try {
      const cb = await secureGetJson('https://api.coinbase.com/v2/prices/BTC-USD/spot', { signal, timeoutMs: 7000 });
      const bx = coins.BTCUSDT?.last;
      const cbPx = finiteNumber(cb?.data?.amount, { min: 0 });
      if (cbPx && bx) {
        premium = {
          coinbaseUsd: cbPx,
          bitunixUsdt: bx,
          premiumPct: Number((((cbPx - bx) / bx) * 100).toFixed(4)),
          label: 'LIVE PROXY',
          note: 'پرمیوم کوین‌بیس در برابر بیت‌یونیکس؛ بایننس در این محیط ۴۵۱ است'
        };
        markSource('coinbase_premium', {
          mode: 'live_proxy',
          label: 'LIVE PROXY',
          ok: true,
          lastOkAt: new Date().toISOString(),
          detail: `${premium.premiumPct}%`
        });
      }
    } catch (e) {
      errors.push(`premium:${e.message}`);
      markSource('coinbase_premium', { mode: 'blocked', label: 'BLOCKED', ok: false, lastError: e.message });
    }

    markSource('binance', {
      mode: 'blocked',
      label: 'BLOCKED',
      ok: false,
      detail: 'Binance public API often HTTP 451 from this region — Bitunix/OKX/Gate used'
    });
    markSource('etf_flows', {
      mode: 'blocked',
      label: 'BLOCKED',
      ok: false,
      detail: 'No reliable public ETF flow API without a paid key'
    });
    markSource('token_unlocks', {
      mode: process.env.CMC_API_KEY ? 'blocked' : 'blocked',
      label: 'BLOCKED',
      ok: false,
      detail: 'Token unlock calendar needs CMC/paid source — not invented'
    });

    const ok = liveBits > 0;
    markSource('bigmoney', {
      mode: ok ? 'live' : 'blocked',
      label: ok ? 'LIVE' : 'BLOCKED',
      ok,
      lastOkAt: ok ? new Date().toISOString() : null,
      lastError: errors.slice(0, 4).join(' | ') || null,
      detail: `${liveBits} live legs`
    });

    return {
      ok,
      contextOnly: true,
      coins,
      premium,
      errors,
      note: 'پول بزرگ فقط زمینه است و سیگنال نمی‌سازد'
    };
  }
};
