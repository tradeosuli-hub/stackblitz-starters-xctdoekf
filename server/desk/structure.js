/**
 * Hamid structure: swings, validated levels, trend, 1H order blocks.
 * Level reaction uses the live rule: 6 later candles and 3× tolerance.
 * Paper analysis only.
 */

export function atr(cd, n = 14) {
  if (!cd || cd.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < cd.length; i++) {
    const h = cd[i].h;
    const l = cd[i].l;
    const pc = cd[i - 1].c;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const tail = trs.length >= n ? trs.slice(-n) : trs;
  return tail.reduce((s, x) => s + x, 0) / tail.length;
}

export function swings(cd, left = 2, right = 2) {
  const out = [];
  for (let i = left; i < cd.length - right; i++) {
    const h = cd[i].h;
    const l = cd[i].l;
    let high = true;
    let low = true;
    for (let j = i - left; j < i; j++) {
      if (cd[j].h > h) high = false;
      if (cd[j].l < l) low = false;
    }
    for (let j = i + 1; j <= i + right; j++) {
      if (cd[j].h >= h) high = false;
      if (cd[j].l <= l) low = false;
    }
    if (high) out.push({ i, t: cd[i].t, price: h, kind: 'high' });
    if (low) out.push({ i, t: cd[i].t, price: l, kind: 'low' });
  }
  return out;
}

function reacted(cd, i, price, tol, bars = 6, mult = 3) {
  const end = Math.min(cd.length, i + bars + 1);
  if (end <= i + 1 || i < 1) return false;
  const prev = cd[i - 1].c;
  if (Math.abs(prev - price) < tol) return false;
  const side = prev > price ? 1 : -1;
  const after = cd.slice(i + 1, end);
  if (!after.length) return false;
  if (side > 0 && Math.min(...after.map((c) => c.c)) < price - tol) return false;
  if (side < 0 && Math.max(...after.map((c) => c.c)) > price + tol) return false;
  const away = side > 0
    ? Math.max(...after.map((c) => c.c)) - price
    : price - Math.min(...after.map((c) => c.c));
  return away >= mult * tol;
}

function tally(cd, price, tol, bornI) {
  let touches = 0;
  let reactions = 0;
  let last = -99;
  for (let i = bornI + 3; i < cd.length; i++) {
    const c = cd[i];
    if (!(c.l - tol <= price && price <= c.h + tol)) continue;
    if (i - last < 3) continue;
    touches += 1;
    last = i;
    if (reacted(cd, i, price, tol)) reactions += 1;
  }
  return { touches, reactions };
}

function noiseFloor(cd, tol, samples = 28) {
  const lo = Math.min(...cd.map((c) => c.l));
  const hi = Math.max(...cd.map((c) => c.h));
  if (!(hi > lo)) return 0;
  const rates = [];
  const n = cd.length;
  for (let k = 0; k < samples; k++) {
    const price = lo + (hi - lo) * ((k + 0.5) / samples);
    let born = Math.floor(n * 0.1) + Math.floor((k * Math.floor(n / 2)) / Math.max(samples, 1));
    born = Math.min(born, n - 12);
    if (born < 0) continue;
    const { reactions } = tally(cd, price, tol, born);
    rates.push((reactions / Math.max(1, n - born)) * 100);
  }
  if (!rates.length) return 0;
  rates.sort((a, b) => a - b);
  return rates[Math.floor(rates.length * 0.8)];
}

export function levels(cd, minReactions = 2, keep = 8) {
  if (!cd || cd.length < 20) return [];
  const tol = Math.max(atr(cd) * 0.25, cd[cd.length - 1].c * 0.0005);
  const floor = noiseFloor(cd, tol);
  const n = cd.length;
  const out = [];
  for (const s of swings(cd)) {
    const { touches, reactions } = tally(cd, s.price, tol, s.i);
    const rate = (reactions / Math.max(1, n - s.i)) * 100;
    if (reactions < minReactions || rate <= floor) continue;
    out.push({ price: s.price, kind: s.kind, bornI: s.i, touches, reactions });
  }
  out.sort((a, b) => b.reactions - a.reactions || b.touches - a.touches);
  const merged = [];
  for (const lv of out) {
    if (!merged.some((m) => Math.abs(lv.price / m.price - 1) < 0.0015)) merged.push(lv);
  }
  return merged.slice(0, keep);
}

export function trend(cd, lookback = 60) {
  if (!cd || cd.length < 8) return 'range';
  const sw = swings(cd).filter((s) => s.i >= cd.length - lookback);
  const hi = sw.filter((s) => s.kind === 'high').map((s) => s.price).slice(-3);
  const lo = sw.filter((s) => s.kind === 'low').map((s) => s.price).slice(-3);
  const span = cd.length > lookback ? cd.slice(-lookback) : cd;
  const drift = span[span.length - 1].c / span[0].c - 1;
  const a = atr(span);
  const strong = a
    ? Math.abs(span[span.length - 1].c - span[0].c) > 3 * a
    : Math.abs(drift) > 0.03;
  if (hi.length >= 2 && lo.length >= 2) {
    const up = hi[hi.length - 1] > hi[0] && lo[lo.length - 1] > lo[0];
    const down = hi[hi.length - 1] < hi[0] && lo[lo.length - 1] < lo[0];
    return up ? 'up' : down ? 'down' : 'range';
  }
  if (hi.length >= 2 && strong) {
    if (hi[hi.length - 1] > hi[0] && drift > 0) return 'up';
    if (hi[hi.length - 1] < hi[0] && drift < 0) return 'down';
    return 'range';
  }
  if (lo.length >= 2 && strong) {
    if (lo[lo.length - 1] > lo[0] && drift > 0) return 'up';
    if (lo[lo.length - 1] < lo[0] && drift < 0) return 'down';
    return 'range';
  }
  return 'range';
}

function bodyBeatsShadows(c) {
  const body = Math.abs(c.c - c.o);
  const upper = c.h - Math.max(c.o, c.c);
  const lower = Math.min(c.o, c.c) - c.l;
  return body > upper + lower;
}

function measure(cd, ob, a) {
  let last = -99;
  ob.returns = 0;
  ob.consumed = false;
  for (let i = ob.i + 2; i < cd.length; i++) {
    const c = cd[i];
    if (c.l <= ob.high && c.h >= ob.low && i - last >= 3) {
      ob.returns += 1;
      last = i;
    }
    if (ob.dir === 'bearish' && c.c > ob.high + 0.2 * a) ob.consumed = true;
    if (ob.dir === 'bullish' && c.c < ob.low - 0.2 * a) ob.consumed = true;
  }
  ob.valid = ob.returns >= 1 && !ob.consumed;
  ob.mid = (ob.low + ob.high) / 2;
}

export function findBlocks(cd, direction, lookback = 120, maxWalk = 12) {
  if (!cd || cd.length < 30) return [];
  const a = atr(cd) || cd[cd.length - 1].c * 0.004;
  const wantGreen = direction === 'bullish';
  const swingKind = wantGreen ? 'low' : 'high';
  const out = [];
  for (const s of swings(cd)) {
    if (s.kind !== swingKind || s.i < cd.length - lookback) continue;
    for (let j = s.i; j >= Math.max(0, s.i - maxWalk); j--) {
      const c = cd[j];
      if ((c.c > c.o) !== wantGreen) continue;
      if (!bodyBeatsShadows(c)) continue;
      const end = Math.min(cd.length, s.i + 10);
      const window = cd.slice(j, end);
      const away = wantGreen
        ? Math.max(...window.map((x) => x.h)) - c.h
        : c.l - Math.min(...window.map((x) => x.l));
      const ob = {
        i: j,
        t: c.t,
        low: c.l,
        high: c.h,
        dir: direction,
        impulse: a ? away / a : 0
      };
      measure(cd, ob, a);
      out.push(ob);
      break;
    }
  }
  const seen = new Set();
  const uniq = [];
  for (const ob of out.sort((a, b) => b.i - a.i)) {
    if (seen.has(ob.i)) continue;
    seen.add(ob.i);
    uniq.push(ob);
  }
  return uniq;
}

export function toCandles(klines) {
  return (klines || []).map((k) => ({
    t: Number(k.timestamp),
    o: Number(k.open),
    h: Number(k.high),
    l: Number(k.low),
    c: Number(k.close),
    v: Number(k.volume || 0)
  })).filter((k) => [k.t, k.o, k.h, k.l, k.c].every(Number.isFinite));
}

export function closedCandles(candles, tfMs, now = Date.now()) {
  return candles.filter((c) => c.t + tfMs <= now);
}
