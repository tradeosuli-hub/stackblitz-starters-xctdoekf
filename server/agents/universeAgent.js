/**
 * Coin universe from public CoinGecko markets. Context / scan expansion candidate.
 * Stables and wrapped tokens are dropped. Last-good cache used on rate limit.
 */

import { secureGetJson } from '../runtime/httpClient.js';
import { markSource } from '../runtime/sourceHealth.js';
import { DEFAULT_SYMBOLS } from '../hamid/constants.js';

const STABLE_OR_WRAP = new Set([
  'USDT', 'USDC', 'DAI', 'FDUSD', 'TUSD', 'USDE', 'USDS', 'USD1',
  'WBTC', 'WETH', 'STETH', 'WBETH', 'CBBTC'
]);

let lastGood = null;
let lastAt = 0;
const TTL = 6 * 3600_000;

export const universeAgent = {
  id: 'universe',
  group: 'data',
  role: 'universe',
  contextOnly: true,
  async run({ signal }) {
    if (lastGood && Date.now() - lastAt < TTL) {
      return { ok: true, cached: true, ...lastGood };
    }
    try {
      const rows = await secureGetJson(
        'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=80&page=1&sparkline=false',
        { signal, timeoutMs: 10_000 }
      );
      if (!Array.isArray(rows)) throw new Error('markets_not_array');
      const coins = rows
        .map((r) => ({
          id: String(r.id || ''),
          symbol: String(r.symbol || '').toUpperCase(),
          name: String(r.name || '').slice(0, 40),
          marketCap: Number(r.market_cap) || null,
          price: Number(r.current_price) || null
        }))
        .filter((c) => c.symbol && !STABLE_OR_WRAP.has(c.symbol))
        .slice(0, 50);
      lastGood = {
        source: 'coingecko_markets',
        mode: 'live',
        label: 'LIVE',
        count: coins.length,
        coins,
        refreshedAt: new Date().toISOString(),
        note: 'جهان اسکن پیش‌فرض همان SCAN_SYMBOLS است؛ این فهرست زمینه است مگر SCAN_UNIVERSE=coingecko'
      };
      lastAt = Date.now();
      markSource('universe', {
        mode: 'live',
        label: 'LIVE',
        ok: true,
        lastOkAt: lastGood.refreshedAt,
        detail: `${coins.length} coins`
      });
      markSource('cmc', {
        mode: optionalCmcMode(),
        label: optionalCmcMode() === 'blocked' ? 'BLOCKED' : 'LIVE PROXY',
        ok: Boolean(process.env.CMC_API_KEY),
        detail: process.env.CMC_API_KEY ? 'CMC_API_KEY present (not used until wired)' : 'CMC_API_KEY missing — CoinGecko used'
      });
      return { ok: true, cached: false, ...lastGood };
    } catch (e) {
      if (lastGood) {
        markSource('universe', {
          mode: 'live',
          label: 'LIVE',
          ok: true,
          stale: true,
          lastError: e.message,
          detail: 'serving last-good universe cache'
        });
        return { ok: true, cached: true, stale: true, ...lastGood };
      }
      const coins = DEFAULT_SYMBOLS.map((s) => ({
        id: s.toLowerCase(),
        symbol: s.replace(/USDT$/, ''),
        name: s,
        marketCap: null,
        price: null
      }));
      markSource('universe', {
        mode: 'live_proxy',
        label: 'LIVE PROXY',
        ok: true,
        lastError: e.message,
        detail: `CoinGecko unavailable (${e.message}); using SCAN_SYMBOLS/default list`
      });
      return {
        ok: true,
        cached: false,
        source: 'default_scan_symbols',
        mode: 'live_proxy',
        label: 'LIVE PROXY',
        count: coins.length,
        coins,
        refreshedAt: new Date().toISOString(),
        note: 'فهرست پیش‌فرض اسکن — مارکت‌کپ CoinGecko در این لحظه در دسترس نبود'
      };
    }
  }
};

function optionalCmcMode() {
  return process.env.CMC_API_KEY ? 'live_proxy' : 'blocked';
}
