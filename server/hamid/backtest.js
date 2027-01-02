/**
 * Historical backtest of Hamid dominance → map → probe → confirm pipeline.
 * Uses live-fetchable public klines; dominance is a frozen proxy/demo snapshot
 * (no public CRYPTOCAP:USDT.D history) — see method notes in the report.
 */

import { analyzeSymbol } from './engine.js';
import { classifyRecord } from './relay.js';
import { engineClockOk } from './dominance.js';
import { FEE_RT, DEFAULT_SYMBOLS } from './constants.js';
import { getHistoricalKlines } from '../market/klines.js';
import { getDominanceSnapshot } from './dominance.js';

const TF15 = 900;
const MAX_HOLD_BARS = 192;
const WINDOW_15 = 200;
const WINDOW_1H = 200;

function sliceEndingAt(klines, endTsMs, maxBars) {
  const end = klines.filter((k) => k.timestamp <= endTsMs);
  return end.slice(Math.max(0, end.length - maxBars));
}

function align1h(klines1h, nowSec) {
  // closedOnly inside analyzeSymbol uses nowSec; keep raw list ending at/before now
  const endMs = nowSec * 1000;
  return klines1h.filter((k) => k.timestamp + 3600_000 <= endMs + 1);
}

/**
 * Manage one paper trade forward on 15m bars.
 * Rules: 50% at T1 → stop to BE + trail 15m swings; remainder at T2; max 192 bars; fee FEE_RT on full notional R.
 */
export function simulateTrade(signal, bars15FromEntry, feeRt = FEE_RT) {
  const side = signal.side;
  const entry = signal.entry;
  const t1 = signal.t1;
  const t2 = signal.t2;
  let stop = signal.stop;
  const risk = Math.abs(entry - signal.stop);
  if (!(risk > 0) || !bars15FromEntry.length) {
    return {
      outcome: 'invalid',
      rMultiple: 0,
      barsHeld: 0,
      hitT1: false,
      hitT2: false,
      exitPrice: entry,
      feeR: 0
    };
  }

  let qty = 1;
  let realized = 0;
  let hitT1 = false;
  let hitT2 = false;
  let exitPrice = entry;
  let outcome = 'timeout';
  let barsHeld = 0;
  let be = false;

  for (let i = 0; i < Math.min(bars15FromEntry.length, MAX_HOLD_BARS); i++) {
    const bar = bars15FromEntry[i];
    barsHeld = i + 1;
    const hi = bar.high;
    const lo = bar.low;

    // stop first (conservative same-bar ambiguity)
    const stopped = side === 'LONG' ? lo <= stop : hi >= stop;
    if (stopped) {
      exitPrice = stop;
      const pnl = side === 'LONG' ? (exitPrice - entry) * qty : (entry - exitPrice) * qty;
      realized += pnl;
      outcome = be || hitT1 ? (realized >= 0 ? 'be_or_trail' : 'stop') : 'stop';
      qty = 0;
      break;
    }

    if (!hitT1) {
      const t1Hit = side === 'LONG' ? hi >= t1 : lo <= t1;
      if (t1Hit) {
        hitT1 = true;
        const half = 0.5;
        const pnl = side === 'LONG' ? (t1 - entry) * half : (entry - t1) * half;
        realized += pnl;
        qty -= half;
        stop = entry; // BE
        be = true;
      }
    }

    if (hitT1 && qty > 0) {
      // trail on recent 15m swings; never loosen past BE (entry)
      const look = bars15FromEntry.slice(Math.max(0, i - 3), i + 1);
      if (side === 'LONG') {
        const swing = Math.min(...look.map((b) => b.low));
        stop = Math.max(entry, swing);
      } else {
        const swing = Math.max(...look.map((b) => b.high));
        stop = Math.min(entry, swing);
      }

      const t2Hit = side === 'LONG' ? hi >= t2 : lo <= t2;
      if (t2Hit) {
        hitT2 = true;
        const pnl = side === 'LONG' ? (t2 - entry) * qty : (entry - t2) * qty;
        realized += pnl;
        exitPrice = t2;
        qty = 0;
        outcome = 't2';
        break;
      }
    }
  }

  if (qty > 0) {
    const last = bars15FromEntry[barsHeld - 1] || bars15FromEntry[0];
    exitPrice = last.close;
    const pnl = side === 'LONG' ? (exitPrice - entry) * qty : (entry - exitPrice) * qty;
    realized += pnl;
    qty = 0;
    outcome = hitT1 ? 'timeout_after_t1' : 'timeout';
  }

  // R after fees: round-turn fee on notional ≈ feeRt * entry / risk in R units
  const feeInR = (feeRt * entry) / risk;
  const rMultiple = realized / risk - feeInR;

  return {
    outcome,
    rMultiple: Number(rMultiple.toFixed(3)),
    barsHeld,
    hitT1,
    hitT2,
    exitPrice,
    feeR: Number(feeInR.toFixed(3)),
    grossR: Number((realized / risk).toFixed(3))
  };
}

