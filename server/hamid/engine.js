/**
 * موتور سیگنال حمید — پورت عملیاتی (تحلیل فقط)
 * probe ۱۰٪ روی لمس ناحیه + تأیید ۹۰٪ با فتیلهٔ رد
 */

import { atr, rsi, closedOnly, toBars } from './bars.js';
import {
  detectOrderBlocks,
  detectFVG,
  detectSR1h,
  channelPosition,
  updateZoneStates
} from './zones.js';
import {
  WATCH_BARS,
  PROBE_STOP,
  MIN_PRE_PASSES,
  QUORUM,
  DOM_AGREE,
  MAX_STOP,
  MIN_STOP_ATR,
  ZONE_PRIORITY,
  ENGINE_PROBE_KINDS,
  PARAMS,
  PARAM_FA
} from './constants.js';
import { decideRelayPolicy } from './dominance.js';

function lastIdx(bars) {
  return bars.c.length - 1;
}

function rejectionCandle(bars, i, side) {
  const body = Math.abs(bars.c[i] - bars.o[i]);
  const lw = Math.min(bars.o[i], bars.c[i]) - bars.l[i];
  const uw = bars.h[i] - Math.max(bars.o[i], bars.c[i]);
  if (side === 'LONG') return lw > 0 && lw >= body;
  return uw > 0 && uw >= body;
}

function overlaps(a, b) {
  return Math.min(a.top, b.top) >= Math.max(a.bottom, b.bottom);
}

function scoreParams({ side, dom, zone, fvg, chpos, structureOk, bars15, watchFrom, dxyBias }) {
  const i = lastIdx(bars15);
  const a = atr(bars15, 14);
  const r = rsi(bars15.c, 14);
  const volMa = bars15.v.slice(Math.max(0, i - 20), i).reduce((s, x) => s + x, 0) / Math.max(1, Math.min(20, i));
  const params = {
    dxy: dxyBias == null ? null : (side === 'LONG' ? dxyBias <= 0 : dxyBias >= 0),
    trendline: side === 'LONG' ? chpos <= 0.4 : chpos >= 0.6,
    dominance: side === 'LONG' ? dom.domScore > DOM_AGREE : dom.domScore < -DOM_AGREE,
    ob_channel: side === 'LONG' ? zone.mid <= (bars15.c[i] * 1.02) : zone.mid >= (bars15.c[i] * 0.98),
    structure: structureOk,
    fvg_ob: fvg.some((f) => f.side === side && overlaps(f, zone)),
    band_history: zone.state === 'fresh' || zone.state === 'wall',
    rsi_div: (() => {
      const slice = r.slice(watchFrom, i + 1).filter((x) => x != null);
      if (!slice.length) return null;
      const m = side === 'LONG' ? Math.min(...slice) : Math.max(...slice);
      return side === 'LONG' ? m <= 40 : m >= 60;
    })(),
    volume: bars15.v[i] >= 1.2 * (volMa || bars15.v[i]),
    news: null // هرگز True در سیستم واقعی
  };

  const passes = PARAMS.filter((k) => params[k] === true).length;
  const detail = PARAMS.map((k) => ({
    id: k,
    fa: PARAM_FA[k],
    value: params[k]
  }));
  return { passes, params, detail };
}

function structureBias(bars) {
  const n = bars.c.length;
  if (n < 30) return 0;
  const recent = bars.c.slice(-20);
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (last > first * 1.01) return 1;
  if (last < first * 0.99) return -1;
  return 0;
}

function buildTargets(bars1h, bars15, side, entry, stop) {
  const a15 = atr(bars15, 14);
  const a1h = atr(bars1h, 14);
  const i15 = lastIdx(bars15);
  const i1h = lastIdx(bars1h);
  const minDist = Math.max(0.3 * (a15[i15] || 0), 0.5 * (a1h[i1h] || 0));
  const risk = Math.abs(entry - stop);
  const candidates = [];
  for (let j = Math.max(0, i1h - 40); j < i1h; j++) {
    const swingH = bars1h.h[j];
    const swingL = bars1h.l[j];
    if (side === 'LONG' && swingH > entry + minDist) candidates.push(swingH);
    if (side === 'SHORT' && swingL < entry - minDist) candidates.push(swingL);
  }
  candidates.sort((a, b) => (side === 'LONG' ? a - b : b - a));
  let t1 = candidates[0];
  if (!t1) {
    t1 = side === 'LONG' ? entry + Math.max(risk * 1.5, minDist) : entry - Math.max(risk * 1.5, minDist);
  }
  let t2 = candidates.find((c) => Math.abs(c - t1) >= 0.5 * (a1h[i1h] || risk));
  if (!t2) t2 = side === 'LONG' ? entry + (t1 - entry) * 2 : entry - (entry - t1) * 2;
  const rr = risk > 0 ? Math.abs(t1 - entry) / risk : 0;
  return { t1, t2, rr };
}

