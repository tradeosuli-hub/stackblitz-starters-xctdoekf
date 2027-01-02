/**
 * Dominance collector + gate snapshot.
 * Preferred method source is TradingView CRYPTOCAP — not publicly available without a private feed.
 * LIVE PROXY: CoinGecko global market_cap_percentage (USDT.D / USDC.D / BTC.D / ETH.D).
 * Optional USDT_D_FEED_URL (allowlisted host + env token) can supply a closer series.
 */

import { DOM_AGREE } from '../hamid/constants.js';
import { secureGetJson } from '../runtime/httpClient.js';
import { parseSafeUrl } from '../runtime/allowlist.js';
import { optionalSecret } from '../runtime/secrets.js';
import { finiteNumber, parseMode } from '../runtime/validate.js';
import { markSource } from '../runtime/sourceHealth.js';

const CACHE_MS = 90_000;
const STALE_MS = 60 * 60_000;
const history = [];
let cache = null;
let cacheAt = 0;

function tehranParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tehran',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    stamp: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
  };
}

export function engineClockOk(now = new Date()) {
  const { hour } = tehranParts(now);
  return hour >= 7 && hour < 22;
}

export function sendWindowOk(now = new Date()) {
  const { hour } = tehranParts(now);
  return hour >= 10 && hour <= 21;
}

function pushHistory(sample) {
  history.push(sample);
  const cutoff = Date.now() - 48 * 3600_000;
  while (history.length && history[0].t < cutoff) history.shift();
  if (history.length > 600) history.splice(0, history.length - 600);
}