function parseSymbols(raw) {
  if (!raw || !String(raw).trim()) return DEFAULT_SYMBOLS.slice(0, 6);
  return String(raw)
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * @param {{
 *   symbols?: string[],
 *   days?: number,
 *   dominanceMode?: string,
 *   respectClock?: boolean,
 *   stepBars?: number,
 *   onProgress?: (msg: string) => void
 * }} [opts]
 */
export async function runBacktest(opts = {}) {
  const symbols = opts.symbols || parseSymbols(process.env.BACKTEST_SYMBOLS || process.env.SCAN_SYMBOLS);
  const days = Number(opts.days || process.env.BACKTEST_DAYS || 14);
  const respectClock = opts.respectClock !== false && process.env.BACKTEST_IGNORE_CLOCK !== '1';
  const stepBars = Math.max(1, Number(opts.stepBars || process.env.BACKTEST_STEP || 1));
  const log = opts.onProgress || (() => {});

  const preferDom = opts.dominanceMode || process.env.BACKTEST_DOMINANCE || process.env.DOMINANCE_MODE || 'demo';
  const dominance = await getDominanceSnapshot(preferDom);
  // Freeze snapshot for whole run (no historical CRYPTOCAP series)
  dominance.backtestFrozen = true;
  dominance.reasons = [
    ...(dominance.reasons || []),
    'بک‌تست: دامیننس ثابت برای کل دوره (سری تاریخی CRYPTOCAP:USDT.D عمومی نیست)'
  ];

  const startedAt = new Date().toISOString();
  const perSymbol = [];
  const trades = [];
  const probes = [];
  const signals = [];
  let dataSource = null;

  for (const symbol of symbols) {
    log(`fetch ${symbol} 15m/1h × ${days}d…`);
    const [m15, h1] = await Promise.all([
      getHistoricalKlines(symbol, '15m', { days: days + 3 }),
      getHistoricalKlines(symbol, '1h', { days: days + 5 })
    ]);
    dataSource = dataSource || m15.source;
    const k15 = m15.klines;
    const k1h = h1.klines;
    if (k15.length < 100 || k1h.length < 60) {
      perSymbol.push({ symbol, ok: false, error: 'thin history', bars15: k15.length, bars1h: k1h.length });
      continue;
    }

    const cutoff = k15[k15.length - 1].timestamp - days * 86400_000;
    const startIdx = Math.max(WINDOW_15, k15.findIndex((k) => k.timestamp >= cutoff));
    let openUntil = -1;
    let symbolSignals = 0;
    let symbolProbes = 0;
    let symbolTrades = 0;

    for (let i = startIdx; i < k15.length - 1; i += stepBars) {
      if (i <= openUntil) continue;
      const bar = k15[i];
      const nowSec = Math.floor(bar.timestamp / 1000) + TF15; // treat bar as closed
      if (respectClock && !engineClockOk(new Date(nowSec * 1000))) continue;

      const win15 = sliceEndingAt(k15, bar.timestamp, WINDOW_15);
      const win1h = align1h(sliceEndingAt(k1h, bar.timestamp + 3600_000, WINDOW_1H + 5), nowSec);
      if (win15.length < 80 || win1h.length < 50) continue;

      const analysis = analyzeSymbol({
        symbol,
        klines15: win15,
        klines1h: win1h,
        dominance,
        nowSec
      });
      if (!analysis.ok) continue;

      for (const p of analysis.probes || []) {
        symbolProbes += 1;
        probes.push(classifyRecord({ ...p, createdAt: new Date(nowSec * 1000).toISOString() }, new Date(nowSec * 1000)));
      }

      for (const s of analysis.signals || []) {
        symbolSignals += 1;
        const classified = classifyRecord(
          { ...s, createdAt: new Date(nowSec * 1000).toISOString() },
          new Date(nowSec * 1000)
        );
        signals.push(classified);

        const forward = k15.slice(i + 1);
        const sim = simulateTrade(classified, forward);
        const trade = {
          id: classified.id,
          symbol,
          side: classified.side,
          zoneKind: classified.zoneKind,
          entry: classified.entry,
          stop: classified.stop,
          t1: classified.t1,
          t2: classified.t2,
          rr: classified.rr,
          score: classified.score,
          barTime: classified.barTime,
          paperOnly: classified.paperOnly,
          ledgerStatus: classified.ledgerStatus,
          ...sim
        };
        trades.push(trade);
        symbolTrades += 1;
        openUntil = i + Math.max(1, sim.barsHeld);
      }
    }

    perSymbol.push({
      symbol,
      ok: true,
      bars15: k15.length,
      bars1h: k1h.length,
      source15: m15.source,
      source1h: h1.source,
      probes: symbolProbes,
      signals: symbolSignals,
      trades: symbolTrades,
      from: new Date(k15[startIdx]?.timestamp || k15[0].timestamp).toISOString(),
      to: new Date(k15[k15.length - 1].timestamp).toISOString()
    });
    log(`done ${symbol}: probes=${symbolProbes} signals=${symbolSignals} trades=${symbolTrades}`);
  }

  const closed = trades.filter((t) => t.outcome !== 'invalid');
  const wins = closed.filter((t) => t.rMultiple > 0);
  const losses = closed.filter((t) => t.rMultiple <= 0);
  const sumR = closed.reduce((s, t) => s + t.rMultiple, 0);
  const avgR = closed.length ? sumR / closed.length : 0;
  const avgRR = closed.length
    ? closed.reduce((s, t) => s + (t.rr || 0), 0) / closed.length
    : 0;
  const winRate = closed.length ? wins.length / closed.length : 0;

  const periodFrom = perSymbol.filter((p) => p.ok).map((p) => p.from).sort()[0] || null;
  const periodTo = perSymbol.filter((p) => p.ok).map((p) => p.to).sort().at(-1) || null;

  return {
    meta: {
      startedAt,
      finishedAt: new Date().toISOString(),
      days,
      symbols,
      stepBars,
      respectClock,
      dataSource,
      dominance: {
        mode: dominance.mode,
        label: dominance.label,
        regime: dominance.regime,
        domScore: dominance.domScore,
        frozen: true,
        reasons: dominance.reasons
      },
      feeRt: FEE_RT,
      maxHoldBars: MAX_HOLD_BARS,
      method: 'Hamid dominance→map→probe→confirm; paper sim 50% T1 / trail / T2'
    },
    metrics: {
      probes: probes.length,
      signals: signals.length,
      trades: closed.length,
      wins: wins.length,
      losses: losses.length,
      winRate: Number((winRate * 100).toFixed(2)),
      avgR: Number(avgR.toFixed(3)),
      sumR: Number(sumR.toFixed(3)),
      avgSignalRR: Number(avgRR.toFixed(3)),
      periodFrom,
      periodTo
    },
    perSymbol,
    trades: closed,
    probes: probes.slice(0, 50),
    signals: signals.slice(0, 50)
  };
}