function fourConditionStop(bars15, bars1h, side, zone, entry) {
  const a = atr(bars15, 14);
  const i = lastIdx(bars15);
  const atrI = a[i] || entry * 0.01;
  let stop = side === 'LONG' ? zone.bottom - 0.1 * atrI : zone.top + 0.1 * atrI;

  // سوئینگ جارو‌شده در پنجرهٔ اخیر
  const look = bars15.l.slice(-8);
  const high = bars15.h.slice(-8);
  if (side === 'LONG') stop = Math.min(stop, Math.min(...look) - 0.1 * atrI);
  else stop = Math.max(stop, Math.max(...high) + 0.1 * atrI);

  const riskPct = Math.abs(entry - stop) / entry;
  if (riskPct <= 0) return { stop: null, reject: 'bad_stop' };
  if (riskPct > MAX_STOP) return { stop, reject: 'huge_stop_wait', riskPct };
  if (Math.abs(entry - stop) < MIN_STOP_ATR * atrI) {
    stop = side === 'LONG' ? entry - MIN_STOP_ATR * atrI : entry + MIN_STOP_ATR * atrI;
  }
  return { stop, reject: null, riskPct: Math.abs(entry - stop) / entry };
}

function touchEvents(zones, bars15) {
  const i = lastIdx(bars15);
  if (i < 1) return [];
  const events = [];
  for (const z of zones) {
    const prev = bars15.c[i - 1];
    const hi = bars15.h[i];
    const lo = bars15.l[i];
    let touched = false;
    if (z.side === 'LONG' && prev > z.edge && lo <= z.edge) touched = true;
    if (z.side === 'SHORT' && prev < z.edge && hi >= z.edge) touched = true;
    if (!touched) continue;
    const pri = (ZONE_PRIORITY[z.kind] || 0) + 0.1 * (z.strength || 1);
    events.push({ zone: z, priority: pri });
  }
  events.sort((a, b) => b.priority - a.priority);
  return events;
}

/**
 * تحلیل یک نماد با دادهٔ ۱۵m و ۱h
 */
