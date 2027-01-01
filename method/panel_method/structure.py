"""Hamid structure rules: swings, validated levels, trend, order blocks."""
from __future__ import annotations

from dataclasses import dataclass, field
from statistics import fmean


@dataclass
class Swing:
    i: int
    t: int
    price: float
    kind: str


@dataclass
class Level:
    price: float
    kind: str
    born_i: int
    touches: int
    reactions: int
    flipped: bool = False


@dataclass
class OrderBlock:
    i: int
    t: int
    low: float
    high: float
    dir: str
    impulse: float
    returns: int = 0
    consumed: bool = False
    return_bars: list = field(default_factory=list)

    @property
    def mid(self):
        return (self.low + self.high) / 2

    @property
    def valid(self):
        return self.returns >= 1 and not self.consumed


def atr(cd, n=14):
    if len(cd) < 2:
        return 0.0
    trs = []
    for i in range(1, len(cd)):
        h, l, pc = cd[i]["h"], cd[i]["l"], cd[i - 1]["c"]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    tail = trs[-n:] if len(trs) >= n else trs
    return fmean(tail) if tail else 0.0


def swings(cd, left=2, right=2):
    out = []
    for i in range(left, len(cd) - right):
        h, l = cd[i]["h"], cd[i]["l"]
        if all(cd[j]["h"] <= h for j in range(i - left, i)) and all(cd[j]["h"] < h for j in range(i + 1, i + right + 1)):
            out.append(Swing(i, cd[i]["t"], h, "high"))
        if all(cd[j]["l"] >= l for j in range(i - left, i)) and all(cd[j]["l"] > l for j in range(i + 1, i + right + 1)):
            out.append(Swing(i, cd[i]["t"], l, "low"))
    return out


def _reacted(cd, i, price, tol, bars=4, mult=1.5):
    end = min(len(cd), i + bars + 1)
    if end <= i + 1 or i < 1:
        return False
    prev = cd[i - 1]["c"]
    if abs(prev - price) < tol:
        return False
    side = 1 if prev > price else -1
    after = cd[i + 1:end]
    if not after:
        return False
    if side > 0 and min(c["c"] for c in after) < price - tol:
        return False
    if side < 0 and max(c["c"] for c in after) > price + tol:
        return False
    away = (max(c["c"] for c in after) - price) if side > 0 else (price - min(c["c"] for c in after))
    return away >= mult * tol


def _tally(cd, price, tol, born_i):
    touches = reactions = 0
    last = -99
    flipped = False
    for i in range(born_i + 3, len(cd)):
        c = cd[i]
        if not (c["l"] - tol <= price <= c["h"] + tol):
            continue
        if i - last < 3:
            continue
        touches += 1
        last = i
        if _reacted(cd, i, price, tol):
            reactions += 1
            if cd[i - 1]["c"] > price:
                flipped = True
    return touches, reactions, flipped


