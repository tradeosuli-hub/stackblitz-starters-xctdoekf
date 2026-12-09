/**
 * دروازهٔ اول دامیننس
 * LIVE proxy: CoinGecko global (BTC.D≈btc dominance). USDT.D کامل بدون CRYPTOCAP ممکن نیست → DEMO/proxy.
 */

import axios from 'axios';
import { DOM_AGREE } from './constants.js';

let cache = null;
let cacheAt = 0;
const CACHE_MS = 60_000;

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

function demoDominance() {
  // رژیم ساختگی پایدار برای DEMO — واضح برچسب می‌خورد
  return {
    ok: true,
    mode: 'demo',
    label: 'DEMO',
    regime: 'rising',
    regimeKey: 'rising',
    btcDominance: null,
    usdtProxy: null,
    domScore: -0.35, // به نفع شورت در رژیم rising USDT.D
    agreeLong: false,
    agreeShort: true,
    reasons: ['دامیننس واقعی CRYPTOCAP در دسترس نیست؛ رژیم DEMO (USDT.D صعودی فرضی)'],
    refreshedAt: new Date().toISOString(),
    tehran: tehranParts().stamp
  };
}

async function fetchLiveProxy() {
  const { data } = await axios.get('https://api.coingecko.com/api/v3/global', { timeout: 8000 });
  const g = data?.data || {};
  const btcDom = Number(g.market_cap_percentage?.btc ?? NaN);
  const ethDom = Number(g.market_cap_percentage?.eth ?? NaN);
  // تقریب: سهم استیبل‌ها در دادهٔ عمومی نیست؛ از تغییر ۲۴س BTC.D به‌عنوان زمینه استفاده می‌شود
  const change24 = Number(g.market_cap_change_percentage_24h_usd ?? 0);

  // امتیاز ساده: BTC.D بالا + بازار نزولی → به نفع شورت آلت
  let domScore = 0;
  if (!Number.isNaN(btcDom)) {
    if (btcDom > 55) domScore -= 0.2;
    else if (btcDom < 48) domScore += 0.15;
  }
  if (change24 < -1) domScore -= 0.2;
  else if (change24 > 1) domScore += 0.15;

  // رژیم پروکسی: اگر BTC.D بالا و بازار ضعیف → rising USDT-like
  let regime = 'range';
  if (btcDom > 54 && change24 <= 0) regime = 'rising';
  else if (btcDom < 50 && change24 > 0) regime = 'falling';

  const agreeLong = domScore > DOM_AGREE;
  const agreeShort = domScore < -DOM_AGREE;

  return {
    ok: true,
    mode: 'live_proxy',
    label: 'LIVE PROXY',
    regime,
    regimeKey: regime,
    btcDominance: btcDom,
    ethDominance: ethDom,
    marketCapChange24h: change24,
    usdtProxy: null,
    domScore: Number(domScore.toFixed(3)),
    agreeLong,
    agreeShort,
    reasons: [
      'BTC.D از CoinGecko (پروکسی؛ نه CRYPTOCAP:USDT.D کامل)',
      'بدون سری تاریخی USDT.D/DXY — هم‌خوانی دقیق موتور زنده ممکن نیست'
    ],
    refreshedAt: new Date().toISOString(),
    tehran: tehranParts().stamp
  };
}

/**
 * @param {'auto'|'live'|'demo'} prefer
 */
export async function getDominanceSnapshot(prefer = 'auto') {
  const forceDemo = prefer === 'demo' || process.env.DOMINANCE_MODE === 'demo';
  if (forceDemo) return demoDominance();

  const now = Date.now();
  if (cache && now - cacheAt < CACHE_MS) return cache;

  try {
    const snap = await fetchLiveProxy();
    cache = snap;
    cacheAt = now;
    return snap;
  } catch (err) {
    if (prefer === 'live') {
      return {
        ok: false,
        mode: 'blocked',
        label: 'BLOCKED',
        regime: 'unknown',
        regimeKey: 'unknown',
        domScore: 0,
        agreeLong: false,
        agreeShort: false,
        reasons: [`فید دامیننس قطع: ${err.message}`],
        refreshedAt: new Date().toISOString(),
        tehran: tehranParts().stamp
      };
    }
    const d = demoDominance();
    d.reasons.unshift(`فید زنده قطع شد → DEMO: ${err.message}`);
    return d;
  }
}

export function decideRelayPolicy(dom, side) {
  if (!dom.ok) return { decision: 'blocked', paperOnly: true, reason: 'dominance_blocked' };
  if (side === 'LONG') return { decision: 'paper_only', paperOnly: true, reason: 'longs_paper_only_since_2026-12-05' };
  if (dom.mode === 'demo') return { decision: 'paper_only', paperOnly: true, reason: 'dominance_demo_mode' };
  return { decision: 'relay_rules', paperOnly: false, reason: null };
}
