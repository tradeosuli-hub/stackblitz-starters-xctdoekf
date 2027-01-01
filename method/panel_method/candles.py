"""Closed public candles. Gaps are not filled."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .sources import SourceError, bitunix_kline_page, mexc_kline_page

STEP = {"5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000}
CACHE = Path(__file__).resolve().parents[1] / ".cache" / "klines"


def valid(bar: dict) -> bool:
    o, h, l, c, v = bar["o"], bar["h"], bar["l"], bar["c"], bar["v"]
    return v >= 0 and 0 < l <= min(o, c) <= max(o, c) <= h


def repair_tick(bar: dict) -> dict | None:
    """Bitunix sometimes prints open or close a tick outside high/low.
    On the symbols scanned for this backtest the largest such breach was
    0.129 percent (ADA 15m). A breach larger than 0.15 percent is rejected.
    A smaller breach expands the wick to the printed open or close."""
    if valid(bar):
        return bar
    o, h, l, c, v = bar["o"], bar["h"], bar["l"], bar["c"], bar["v"]
    if v < 0 or min(o, h, l, c) <= 0:
        return None
    px = max(abs(o), abs(c), abs(h), abs(l))
    hi = max(h, o, c)
    lo = min(l, o, c)
    if (hi - h) > px * 0.0015 or (l - lo) > px * 0.0015:
        return None
    fixed = dict(bar)
    fixed["h"] = hi
    fixed["l"] = lo
    return fixed if valid(fixed) else None


def closed_history(symbol: str, interval: str, bars: int, now_ms: int | None = None, use_cache: bool = True):
    if interval not in STEP:
        raise SourceError(f"unsupported interval {interval}")
    step = STEP[interval]
    now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
    end = now_ms // step * step
    CACHE.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE / f"{symbol}_{interval}_{bars}_{end}.json"
    if use_cache and cache_path.exists():
        payload = json.loads(cache_path.read_text())
        return payload["bars"], payload["source"]

    source = "Bitunix futures LAST_PRICE"
    rows = _paginate(symbol, interval, end, bars, bitunix_kline_page)
    if rows is None:
        source = "MEXC spot klines"
        rows = _paginate(symbol, interval, end, bars, mexc_kline_page)
    if rows is None or len(rows) < bars:
        raise SourceError(f"short history {symbol} {interval}: {0 if rows is None else len(rows)} < {bars}")
    rows = rows[-bars:]
    repaired = []
    repairs = 0
    for bar in rows:
        fixed = repair_tick(bar)
        if fixed is None:
            raise SourceError(f"invalid OHLC {symbol} {interval} at {bar['t']}")
        if fixed is not bar:
            repairs += 1
        repaired.append(fixed)
    rows = repaired
    if repairs:
        source = source + f"; repaired {repairs} tick-outside OHLC bars"
    # contiguous closed bars only
    for prev, cur in zip(rows, rows[1:]):
        if cur["t"] - prev["t"] != step:
            raise SourceError(f"gap in {symbol} {interval} at {cur['t']}")
    if rows[-1]["t"] + step > now_ms:
        raise SourceError(f"unclosed bar leaked into {symbol} {interval}")
    if use_cache:
        cache_path.write_text(json.dumps({"source": source, "bars": rows}))
    return rows, source


def _paginate(symbol, interval, end, bars, reader):
    step = STEP[interval]
    need_from = end - bars * step
    found = {}
    cursor = end
    calls = 0
    try:
        while cursor > need_from and calls < 80:
            calls += 1
            limit = min(200, max(1, (cursor - need_from) // step))
            page = reader(symbol, interval, cursor - 1, limit)
            if not page:
                return None
            for bar in page:
                t = bar["t"]
                if need_from <= t < cursor and t % step == 0:
                    found[t] = bar
            oldest = min(bar["t"] for bar in page)
            if oldest >= cursor:
                return None
            cursor = oldest
            time.sleep(0.08)
    except SourceError:
        return None
    missing = [t for t in range(need_from, end, step) if t not in found]
    if missing:
        return None
    return [found[t] for t in range(need_from, end, step)]


def aggregate(bars_1h, hours: int):
    step = hours * 3_600_000
    buckets = {}
    for bar in bars_1h:
        key = bar["t"] // step * step
        buckets.setdefault(key, []).append(bar)
    out = []
    for key in sorted(buckets):
        group = buckets[key]
        if len(group) != hours:
            continue
        if group[0]["t"] != key:
            continue
        out.append({
            "t": key,
            "o": group[0]["o"],
            "h": max(b["h"] for b in group),
            "l": min(b["l"] for b in group),
            "c": group[-1]["c"],
            "v": sum(b["v"] for b in group),
        })
    return out