function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((s, x) => s + x, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

function regimeFromSeries(series, fallback24h) {
  if (series.length >= 20) {
    const e20 = ema(series, 20);
    const e50 = series.length >= 50 ? ema(series, 50) : ema(series, Math.min(20, series.length));
    const slope = series[series.length - 1] - series[Math.max(0, series.length - 6)];
    if (e20 != null && e50 != null) {
      if (e20 > e50 && slope >= 0) return { regime: 'rising', how: 'ema_rolling' };
      if (e20 < e50 && slope <= 0) return { regime: 'falling', how: 'ema_rolling' };
      return { regime: 'range', how: 'ema_rolling' };
    }
  }
  if (fallback24h == null) return { regime: 'range', how: 'insufficient_series' };
  if (fallback24h > 0.08) return { regime: 'rising', how: 'usdt_vs_total_24h' };
  if (fallback24h < -0.08) return { regime: 'falling', how: 'usdt_vs_total_24h' };
  return { regime: 'range', how: 'usdt_vs_total_24h' };
}

function scoreFrom({ usdtD, usdcD, btcD, othersD, regime, chg24 }) {
  let score = 0;
  if (regime === 'rising') score -= 0.35;
  else if (regime === 'falling') score += 0.35;
  if (usdtD != null) {
    if (usdtD >= 8) score -= 0.08;
    if (usdtD <= 5) score += 0.06;
  }
  if (usdcD != null && usdcD >= 4) score -= 0.04;
  if (btcD != null) {
    if (btcD > 55) score -= 0.08;
    else if (btcD < 48) score += 0.06;
  }
  if (othersD != null && othersD < 20) score -= 0.04;
  if (chg24 != null) {
    if (chg24 < -1) score -= 0.12;
    else if (chg24 > 1) score += 0.1;
  }
  return Number(Math.max(-1, Math.min(1, score)).toFixed(3));
}

function demoDominance(reason) {
  return {
    ok: true,
    mode: 'demo',
    label: 'DEMO',
    regime: 'rising',
    regimeKey: 'rising',
    btcDominance: null,
    usdtDominance: null,
    usdcDominance: null,
    ethDominance: null,
    othersDominance: null,
    usdtProxy: null,
    marketCapChange24h: null,
    domScore: -0.35,
    agreeLong: false,
    agreeShort: true,
    stale: false,
    seriesPoints: 0,
    reasons: [
      reason || 'دامیننس DEMO — عدد CRYPTOCAP اختراع نشده',
      'رژیم DEMO فقط برای ادامهٔ اسکن کاغذی است؛ ارسال واقعی از این حالت ساخته نمی‌شود'
    ],
    refreshedAt: new Date().toISOString(),
    tehran: tehranParts().stamp,
    sources: { dominance: 'demo' }
  };
}

function blocked(reason) {
  return {
    ok: false,
    mode: 'blocked',
    label: 'BLOCKED',
    regime: 'unknown',
    regimeKey: 'unknown',
    btcDominance: null,
    usdtDominance: null,
    usdcDominance: null,
    ethDominance: null,
    othersDominance: null,
    usdtProxy: null,
    marketCapChange24h: null,
    domScore: 0,
    agreeLong: false,
    agreeShort: false,
    stale: true,
    seriesPoints: history.length,
    reasons: [reason],
    refreshedAt: new Date().toISOString(),
    tehran: tehranParts().stamp,
    sources: { dominance: 'blocked' }
  };
}

async function fetchPrivateFeed(signal) {
  const raw = process.env.USDT_D_FEED_URL;
  if (!raw) return null;
  const url = parseSafeUrl(raw);
  const token = optionalSecret('USDT_D_FEED_TOKEN');
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const data = await secureGetJson(url.toString(), { signal, headers, timeoutMs: 8000 });
  const usdtD = finiteNumber(data.usdtD ?? data.usdt_d ?? data.USDT_D, { min: 0, max: 100 });
  const btcD = finiteNumber(data.btcD ?? data.btc_d ?? data.BTC_D, { min: 0, max: 100 });
  if (usdtD == null) throw new Error('private_feed_missing_usdtD');
  const series = Array.isArray(data.series)
    ? data.series
      .map((p) => finiteNumber(p.usdtD ?? p.v ?? p.close, { min: 0, max: 100 }))
      .filter((n) => n != null)
    : [];
  return { usdtD, btcD, series, host: url.hostname };
}

async function fetchCoinGecko(signal) {
  const global = await secureGetJson('https://api.coingecko.com/api/v3/global', { signal, timeoutMs: 9000 });
  const g = global?.data || {};
  const pct = g.market_cap_percentage || {};
  const usdtD = finiteNumber(pct.usdt, { min: 0, max: 100 });
  const usdcD = finiteNumber(pct.usdc, { min: 0, max: 100 });
  const btcD = finiteNumber(pct.btc, { min: 0, max: 100 });
  const ethD = finiteNumber(pct.eth, { min: 0, max: 100 });
  const daiD = finiteNumber(pct.dai, { min: 0, max: 100 });
  const chg24 = finiteNumber(g.market_cap_change_percentage_24h_usd, { min: -80, max: 80 });
  if (usdtD == null || btcD == null) throw new Error('coingecko_missing_dominance_fields');

  let usdtMcapChg = null;
  try {
    const tether = await secureGetJson(
      'https://api.coingecko.com/api/v3/coins/tether/market_chart?vs_currency=usd&days=2&interval=hourly',
      { signal, timeoutMs: 9000 }
    );
    const caps = Array.isArray(tether?.market_caps) ? tether.market_caps : [];
    if (caps.length >= 20) {
      const last = Number(caps[caps.length - 1][1]);
      const prev = Number(caps[Math.max(0, caps.length - 25)][1]);
      if (last > 0 && prev > 0) usdtMcapChg = ((last - prev) / prev) * 100;
    }
  } catch {
    usdtMcapChg = null;
  }

  const othersD = finiteNumber(100 - (btcD || 0) - (ethD || 0), { min: 0, max: 100 });
  return { usdtD, usdcD, btcD, ethD, daiD, othersD, chg24, usdtMcapChg };
}

function snapshotFromLive(live, { mode, label, reasons, sourceId }) {
  const usdtVsTotal = live.usdtMcapChg != null && live.chg24 != null
    ? live.usdtMcapChg - live.chg24
    : null;
  pushHistory({ t: Date.now(), usdtD: live.usdtD });
  const series = history.map((h) => h.usdtD).filter((n) => n != null);
  const { regime, how } = live.series?.length >= 20
    ? regimeFromSeries(live.series, usdtVsTotal)
    : regimeFromSeries(series, usdtVsTotal);
  const usedSeries = live.series?.length >= 20 ? live.series : series;
  const domScore = scoreFrom({
    usdtD: live.usdtD,
    usdcD: live.usdcD,
    btcD: live.btcD,
    othersD: live.othersD,
    regime,
    chg24: live.chg24
  });
  const stale = cacheAt > 0 && Date.now() - cacheAt > STALE_MS;
  return {
    ok: !stale,
    mode: stale ? 'blocked' : mode,
    label: stale ? 'STALE' : label,
    regime,
    regimeKey: regime,
    regimeHow: how,
    btcDominance: live.btcD,
    usdtDominance: live.usdtD,
    usdcDominance: live.usdcD,
    ethDominance: live.ethD,
    daiDominance: live.daiD ?? null,
    othersDominance: live.othersD,
    usdtProxy: live.usdtD,
    marketCapChange24h: live.chg24,
    usdtMcapChange24h: live.usdtMcapChg,
    usdtDChangeProxy24h: usdtVsTotal,
    domScore,
    agreeLong: !stale && domScore > DOM_AGREE,
    agreeShort: !stale && domScore < -DOM_AGREE,
    stale,
    seriesPoints: usedSeries.length,
    reasons: [...reasons, `رژیم از ${how} — سری CRYPTOCAP عمومی نیست`],
    refreshedAt: new Date().toISOString(),
    tehran: tehranParts().stamp,
    sources: { dominance: sourceId }
  };
}

export async function collectDominance({ signal, prefer } = {}) {
  const modePref = parseMode(prefer || process.env.DOMINANCE_MODE || 'auto');
  if (modePref === 'demo') {
    const d = demoDominance();
    markSource('dominance', { mode: 'demo', label: 'DEMO', ok: true, detail: 'forced demo' });
    return d;
  }

  const now = Date.now();
  if (cache && now - cacheAt < CACHE_MS && cache.ok) return cache;

  const errors = [];

  try {
    const priv = await fetchPrivateFeed(signal);
    if (priv) {
      const live = {
        usdtD: priv.usdtD,
        btcD: priv.btcD,
        usdcD: null,
        ethD: null,
        daiD: null,
        othersD: null,
        chg24: null,
        usdtMcapChg: null,
        series: priv.series
      };
      const snap = snapshotFromLive(live, {
        mode: priv.series.length >= 20 ? 'live' : 'live_proxy',
        label: priv.series.length >= 20 ? 'LIVE' : 'LIVE PROXY',
        sourceId: `private:${priv.host}`,
        reasons: [
          `فید خصوصی دامیننس از ${priv.host}`,
          'اگر سری CRYPTOCAP نباشد هنوز LIVE PROXY است'
        ]
      });
      cache = snap;
      cacheAt = now;
      markSource('dominance', {
        mode: snap.mode,
        label: snap.label,
        ok: snap.ok,
        lastOkAt: snap.refreshedAt,
        detail: `USDT.D=${snap.usdtDominance}`
      });
      return snap;
    }
  } catch (e) {
    errors.push(`private:${e.message}`);
  }

  try {
    const cg = await fetchCoinGecko(signal);
    const snap = snapshotFromLive(cg, {
      mode: 'live_proxy',
      label: 'LIVE PROXY',
      sourceId: 'coingecko_global',
      reasons: [
        'USDT.D / USDC.D / BTC.D / ETH.D از CoinGecko market_cap_percentage',
        'این پروکسی عمومی است، نه TradingView CRYPTOCAP',
        'منابع دامیننس با قیمت صرافی مخلوط نمی‌شوند'
      ]
    });
    cache = snap;
    cacheAt = now;
    markSource('dominance', {
      mode: 'live_proxy',
      label: 'LIVE PROXY',
      ok: true,
      lastOkAt: snap.refreshedAt,
      lastError: null,
      detail: `USDT.D=${snap.usdtDominance?.toFixed?.(2)} BTC.D=${snap.btcDominance?.toFixed?.(2)}`
    });
    markSource('cryptocap', {
      mode: 'blocked',
      label: 'BLOCKED',
      ok: false,
      detail: 'TradingView CRYPTOCAP needs private/session feed — not invented'
    });
    return snap;
  } catch (e) {
    errors.push(`coingecko:${e.message}`);
  }

  if (cache && (cache.mode === 'live' || cache.mode === 'live_proxy') && Date.now() - cacheAt < STALE_MS) {
    const aged = {
      ...cache,
      stale: Date.now() - cacheAt > 15 * 60_000,
      reasons: [
        `فید تازه قطع شد؛ آخرین اسنپ‌شات زنده نگه داشته شد: ${errors.join(' | ')}`,
        ...(cache.reasons || [])
      ]
    };
    markSource('dominance', {
      mode: aged.mode,
      label: aged.label,
      ok: aged.ok,
      stale: aged.stale,
      lastError: errors.join(' | '),
      detail: 'serving last-good dominance snapshot'
    });
    return aged;
  }

  markSource('dominance', {
    mode: 'blocked',
    label: 'BLOCKED',
    ok: false,
    lastError: errors.join(' | '),
    detail: 'live dominance failed'
  });

  if (modePref === 'live') return blocked(`فید دامیننس قطع: ${errors.join(' | ')}`);
  const d = demoDominance(`فید زنده قطع شد → DEMO: ${errors.join(' | ')}`);
  markSource('dominance', { mode: 'demo', label: 'DEMO', ok: true, detail: d.reasons[0] });
  return d;
}

export async function getDominanceSnapshot(prefer = 'auto') {
  return collectDominance({ prefer });
}

export function decideRelayPolicy(dom, side) {
  if (!dom?.ok) return { decision: 'blocked', paperOnly: true, reason: 'dominance_blocked' };
  if (side === 'LONG') return { decision: 'paper_only', paperOnly: true, reason: 'longs_paper_only_since_2026-12-05' };
  if (dom.mode === 'demo') return { decision: 'paper_only', paperOnly: true, reason: 'dominance_demo_mode' };
  if (dom.stale) return { decision: 'paper_only', paperOnly: true, reason: 'dominance_stale' };
  return { decision: 'relay_rules', paperOnly: false, reason: null };
}

export const dominanceAgent = {
  id: 'dominance',
  group: 'signal',
  role: 'dominance_gate',
  contextOnly: false,
  async run({ signal }) {
    const snap = await collectDominance({ signal });
    return { ok: snap.ok || snap.mode === 'demo', snapshot: snap };
  }
};