def _noise_floor(cd, tol, samples=28):
    lo = min(c["l"] for c in cd)
    hi = max(c["h"] for c in cd)
    if hi <= lo:
        return 0.0
    rates = []
    n = len(cd)
    for k in range(samples):
        price = lo + (hi - lo) * ((k + 0.5) / samples)
        born = int(n * 0.1) + (k * (n // 2)) // max(samples, 1)
        born = min(born, n - 12)
        if born < 0:
            continue
        _, r, _ = _tally(cd, price, tol, born)
        rates.append(r / max(1, n - born) * 100)
    if not rates:
        return 0.0
    rates.sort()
    return rates[int(len(rates) * 0.80)]


def levels(cd, tol=None, min_reactions=2, keep=8):
    if len(cd) < 20:
        return []
    tol = tol if tol is not None else max(atr(cd) * 0.25, cd[-1]["c"] * 0.0005)
    floor = _noise_floor(cd, tol)
    n = len(cd)
    out = []
    for s in swings(cd):
        t, r, flip = _tally(cd, s.price, tol, s.i)
        rate = r / max(1, n - s.i) * 100
        if r < min_reactions or rate <= floor:
            continue
        lv = Level(price=s.price, kind=s.kind, born_i=s.i, touches=t, reactions=r)
        lv.flipped = flip if s.kind == "high" else (not flip)
        out.append(lv)
    out.sort(key=lambda l: (-l.reactions, -l.touches))
    merged = []
    for lv in out:
        if not any(abs(lv.price / m.price - 1) < 0.0015 for m in merged):
            merged.append(lv)
    return merged[:keep]


def trend(cd, lookback=60):
    sw = [s for s in swings(cd) if s.i >= len(cd) - lookback]
    hi = [s.price for s in sw if s.kind == "high"][-3:]
    lo = [s.price for s in sw if s.kind == "low"][-3:]
    span = cd[-lookback:] if len(cd) > lookback else cd
    if len(span) < 5:
        return "range"
    drift = span[-1]["c"] / span[0]["c"] - 1
    a = atr(span)
    strong = abs(span[-1]["c"] - span[0]["c"]) > 3 * a if a else abs(drift) > 0.03
    if len(hi) >= 2 and len(lo) >= 2:
        up = hi[-1] > hi[0] and lo[-1] > lo[0]
        down = hi[-1] < hi[0] and lo[-1] < lo[0]
        return "up" if up else "down" if down else "range"
    if len(hi) >= 2 and strong:
        return "up" if hi[-1] > hi[0] and drift > 0 else "down" if hi[-1] < hi[0] and drift < 0 else "range"
    if len(lo) >= 2 and strong:
        return "up" if lo[-1] > lo[0] and drift > 0 else "down" if lo[-1] < lo[0] and drift < 0 else "range"
    return "range"


def body_beats_shadows(c):
    body = abs(c["c"] - c["o"])
    upper = c["h"] - max(c["o"], c["c"])
    lower = min(c["o"], c["c"]) - c["l"]
    return body > (upper + lower)


def find_blocks(cd, direction, lookback=120, max_walk=12):
    if len(cd) < 30:
        return []
    a = atr(cd) or (cd[-1]["c"] * 0.004)
    want_green = direction == "bullish"
    swing_kind = "low" if want_green else "high"
    out = []
    for s in swings(cd):
        if s.kind != swing_kind or s.i < len(cd) - lookback:
            continue
        for j in range(s.i, max(0, s.i - max_walk) - 1, -1):
            c = cd[j]
            if (c["c"] > c["o"]) != want_green:
                continue
            if not body_beats_shadows(c):
                continue
            end = min(len(cd), s.i + 10)
            away = (max(x["h"] for x in cd[j:end]) - c["h"]) if want_green else (c["l"] - min(x["l"] for x in cd[j:end]))
            ob = OrderBlock(i=j, t=c["t"], low=c["l"], high=c["h"], dir=direction, impulse=away / a if a else 0)
            _measure(cd, ob, a)
            out.append(ob)
            break
    seen, uniq = set(), []
    for ob in sorted(out, key=lambda o: -o.i):
        if ob.i in seen:
            continue
        seen.add(ob.i)
        uniq.append(ob)
    return uniq


def _measure(cd, ob, a):
    last = -99
    for i in range(ob.i + 2, len(cd)):
        c = cd[i]
        if c["l"] <= ob.high and c["h"] >= ob.low:
            if i - last >= 3:
                ob.returns += 1
                ob.return_bars.append(i)
                last = i
        if ob.dir == "bearish" and c["c"] > ob.high + 0.2 * a:
            ob.consumed = True
        if ob.dir == "bullish" and c["c"] < ob.low - 0.2 * a:
            ob.consumed = True


def fvg(cd, lookback=120):
    out = []
    start = max(1, len(cd) - lookback)
    for i in range(start, len(cd) - 1):
        up_gap = cd[i + 1]["l"] > cd[i - 1]["h"]
        dn_gap = cd[i + 1]["h"] < cd[i - 1]["l"]
        if not (up_gap or dn_gap):
            continue
        lo = cd[i - 1]["h"] if up_gap else cd[i + 1]["h"]
        hi = cd[i + 1]["l"] if up_gap else cd[i - 1]["l"]
        filled = any(c["l"] <= lo and c["h"] >= hi for c in cd[i + 2:])
        if filled:
            continue
        out.append({"low": lo, "high": hi, "dir": "bullish" if up_gap else "bearish"})
    return out
