/**
 * Live paper settlement. No exchange order.
 * Fill window 24h, hold 24h after fill, trail from the prior bar's best price,
 * full exit at TP1, same-bar stop wins. Net R subtracts a 0.18% round-trip fee.
 */

export const FEE_REPORT = 0.0018;
export const FILL_MS = 24 * 3600_000;
export const HOLD_MS = 24 * 3600_000;

export function feeInR(entry, stop, feeRt = FEE_REPORT) {
  const riskPct = Math.abs(entry - stop) / entry;
  if (!(riskPct > 0)) return null;
  return feeRt / riskPct;
}

function trailStop(row, best) {
  const { dir, entry, tp1 } = row;
  let stop = row.stop;
  const path = Math.abs(tp1 - entry);
  if (!(path > 0) || best == null) return stop;
  const progressed = dir === 'LONG' ? best - entry : entry - best;
  if (progressed >= path / 3) {
    const be = dir === 'LONG' ? entry * 1.0015 : entry * 0.9985;
    stop = dir === 'LONG' ? Math.max(stop, be) : Math.min(stop, be);
  }
  if (progressed >= (2 * path) / 3) {
    const third = dir === 'LONG' ? entry + path / 3 : entry - path / 3;
    stop = dir === 'LONG' ? Math.max(stop, third) : Math.min(stop, third);
  }
  return stop;
}

export function settleRow(row, bars) {
  const after = bars.filter((b) => b.t > row.shownBar);
  let filledAt = row.filledAt || null;
  let best = row.best || null;
  let stop = row.stop;

  for (const bar of after) {
    if (filledAt == null) {
      if (bar.t - row.shownBar > FILL_MS) {
        return done(row, 'no_fill', 0, null, filledAt, stop, best);
      }
      const touched = bar.l <= row.entry && row.entry <= bar.h;
      if (!touched) continue;
      filledAt = bar.t;
      best = row.dir === 'LONG' ? bar.h : bar.l;
      // Fill bar: stop still the original stop. Same-bar stop wins over target.
      const hitStop = row.dir === 'LONG' ? bar.l <= row.stop : bar.h >= row.stop;
      const hitTp = row.dir === 'LONG' ? bar.h >= row.tp1 : bar.l <= row.tp1;
      if (hitStop) return done(row, 'stop', -1, row.stop, filledAt, row.stop, best);
      if (hitTp) return done(row, 'target', 1.5, row.tp1, filledAt, row.stop, best);
      continue;
    }

    stop = trailStop(row, best);
    const hitStop = row.dir === 'LONG' ? bar.l <= stop : bar.h >= stop;
    const hitTp = row.dir === 'LONG' ? bar.h >= row.tp1 : bar.l <= row.tp1;
    if (hitStop) {
      const outcome = stop === row.stop ? 'stop' : 'trail';
      const risk = Math.abs(row.entry - row.stop);
      const gross = row.dir === 'LONG' ? (stop - row.entry) / risk : (row.entry - stop) / risk;
      return done(row, outcome, gross, stop, filledAt, stop, best);
    }
    if (hitTp) return done(row, 'target', 1.5, row.tp1, filledAt, stop, best);

    best = row.dir === 'LONG' ? Math.max(best, bar.h) : Math.min(best, bar.l);

    if (bar.t - filledAt >= HOLD_MS) {
      const risk = Math.abs(row.entry - row.stop);
      const gross = row.dir === 'LONG' ? (bar.c - row.entry) / risk : (row.entry - bar.c) / risk;
      return done(row, 'timeout', gross, bar.c, filledAt, stop, best);
    }
  }

  return {
    status: 'shown',
    filledAt,
    best,
    trailStop: filledAt == null ? row.stop : trailStop(row, best)
  };
}

function done(row, outcome, grossR, exit, filledAt, stop, best) {
  const fee = feeInR(row.entry, row.stop, FEE_REPORT);
  const netR = outcome === 'no_fill' || fee == null ? 0 : grossR - fee;
  return {
    status: outcome === 'no_fill' ? 'expired' : 'settled',
    outcome,
    grossR,
    netR,
    feeR: fee,
    exit,
    filledAt,
    trailStop: stop,
    best
  };
}

export function summarizeJournal(rows) {
  const settled = rows.filter((r) => r.status === 'settled' && Number.isFinite(r.grossR));
  const n = settled.length;
  if (!n) {
    return {
      settled: 0,
      grossWinPct: null,
      trail: 0,
      target: 0,
      stop: 0,
      timeout: 0,
      meanGrossR: null,
      meanNetR: null,
      label: 'DEMO'
    };
  }
  const wins = settled.filter((r) => r.grossR > 0).length;
  const mean = (key) => settled.reduce((s, r) => s + r[key], 0) / n;
  return {
    settled: n,
    grossWinPct: (wins / n) * 100,
    trail: settled.filter((r) => r.outcome === 'trail').length,
    target: settled.filter((r) => r.outcome === 'target').length,
    stop: settled.filter((r) => r.outcome === 'stop').length,
    timeout: settled.filter((r) => r.outcome === 'timeout').length,
    meanGrossR: mean('grossR'),
    meanNetR: mean('netR'),
    label: 'DEMO'
  };
}

/** Latest fair paper backtest. Research numbers, not a live desk result and not a profit claim. */
export const FAIR_BACKTEST = {
  label: 'DEMO',
  source: 'fair paper backtest, public Bitunix window ending 2027-01-01 21:45 Europe/Berlin',
  settled: 150,
  grossWinPct: 72.7,
  trail: 93,
  target: 15,
  stop: 39,
  timeout: 3,
  meanGrossR: 0.017,
  meanNetR: -0.151,
  feePct: 0.18,
  outOfSampleSettled: 69,
  outOfSampleMeanNetR: -0.19,
  note: 'حد مثبت پاس نشد. این عدد ادعای سود یا اثبات برتری میز نیست.'
};