export function analyzeSymbol({ symbol, klines15, klines1h, dominance, nowSec = Math.floor(Date.now() / 1000) }) {
  const raw15 = toBars(klines15);
  const raw1h = toBars(klines1h);
  const bars15 = closedOnly(raw15, 900, nowSec);
  const bars1h = closedOnly(raw1h, 3600, nowSec);

  if (bars15.c.length < 80 || bars1h.c.length < 50) {
    return { symbol, ok: false, error: 'تاریخچهٔ کندل کافی نیست', dataQuality: 'thin' };
  }

  let ob15 = detectOrderBlocks(bars15, 'ob15');
  let ob1h = detectOrderBlocks(bars1h, 'ob1h');
  let sr = detectSR1h(bars1h);
  let zones = updateZoneStates([...ob15, ...ob1h, ...sr], bars15);
  const fvg = detectFVG(bars15);
  const { chpos } = channelPosition(bars1h);
  const struct15 = structureBias(bars15);
  const struct1h = structureBias(bars1h);

  const price = bars15.c[lastIdx(bars15)];
  const touches = touchEvents(zones.filter((z) => ENGINE_PROBE_KINDS.has(z.kind)), bars15);

  const watches = [];
  const probes = [];
  const signals = [];

  for (const { zone } of touches.slice(0, 2)) {
    const side = zone.side;
    const structureOk = side === 'LONG'
      ? (struct1h === 1 || (struct1h === 0 && struct15 === 1))
      : (struct1h === -1 || (struct1h === 0 && struct15 === -1));

    const pre = scoreParams({
      side,
      dom: dominance,
      zone,
      fvg,
      chpos,
      structureOk,
      bars15,
      watchFrom: Math.max(0, lastIdx(bars15) - WATCH_BARS),
      dxyBias: null
    });

    const probeStop = side === 'LONG' ? zone.edge * (1 - PROBE_STOP) : zone.edge * (1 + PROBE_STOP);
    const watch = {
      kind: 'watch',
      symbol,
      side,
      zoneKind: zone.kind,
      zoneState: zone.state,
      edge: zone.edge,
      probeEntry: zone.edge,
      probeStop,
      preScore: pre.passes,
      params: pre.detail,
      windowBars: WATCH_BARS
    };
    watches.push(watch);

    const domAgree = side === 'LONG' ? dominance.domScore > DOM_AGREE : dominance.domScore < -DOM_AGREE;
    if (domAgree && pre.passes >= MIN_PRE_PASSES && ENGINE_PROBE_KINDS.has(zone.kind)) {
      const policy = decideRelayPolicy(dominance, side);
      probes.push({
        id: `${symbol}-probe-${zone.kind}-${bars15.t[lastIdx(bars15)]}`,
        kind: 'probe',
        labelFa: 'هشدار بذار (ورود آزمایشی ۱۰٪)',
        symbol,
        side,
        zoneKind: zone.kind,
        zoneState: zone.state,
        entry: zone.edge,
        stop: probeStop,
        preScore: pre.passes,
        params: pre.detail,
        dominance: {
          score: dominance.domScore,
          regime: dominance.regime,
          mode: dominance.mode,
          label: dominance.label
        },
        paperOnly: policy.paperOnly,
        relayDecision: policy.decision,
        relayReason: policy.reason,
        modelDisclaimer: 'خروجی مدل/ایجنت — تضمین سود نیست',
        barTime: bars15.t[lastIdx(bars15)],
        createdAt: new Date().toISOString()
      });
    }

    // تأیید روی آخرین کندل اگر فتیلهٔ رد
    const i = lastIdx(bars15);
    if (!rejectionCandle(bars15, i, side)) continue;
    if (Math.abs(price - zone.edge) > 0.5 * (atr(bars15, 14)[i] || price)) continue; // chasing

    const probeEntry = zone.edge;
    const avgEntry = 0.1 * probeEntry + 0.9 * bars15.c[i];
    const stopRes = fourConditionStop(bars15, bars1h, side, zone, avgEntry);
    if (stopRes.reject === 'bad_stop') continue;

    const targets = buildTargets(bars1h, bars15, side, avgEntry, stopRes.stop);
    if (targets.rr <= 1) continue;

    const full = scoreParams({
      side,
      dom: dominance,
      zone,
      fvg,
      chpos,
      structureOk,
      bars15,
      watchFrom: Math.max(0, i - WATCH_BARS),
      dxyBias: null
    });
    if (full.passes < QUORUM) continue;
    if (!domAgree) continue;

    const policy = decideRelayPolicy(dominance, side);
    signals.push({
      id: `${symbol}-signal-${zone.kind}-${bars15.t[i]}`,
      kind: 'signal',
      labelFa: 'پوزیشن باز کن (تأیید ۹۰٪)',
      symbol,
      side,
      zoneKind: zone.kind,
      zoneState: zone.state,
      entry: avgEntry,
      stop: stopRes.stop,
      t1: targets.t1,
      t2: targets.t2,
      rr: Number(targets.rr.toFixed(2)),
      riskPct: Number((stopRes.riskPct * 100).toFixed(2)),
      score: full.passes,
      preScore: pre.passes,
      params: full.detail,
      dominance: {
        score: dominance.domScore,
        regime: dominance.regime,
        mode: dominance.mode,
        label: dominance.label
      },
      paperOnly: policy.paperOnly || stopRes.reject === 'huge_stop_wait',
      relayDecision: stopRes.reject === 'huge_stop_wait' ? 'wait' : policy.decision,
      relayReason: stopRes.reject || policy.reason,
      modelDisclaimer: 'خروجی مدل/ایجنت — تضمین سود نیست',
      price,
      barTime: bars15.t[i],
      createdAt: new Date().toISOString()
    });
  }

  return {
    symbol,
    ok: true,
    price,
    chpos,
    structure: { m15: struct15, h1: struct1h },
    zones: zones.slice(-8).map((z) => ({
      kind: z.kind,
      side: z.side,
      top: z.top,
      bottom: z.bottom,
      state: z.state,
      edge: z.edge
    })),
    fvgCount: fvg.length,
    watches,
    probes,
    signals,
    candleSourceHint: 'closed 15m/1h only'
  };
}
