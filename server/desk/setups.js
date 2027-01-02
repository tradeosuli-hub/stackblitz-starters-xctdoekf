/**
 * 4H direction, 1H order block on a validated level, second 15m pullback.
 * Entry at block mid. Stop beyond the block by 0.8 × 15m ATR.
 * TP1 1.5R, TP2 2.5R. A waiting pullback is not a signal.
 */

import { atr, findBlocks, levels, trend } from './structure.js';

const MIN_IMPULSE = 4;

function levelInBlock(block, lvls, tol) {
  let best = null;
  for (const lv of lvls) {
    if (block.low - tol <= lv.price && lv.price <= block.high + tol) {
      if (!best || lv.reactions > best.reactions) best = lv;
    }
  }
  return best;
}

export function m15Touches(block, c15m, a15) {
  const tol = a15 * 0.2;
  let touches = 0;
  let outside = 2;
  for (const c of c15m.slice(-48)) {
    const inZone = c.l <= block.high + tol && c.h >= block.low - tol;
    if (inZone) {
      if (outside >= 2) touches += 1;
      outside = 0;
    } else {
      outside += 1;
    }
  }
  return touches;
}

export function costInR(entry, stop, feeRt = 0.0015) {
  const riskPct = Math.abs(entry - stop) / entry;
  if (!(riskPct > 0)) return Infinity;
  return feeRt / riskPct;
}

function buildSetup(c15m, block, lvls, t4) {
  if (block.returns < 1 || block.impulse < MIN_IMPULSE) return null;
  const direction = block.dir === 'bearish' ? 'SHORT' : 'LONG';
  if (t4 === 'down' && direction !== 'SHORT') return null;
  if (t4 === 'up' && direction !== 'LONG') return null;
  const price = c15m[c15m.length - 1].c;
  const a15 = atr(c15m) || price * 0.003;
  const lvl = levelInBlock(block, lvls, a15 * 0.3);
  if (!lvl) return null;
  const entry = block.mid;
  const hunt = a15 * 0.8;
  const stop = direction === 'SHORT' ? block.high + hunt : block.low - hunt;
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return null;
  const tp1 = direction === 'SHORT' ? entry - risk * 1.5 : entry + risk * 1.5;
  const tp2 = direction === 'SHORT' ? entry - risk * 2.5 : entry + risk * 2.5;
  const touches = m15Touches(block, c15m, a15);
  const feeGate = costInR(entry, stop, 0.0015);
  return {
    dir: direction,
    entry,
    stop,
    tp1,
    tp2,
    risk,
    atr15: a15,
    stopPct: (risk / entry) * 100,
    touches,
    waiting: touches < 2,
    impulse: block.impulse,
    costInR: feeGate,
    feeRejected: feeGate >= 0.25,
    block: {
      low: block.low,
      high: block.high,
      dir: block.dir,
      returns: block.returns,
      impulse: block.impulse,
      t: block.t
    },
    level: lvl.price,
    levelReactions: lvl.reactions
  };
}

export function readSetup(symbol, c4h, c1h, c15m) {
  const notes = [];
  if (c4h.length < 200 || c1h.length < 200 || c15m.length < 60) {
    return {
      symbol,
      setup: null,
      gate: 'short_history',
      gateFa: 'تاریخچهٔ بسته کوتاه است',
      trend4h: 'unknown',
      trend1h: 'unknown',
      blocks: 0,
      levels: 0,
      notes
    };
  }
  const t4 = trend(c4h);
  const t1 = trend(c1h);
  const lv4 = levels(c4h);
  const lv1 = levels(c1h);
  const want = t4 === 'down' ? 'bearish' : t4 === 'up' ? 'bullish' : null;
  let blocks = [];
  if (want) blocks = findBlocks(c1h, want).filter((b) => b.valid);
  blocks.sort((a, b) => b.returns - a.returns || b.impulse - a.impulse);

  if (t4 === 'range') {
    return {
      symbol,
      setup: null,
      gate: 'range_4h',
      gateFa: 'جهت ۴ ساعته رنج است',
      trend4h: t4,
      trend1h: t1,
      blocks: 0,
      levels: lv4.length + lv1.length,
      notes: ['4H direction is range; no setup']
    };
  }

  const cands = blocks.map((b) => buildSetup(c15m, b, lv4.concat(lv1), t4)).filter(Boolean);
  if (!cands.length) {
    return {
      symbol,
      setup: null,
      gate: blocks.length ? 'no_level' : 'no_block',
      gateFa: blocks.length ? 'اوردر بلاک روی سطح معتبر نیست' : 'اوردر بلاک ۱ ساعته معتبر نیست',
      trend4h: t4,
      trend1h: t1,
      blocks: blocks.length,
      levels: lv4.length + lv1.length,
      notes
    };
  }
  const ready = cands.filter((c) => !c.waiting && !c.feeRejected);
  const waiting = cands.filter((c) => c.waiting);
  const feeHeld = cands.filter((c) => !c.waiting && c.feeRejected);
  const pool = ready.length ? ready : cands;
  const setup = pool.reduce((best, c) => (
    c.touches > best.touches || (c.touches === best.touches && c.impulse > best.impulse) ? c : best
  ));
  let gate = null;
  let gateFa = null;
  if (setup.waiting) {
    gate = 'second_pullback';
    gateFa = 'منتظر پولبک دوم ۱۵ دقیقه';
  } else if (setup.feeRejected) {
    gate = 'fee_gate';
    gateFa = 'دروازه کارمزد: cost_in_r دست‌کم ۰٫۲۵R';
  }
  return {
    symbol,
    setup,
    gate,
    gateFa,
    trend4h: t4,
    trend1h: t1,
    blocks: blocks.length,
    levels: lv4.length + lv1.length,
    readyCount: ready.length,
    waitingCount: waiting.length,
    feeHeldCount: feeHeld.length,
    notes
  };
}

export function dominanceAgrees(direction, symbol, regime) {
  if (!regime || !['BULLISH', 'BEARISH', 'RANGE'].includes(regime)) return false;
  if (direction === 'LONG' && regime === 'BEARISH') return false;
  if (direction === 'SHORT' && regime === 'BULLISH') return false;
  if (symbol === 'BTCUSDT' && direction === 'LONG' && regime === 'BEARISH') return false;
  return true;
}
