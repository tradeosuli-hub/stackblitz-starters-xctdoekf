/** تبدیل و ابزارهای کندل */

export function toBars(klines) {
  const t = [];
  const o = [];
  const h = [];
  const l = [];
  const c = [];
  const v = [];
  for (const k of klines) {
    const ts = k.timestamp ?? k.t ?? k.time ?? k[0];
    t.push(Math.floor(Number(ts) > 1e12 ? Number(ts) / 1000 : Number(ts)));
    o.push(Number(k.open ?? k.o ?? k[1]));
    h.push(Number(k.high ?? k.h ?? k[2]));
    l.push(Number(k.low ?? k.l ?? k[3]));
    c.push(Number(k.close ?? k.c ?? k[4]));
    v.push(Number(k.volume ?? k.v ?? k[5] ?? 0));
  }
  return { t, o, h, l, c, v };
}

export function closedOnly(bars, tfSec, nowSec) {
  const mask = bars.t.map((ot) => ot + tfSec <= nowSec);
  const pick = (arr) => arr.filter((_, i) => mask[i]);
  return {
    t: pick(bars.t),
    o: pick(bars.o),
    h: pick(bars.h),
    l: pick(bars.l),
    c: pick(bars.c),
    v: pick(bars.v)
  };
}

export function atr(bars, period = 14) {
  const n = bars.c.length;
  if (n < period + 1) return Array(n).fill(0);
  const tr = [0];
  for (let i = 1; i < n; i++) {
    tr.push(Math.max(
      bars.h[i] - bars.l[i],
      Math.abs(bars.h[i] - bars.c[i - 1]),
      Math.abs(bars.l[i] - bars.c[i - 1])
    ));
  }
  const out = Array(n).fill(0);
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  out[period] = sum / period;
  for (let i = period + 1; i < n; i++) {
    out[i] = (out[i - 1] * (period - 1) + tr[i]) / period;
  }
  return out;
}

export function rsi(closes, period = 14) {
  const n = closes.length;
  const out = Array(n).fill(null);
  if (n < period + 1) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let ag = gains / period;
  let al = losses / period;
  out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    ag = (ag * (period - 1) + g) / period;
    al = (al * (period - 1) + l) / period;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

export function ema(values, period) {
  const n = values.length;
  const out = Array(n).fill(null);
  if (n < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  out[period - 1] = sum / period;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

export function pivotHighsLows(bars, left = 3, right = 3) {
  const highs = [];
  const lows = [];
  const n = bars.c.length;
  for (let i = left; i < n - right; i++) {
    let isH = true;
    let isL = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (bars.h[j] >= bars.h[i]) isH = false;
      if (bars.l[j] <= bars.l[i]) isL = false;
    }
    if (isH) highs.push({ i, price: bars.h[i] });
    if (isL) lows.push({ i, price: bars.l[i] });
  }
  return { highs, lows };
}
