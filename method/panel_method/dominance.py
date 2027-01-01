"""USDT dominance feeds the rest. Missing or stale dominance blocks signals."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .sources import SourceError, coingecko_global, coingecko_market_caps
from .structure import trend

CACHE = Path(__file__).resolve().parents[1] / ".cache"
SERIES_PATH = Path(__file__).resolve().parents[1] / "out" / "dominance-series.json"

# Basket used only to reconstruct a historical dominance PROXY for the backtest.
# The live cycle uses CoinGecko global percentages.
BASKET = [
    "bitcoin", "ethereum", "tether", "usd-coin", "binancecoin", "ripple", "solana",
    "tron", "dogecoin", "cardano", "avalanche-2", "chainlink", "polkadot", "litecoin",
    "bitcoin-cash", "stellar", "uniswap", "near", "the-open-network", "shiba-inu",
]


def regime_from_changes(u1, u4, bars_1h):
    if bars_1h < 60 or u1 is None:
        return "INSUFFICIENT"
    up = u1 >= 0.05 or (u4 is not None and u4 >= 0.15)
    down = u1 <= -0.05 or (u4 is not None and u4 <= -0.15)
    if up and down:
        return "TRANSITION"
    if u4 is not None and ((u1 >= 0.05 and u4 <= -0.15) or (u1 <= -0.05 and u4 >= 0.15)):
        return "TRANSITION"
    if down:
        return "BULLISH"
    if up:
        return "BEARISH"
    return "RANGE"


def _change(points, key, hours):
    if len(points) < 2:
        return None
    t0 = points[-1]["t"] - hours * 3_600_000
    past = min(points, key=lambda p: abs(p["t"] - t0))
    if abs(past["t"] - t0) > hours * 3_600_000:
        return None
    return points[-1][key] - past[key]


def live_dominance(now_ms=None):
    """Regime comes from one series only.

    CoinGecko global percentages and the basket-reconstructed series are
    different measurements. Appending one onto the other invents a jump, so
    the regime uses the reconstructed hourly series and the global print is
    stored beside it as a separate live reading.
    """
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    packet = coingecko_global()
    proxy = historical_proxy(days=90)
    if not proxy:
        raise SourceError("dominance proxy series missing")
    last = proxy[-1]
    if now_ms - last["t"] > 60 * 60 * 1000:
        raise SourceError("dominance proxy series older than 60 minutes")
    SERIES_PATH.parent.mkdir(parents=True, exist_ok=True)
    SERIES_PATH.write_text(json.dumps(proxy[-4000:]))
    hourly = _hourly_points(proxy)
    u1 = _change(hourly, "u", 1)
    u4 = _change(hourly, "u", 4)
    b1 = _change(hourly, "b", 1)
    regime = regime_from_changes(u1, u4, len(hourly))
    return {
        "ok": regime in {"BULLISH", "BEARISH", "RANGE"},
        "regime": regime,
        "usdt_d": packet["usdt_d"],
        "btc_d": packet["btc_d"],
        "proxy_usdt_d": last["u"],
        "proxy_btc_d": last["b"],
        "usdt_1h_change": None if u1 is None else round(u1, 4),
        "usdt_4h_change": None if u4 is None else round(u4, 4),
        "btc_1h_change": None if b1 is None else round(b1, 4),
        "bars_1h": len(hourly),
        "age_min": round((now_ms - last["t"]) / 60000, 1),
        "source": "CoinGecko global for the live print; regime from CoinGecko market-cap basket",
        "label": "LIVE PROXY print; PROXY regime series",
        "note": "Not TradingView CRYPTOCAP. Global percent and basket percent are not mixed.",
        "feeds_rest": True,
    }


def _hourly_points(series):
    buckets = {}
    for row in series:
        key = row["t"] // 3_600_000 * 3_600_000
        buckets[key] = row
    return [{"t": t, "u": buckets[t]["u"], "b": buckets[t]["b"]} for t in sorted(buckets)]


def historical_proxy(days=90):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"dominance_proxy_{days}.json"
    if path.exists():
        cached = json.loads(path.read_text())
        if cached and (time.time() * 1000 - cached[-1]["t"]) <= 60 * 60 * 1000:
            return cached
    caps = {}
    for coin in BASKET:
        caps[coin] = coingecko_market_caps(coin, days=days)
        time.sleep(1.2)
    # align on tether timestamps; require bitcoin and tether
    if "tether" not in caps or "bitcoin" not in caps:
        raise SourceError("dominance proxy missing tether or bitcoin")
    # index each series
    indexed = {coin: caps[coin] for coin in caps}
    points = []
    for t, usdt_cap in indexed["tether"]:
        total = 0.0
        btc_cap = None
        ok = True
        for coin, series in indexed.items():
            val = _asof(series, t)
            if val is None:
                ok = False
                break
            total += val
            if coin == "bitcoin":
                btc_cap = val
        if not ok or total <= 0 or btc_cap is None:
            continue
        points.append({
            "t": t,
            "u": 100.0 * usdt_cap / total,
            "b": 100.0 * btc_cap / total,
            "label": "PROXY",
        })
    if len(points) < 60:
        raise SourceError("dominance proxy series too short")
    path.write_text(json.dumps(points))
    return points


def _asof(series, t, max_lag_ms=3 * 3_600_000):
    # series sorted by time; binary search last point <= t
    lo, hi = 0, len(series) - 1
    best = None
    while lo <= hi:
        mid = (lo + hi) // 2
        if series[mid][0] <= t:
            best = series[mid]
            lo = mid + 1
        else:
            hi = mid - 1
    if best is None or t - best[0] > max_lag_ms:
        return None
    return best[1]


def dominance_at(points, t_ms):
    prior = [p for p in points if p["t"] <= t_ms]
    if len(prior) < 60:
        return {"ok": False, "regime": "INSUFFICIENT", "reason": "fewer than 60 dominance points"}
    # hourly closes only
    hourly = _hourly_points(prior)
    if len(hourly) < 60:
        return {"ok": False, "regime": "INSUFFICIENT", "reason": "fewer than 60 hourly dominance bars", "bars_1h": len(hourly)}
    last = hourly[-1]
    if t_ms - last["t"] > 2 * 3_600_000:
        return {"ok": False, "regime": "INSUFFICIENT", "reason": "dominance stale"}
    u1 = _change(hourly, "u", 1)
    u4 = _change(hourly, "u", 4)
    regime = regime_from_changes(u1, u4, len(hourly))
    # trend of the dominance close series, used as context not as a replacement for the change rule
    cd = [{"t": p["t"], "o": p["u"], "h": p["u"], "l": p["u"], "c": p["u"], "v": 1} for p in hourly[-80:]]
    return {
        "ok": regime in {"BULLISH", "BEARISH", "RANGE"},
        "regime": regime,
        "usdt_d": last["u"],
        "btc_d": last["b"],
        "usdt_1h_change": u1,
        "usdt_4h_change": u4,
        "usdt_trend": trend(cd) if len(cd) >= 30 else "range",
        "label": "PROXY",
        "bars_1h": len(hourly),
    }


def agrees(direction, symbol, dom):
    """USDT.D rising is money leaving risk. Longs need USDT.D not rising; shorts need it not falling."""
    if not dom or not dom.get("ok"):
        return False
    regime = dom["regime"]
    if regime in {"INSUFFICIENT", "UNSAFE", "TRANSITION"}:
        return False
    if symbol == "BTCUSDT":
        if direction == "LONG" and regime == "BEARISH":
            return False
        if direction == "SHORT" and regime == "BULLISH":
            return False
        return True
    if direction == "LONG" and regime == "BEARISH":
        return False
    if direction == "SHORT" and regime == "BULLISH":
        return False
    return True
