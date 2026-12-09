/** نقشهٔ نواحی: OB، FVG، S/R تقریبی مطابق strategy.py */

import { atr, pivotHighsLows } from './bars.js';
import { DISP } from './constants.js';

function body(bars, i) {
  return Math.abs(bars.c[i] - bars.o[i]);
}

function upperWick(bars, i) {
  return bars.h[i] - Math.max(bars.o[i], bars.c[i]);
}

function lowerWick(bars, i) {
  return Math.min(bars.o[i], bars.c[i]) - bars.l[i];
}

/**
 * اوردر بلاک: بدنه > مجموع سایه‌ها، رنگ خلاف حرکت بعدی، تأیید بسته‌شدن + جابه‌جایی
 */
export function detectOrderBlocks(bars, kind = 'ob15', maxKeep = 12) {
  const n = bars.c.length;
  const a = atr(bars, 14);
  const zones = [];

  for (let i = 2; i < n - 6; i++) {
    const bod = body(bars, i);
    const wicks = upperWick(bars, i) + lowerWick(bars, i);
    if (bod <= wicks || bod === 0) continue;

    const bearish = bars.c[i] < bars.o[i];
    const bullish = bars.c[i] > bars.o[i];
    let side = null;
    let top;
    let bottom;

    // OB صعودی از کندل نزولی؛ OB نزولی از کندل صعودی
    if (bearish) {
      side = 'LONG';
      bottom = bars.l[i];
      top = bars.o[i];
    } else if (bullish) {
      side = 'SHORT';
      bottom = bars.o[i];
      top = bars.h[i];
    } else continue;

    // تأیید ۱: بسته‌شدن آن‌سوی سقف/کف ظرف ۳ کندل
    let confirmed = false;
    for (let j = i + 1; j <= Math.min(i + 3, n - 1); j++) {
      if (side === 'LONG' && bars.c[j] > bars.h[i]) confirmed = true;
      if (side === 'SHORT' && bars.c[j] < bars.l[i]) confirmed = true;
    }
    if (!confirmed) continue;

    // تأیید ۲: جابه‌جایی
    const atrI = a[i] || a[n - 1] || 0;
    const need = Math.max(DISP * atrI, 2 * (bars.h[i] - bars.l[i]));
    let displaced = false;
    for (let j = i + 1; j <= Math.min(i + 5, n - 1); j++) {
      if (side === 'LONG' && bars.h[j] - bars.l[i] >= need) displaced = true;
      if (side === 'SHORT' && bars.h[i] - bars.l[j] >= need) displaced = true;
    }
    if (!displaced) continue;

    zones.push({
      kind,
      side,
      top,
      bottom,
      mid: (top + bottom) / 2,
      edge: side === 'LONG' ? top : bottom,
      createdAt: bars.t[i],
      barIndex: i,
      state: 'fresh',
      strength: 1
    });
  }

  return zones.slice(-maxKeep);
}

export function detectFVG(bars, tfLabel = '15m', maxKeep = 20) {
  const n = bars.c.length;
  const a = atr(bars, 14);
  const out = [];
  for (let i = 1; i < n - 1; i++) {
    const atrI = a[i] || 0;
    // شکاف صعودی: low[i+1] > high[i-1]
    if (bars.l[i + 1] - bars.h[i - 1] >= 0.15 * atrI && atrI > 0) {
      out.push({
        kind: 'fvg',
        tf: tfLabel,
        side: 'LONG',
        top: bars.l[i + 1],
        bottom: bars.h[i - 1],
        strength: 1,
        barIndex: i
      });
    }
    if (bars.l[i - 1] - bars.h[i + 1] >= 0.15 * atrI && atrI > 0) {
      out.push({
        kind: 'fvg',
        tf: tfLabel,
        side: 'SHORT',
        top: bars.l[i - 1],
        bottom: bars.h[i + 1],
        strength: 1,
        barIndex: i
      });
    }
  }
  return out.slice(-maxKeep);
}

export function detectSR1h(bars1h, maxKeep = 10) {
  const a = atr(bars1h, 14);
  const { highs, lows } = pivotHighsLows(bars1h, 3, 3);
  const zones = [];
  for (const p of lows.slice(-8)) {
    const atrI = a[p.i] || a[a.length - 1] || p.price * 0.01;
    zones.push({
      kind: 'sr1h',
      side: 'LONG',
      bottom: p.price - 0.1 * atrI,
      top: p.price + 0.25 * atrI,
      mid: p.price,
      edge: p.price + 0.25 * atrI,
      state: 'fresh',
      strength: 1,
      barIndex: p.i
    });
  }
  for (const p of highs.slice(-8)) {
    const atrI = a[p.i] || a[a.length - 1] || p.price * 0.01;
    zones.push({
      kind: 'sr1h',
      side: 'SHORT',
      bottom: p.price - 0.25 * atrI,
      top: p.price + 0.1 * atrI,
      mid: p.price,
      edge: p.price - 0.25 * atrI,
      state: 'fresh',
      strength: 1,
      barIndex: p.i
    });
  }
  return zones.slice(-maxKeep);
}

export function channelPosition(bars1h) {
  const { highs, lows } = pivotHighsLows(bars1h, 3, 3);
  if (highs.length < 2 || lows.length < 2) return { chpos: 0.5, top: null, bottom: null };
  const top = (highs[highs.length - 1].price + highs[highs.length - 2].price) / 2;
  const bottom = (lows[lows.length - 1].price + lows[lows.length - 2].price) / 2;
  const last = bars1h.c[bars1h.c.length - 1];
  const span = top - bottom || 1;
  const chpos = Math.min(1, Math.max(0, (last - bottom) / span));
  return { chpos, top, bottom };
}

export function updateZoneStates(zones, bars) {
  const a = atr(bars, 14);
  const last = bars.c.length - 1;
  const atrLast = a[last] || 0;
  return zones.map((z) => {
    const z2 = { ...z };
    const touched = bars.l[last] <= z.top && bars.h[last] >= z.bottom;
    if (!touched) return z2;
    if (z2.state === 'fresh') z2.state = 'wall';
    const mid = z.mid;
    if (z.side === 'LONG' && bars.c[last] < mid) z2.state = 'weakened';
    if (z.side === 'SHORT' && bars.c[last] > mid) z2.state = 'weakened';
    if (atrLast > 0) {
      const pierce = z.side === 'LONG'
        ? Math.max(0, z.bottom - bars.l[last])
        : Math.max(0, bars.h[last] - z.top);
      if (pierce > 0.5 * atrLast) z2.state = 'pierced';
    }
    return z2;
  });
}
