"""4H direction, 1H order block on a validated level, 15m second pullback."""
from __future__ import annotations

from .structure import OrderBlock, atr, find_blocks, fvg, levels, trend

MIN_IMPULSE = 4.0


def _level_in_block(block: OrderBlock, lvls, tol):
    best = None
    for lv in lvls:
        if block.low - tol <= lv.price <= block.high + tol:
            if best is None or lv.reactions > best.reactions:
                best = lv
    return best


def m15_touches(block, c15m, a15):
    tol = a15 * 0.2
    touches, outside = 0, 2
    for c in c15m[-48:]:
        in_zone = c["l"] <= block.high + tol and c["h"] >= block.low - tol
        if in_zone:
            if outside >= 2:
                touches += 1
            outside = 0
        else:
            outside += 1
    return touches


def read_setup(symbol, c4h, c1h, c15m):
    notes = []
    if len(c4h) < 200 or len(c1h) < 200 or len(c15m) < 60:
        return {"symbol": symbol, "setup": None, "blocked": "short closed history", "notes": notes,
                "trend_4h": "unknown", "trend_1h": "unknown", "trend_15m": "unknown"}
    t4 = trend(c4h)
    t1 = trend(c1h)
    t15 = trend(c15m)
    lv4 = levels(c4h)
    lv1 = levels(c1h)
    want = "bearish" if t4 == "down" else "bullish" if t4 == "up" else None
    blocks = []
    if want:
        blocks = [b for b in find_blocks(c1h, want) if b.valid]
    blocks.sort(key=lambda b: (-b.returns, -b.impulse))
    gaps = fvg(c1h)
    setup = _setup(c15m, blocks, lv4 + lv1, t4, notes)
    return {
        "symbol": symbol,
        "trend_4h": t4,
        "trend_1h": t1,
        "trend_15m": t15,
        "levels_4h": len(lv4),
        "levels_1h": len(lv1),
        "blocks": len(blocks),
        "fvgs": len(gaps),
        "setup": setup,
        "blocked": None if setup else ("4H range" if t4 == "range" else "no valid setup"),
        "notes": notes,
    }


def _setup(c15m, blocks, lvls, t4, notes):
    if not c15m or not blocks or t4 == "range":
        if t4 == "range":
            notes.append("4H direction is range; no setup")
        return None
    price = c15m[-1]["c"]
    a15 = atr(c15m) or price * 0.003

    def build(b):
        if b.returns < 1 or b.impulse < MIN_IMPULSE:
            return None
        direction = "SHORT" if b.dir == "bearish" else "LONG"
        if (t4 == "down" and direction != "SHORT") or (t4 == "up" and direction != "LONG"):
            return None
        lvl = _level_in_block(b, lvls, a15 * 0.3)
        if lvl is None:
            return None
        entry = b.mid
        hunt = a15 * 0.8
        sl = (b.high + hunt) if direction == "SHORT" else (b.low - hunt)
        risk = abs(entry - sl)
        if risk <= 0:
            return None
        tp1 = entry - risk * 1.5 if direction == "SHORT" else entry + risk * 1.5
        tp2 = entry - risk * 2.5 if direction == "SHORT" else entry + risk * 2.5
        tp3 = entry - risk * 3.0 if direction == "SHORT" else entry + risk * 3.0
        touches = m15_touches(b, c15m, a15)
        return {
            "dir": direction,
            "entry": entry,
            "sl": sl,
            "tp1": tp1,
            "tp2": tp2,
            "tp3": tp3,
            "rr_tp1": 1.5,
            "rr_tp2": 2.5,
            "risk": risk,
            "stop_pct": abs(sl - entry) / entry * 100,
            "m15_touches": touches,
            "waiting": touches < 2,
            "impulse": b.impulse,
            "block": {"low": b.low, "high": b.high, "dir": b.dir, "returns": b.returns, "impulse": b.impulse},
            "level": lvl.price,
            "level_reactions": lvl.reactions,
        }

    cands = [c for c in (build(b) for b in blocks) if c]
    if not cands:
        return None
    ready = [c for c in cands if not c["waiting"]]
    pool = ready or cands
    return max(pool, key=lambda c: (c["m15_touches"], c["impulse"]))
