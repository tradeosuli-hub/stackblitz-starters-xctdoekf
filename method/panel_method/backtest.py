"""Walk-forward paper backtest. Decisions use only closed bars available at the time."""
from __future__ import annotations

import json
from pathlib import Path

from .candles import STEP, aggregate, closed_history
from .dominance import agrees, dominance_at, historical_proxy
from .setups import MIN_IMPULSE, m15_touches
from .structure import atr, find_blocks, levels, trend

FEE_RT = 0.0018
HOLD_BARS = 192
FILL_BARS = 16


def _slice_closed(bars, step, t_close):
    # bar with open t is closed at t+step
    return [b for b in bars if b["t"] + step <= t_close]


def _fee_r(entry, risk):
    if risk <= 0:
        return 0.0
    return FEE_RT * entry / risk


def _simulate(direction, entry, sl, bars_after, tp_mult):
    risk = abs(entry - sl)
    if risk <= 0 or not bars_after:
        return None
    filled_i = None
    for i, bar in enumerate(bars_after[:FILL_BARS]):
        if bar["l"] <= entry <= bar["h"]:
            filled_i = i
            break
    if filled_i is None:
        return {"outcome": "no_fill", "gross_r": 0.0, "net_r": 0.0, "mfe_r": 0.0, "reached_3": False}
    mfe = 0.0
    reached_3 = False
    path = bars_after[filled_i:]
    for j, bar in enumerate(path):
        if direction == "LONG":
            fav = (bar["h"] - entry) / risk
            hit_stop = bar["l"] <= sl
            hit_tp = bar["h"] >= entry + tp_mult * risk
        else:
            fav = (entry - bar["l"]) / risk
            hit_stop = bar["h"] >= sl
            hit_tp = bar["l"] <= entry - tp_mult * risk
        mfe = max(mfe, fav)
        if fav >= 3.0:
            reached_3 = True
        # conservative: stop first if both trade in the same bar
        if hit_stop:
            gross = -1.0
            return {"outcome": "stop", "gross_r": gross, "net_r": gross - _fee_r(entry, risk), "mfe_r": mfe, "reached_3": reached_3, "bars": j + 1}
        if hit_tp:
            gross = float(tp_mult)
            return {"outcome": "target", "gross_r": gross, "net_r": gross - _fee_r(entry, risk), "mfe_r": mfe, "reached_3": reached_3 or tp_mult >= 3, "bars": j + 1}
        if j + 1 >= HOLD_BARS:
            px = bar["c"]
            gross = (px - entry) / risk if direction == "LONG" else (entry - px) / risk
            return {"outcome": "timeout", "gross_r": gross, "net_r": gross - _fee_r(entry, risk), "mfe_r": mfe, "reached_3": reached_3, "bars": j + 1}
    # series ended before a final result
    return {"outcome": "open_at_end", "gross_r": None, "net_r": None, "mfe_r": mfe, "reached_3": reached_3}


def _htf_state(c4, c1):
    t4 = trend(c4)
    t1 = trend(c1)
    lv = levels(c4) + levels(c1)
    want = "bearish" if t4 == "down" else "bullish" if t4 == "up" else None
    blocks = []
    if want and len(c1) >= 30:
        blocks = [b for b in find_blocks(c1, want) if b.valid and b.impulse >= MIN_IMPULSE and b.returns >= 1]
    return {"t4": t4, "t1": t1, "levels": lv, "blocks": blocks}


def _candidate(state, c15):
    if state["t4"] == "range" or not state["blocks"] or len(c15) < 60:
        return None
    a15 = atr(c15) or c15[-1]["c"] * 0.003
    cands = []
    for b in state["blocks"]:
        direction = "SHORT" if b.dir == "bearish" else "LONG"
        if (state["t4"] == "down" and direction != "SHORT") or (state["t4"] == "up" and direction != "LONG"):
            continue
        best = None
        for lv in state["levels"]:
            if b.low - a15 * 0.3 <= lv.price <= b.high + a15 * 0.3:
                if best is None or lv.reactions > best.reactions:
                    best = lv
        if best is None:
            continue
        entry = b.mid
        hunt = a15 * 0.8
        sl = b.high + hunt if direction == "SHORT" else b.low - hunt
        risk = abs(entry - sl)
        if risk <= 0:
            continue
        touches = m15_touches(b, c15, a15)
        cands.append({
            "dir": direction,
            "entry": entry,
            "sl": sl,
            "tp1": entry - 1.5 * risk if direction == "SHORT" else entry + 1.5 * risk,
            "tp2": entry - 2.5 * risk if direction == "SHORT" else entry + 2.5 * risk,
            "risk": risk,
            "stop_pct": abs(sl - entry) / entry * 100,
            "touches": touches,
            "waiting": touches < 2,
            "impulse": b.impulse,
            "t4": state["t4"],
            "t1": state["t1"],
            "block_low": b.low,
            "block_high": b.high,
        })
    if not cands:
        return None
    ready = [c for c in cands if not c["waiting"]]
    pool = ready or cands
    return max(pool, key=lambda c: (c["touches"], c["impulse"]))


def load_market(symbols, days=75):
    # 4h warmup 200 bars = 800 hours. Fetch 1h and 15m covering warmup plus test.
    hours = days * 24
    bars_1h = hours + 5
    bars_15 = days * 96 + 20
    market = {}
    sources = {}
    for sym in symbols:
        try:
            h1, s1 = closed_history(sym, "1h", bars_1h)
            m15, s15 = closed_history(sym, "15m", bars_15)
        except Exception as exc:
            if sym == "BTCUSDT":
                raise
            sources[sym] = {"error": str(exc), "skipped": True}
            print(f"skip {sym}: {exc}", flush=True)
            continue
        h4 = aggregate(h1, 4)
        market[sym] = {"1h": h1, "4h": h4, "15m": m15}
        sources[sym] = {"1h": s1, "15m": s15, "4h": "aggregated from 1h"}
        print(f"loaded {sym} 1h={len(h1)} 15m={len(m15)} 4h={len(h4)}", flush=True)
    if "BTCUSDT" not in market:
        raise RuntimeError("BTC history missing")
    return market, sources


def run_variant(market, dominance, symbols, rules):
    trades = []
    shown_log = []  # (t, symbol, dir)
    open_until = {}  # symbol -> time when the shown signal finished
    # decision clock: BTC 15m closes
    clock = market[symbols[0]]["15m"]
    # start after warmup
    start_t = clock[0]["t"] + 200 * STEP["4h"]
    htf_cache = {sym: {"key": None, "state": None} for sym in symbols}

    for bar in clock:
        t_close = bar["t"] + STEP["15m"]
        if t_close < start_t:
            continue
        dom = dominance_at(dominance, t_close)
        btc_tr = None
        for sym in symbols:
            # free finished signals
            if sym in open_until and open_until[sym] <= t_close:
                del open_until[sym]
            if sym in open_until:
                continue
            c15 = _slice_closed(market[sym]["15m"], STEP["15m"], t_close)
            c1 = _slice_closed(market[sym]["1h"], STEP["1h"], t_close)
            c4 = _slice_closed(market[sym]["4h"], STEP["4h"], t_close)
            if len(c15) < 60 or len(c1) < 200 or len(c4) < 200:
                continue
            c1 = c1[-220:]
            c4 = c4[-220:]
            c15w = c15[-80:]
            key = (c1[-1]["t"], c4[-1]["t"])
            if htf_cache[sym]["key"] != key:
                htf_cache[sym]["state"] = _htf_state(c4, c1)
                htf_cache[sym]["key"] = key
            if sym == "BTCUSDT":
                btc_tr = htf_cache[sym]["state"]["t4"]
            cand = _candidate(htf_cache[sym]["state"], c15w)
            if not cand or cand["waiting"]:
                continue
            if not dom.get("ok"):
                continue
            if rules.get("dominance_agree") and not agrees(cand["dir"], sym, dom):
                continue
            if rules.get("btc_agree") and sym != "BTCUSDT":
                if btc_tr is None:
                    # compute BTC trend if BTC was skipped because it has an open signal
                    btc_state = htf_cache["BTCUSDT"]["state"]
                    btc_tr = None if not btc_state else btc_state["t4"]
                if cand["dir"] == "LONG" and btc_tr != "up":
                    continue
                if cand["dir"] == "SHORT" and btc_tr != "down":
                    continue
            if rules.get("h1_agree"):
                if cand["dir"] == "LONG" and cand["t1"] != "up":
                    continue
                if cand["dir"] == "SHORT" and cand["t1"] != "down":
                    continue
            if rules.get("max_stop_pct") is not None and cand["stop_pct"] > rules["max_stop_pct"]:
                continue
            if rules.get("max_fee_r") is not None and _fee_r(cand["entry"], cand["risk"]) > rules["max_fee_r"]:
                continue
            if rules.get("price_in_block"):
                last = c15w[-1]
                if not (last["l"] <= cand["block_high"] and last["h"] >= cand["block_low"]):
                    continue
            # dedupe: max 2 shown per symbol in 12h, same dir 12h, any shown still open already skipped
            recent = [s for s in shown_log if t_close - s[0] <= 12 * 3_600_000 and s[1] == sym]
            if len(recent) >= 2:
                continue
            if any(s[2] == cand["dir"] for s in recent):
                continue
            after = [b for b in market[sym]["15m"] if b["t"] >= t_close]
            sim = _simulate(cand["dir"], cand["entry"], cand["sl"], after, rules.get("tp_mult", 1.5))
            if sim is None:
                continue
            # hold the shown signal until its final result, including no_fill expiry
            if sim["outcome"] == "no_fill":
                finish = t_close + FILL_BARS * STEP["15m"]
            elif sim["outcome"] == "open_at_end":
                finish = t_close + 10**15
            else:
                finish = t_close + (sim.get("bars") or 1) * STEP["15m"]
            open_until[sym] = finish
            shown_log.append((t_close, sym, cand["dir"]))
            trades.append({
                "symbol": sym,
                "dir": cand["dir"],
                "shown_at": t_close,
                "entry": cand["entry"],
                "sl": cand["sl"],
                "stop_pct": cand["stop_pct"],
                "regime": dom.get("regime"),
                **sim,
            })
    return trades


def summarize_trades(trades):
    settled = [t for t in trades if t.get("net_r") is not None and t["outcome"] not in {"no_fill", "open_at_end"}]
    if not settled:
        return {"shown": len(trades), "settled": 0, "positive": False, "reason": "no settled trades"}
    nets = [t["net_r"] for t in settled]
    gross = [t["gross_r"] for t in settled]
    wins = sum(1 for x in nets if x > 0)
    ge3 = sum(1 for t in settled if t["gross_r"] is not None and t["gross_r"] >= 3)
    mfe3 = sum(1 for t in settled if t.get("reached_3") or (t.get("mfe_r") or 0) >= 3)
    mean = sum(nets) / len(nets)
    return {
        "shown": len(trades),
        "no_fill": sum(1 for t in trades if t["outcome"] == "no_fill"),
        "open_at_end": sum(1 for t in trades if t["outcome"] == "open_at_end"),
        "settled": len(settled),
        "win_rate": wins / len(settled),
        "mean_net_r": mean,
        "mean_gross_r": sum(gross) / len(gross),
        "sum_net_r": sum(nets),
        "max_gross_r": max(gross),
        "count_gross_r_ge_3": ge3,
        "count_mfe_ge_3": mfe3,
        "share_mfe_ge_3": mfe3 / len(settled),
        "outcomes": {k: sum(1 for t in settled if t["outcome"] == k) for k in sorted({t["outcome"] for t in settled})},
        "positive": bool(len(settled) >= 30 and mean > 0 and sum(nets) > 0),
    }


VARIANTS = [
    {
        "name": "baseline_copied_rules",
        "rules": {"dominance_agree": False, "btc_agree": False, "h1_agree": False, "max_stop_pct": None, "tp_mult": 1.5},
        "why": "Copied stack: 4H direction, 1H block on a level, second 15m pullback, stop beyond the block by 0.8 ATR, full exit at TP1 1.5R. Dominance must be present and fresh, RANGE allowed.",
    },
    {
        "name": "dominance_and_btc_agree",
        "rules": {"dominance_agree": True, "btc_agree": True, "h1_agree": False, "max_stop_pct": None, "tp_mult": 1.5},
        "why": "USDT.D team feeds direction: no alt long while regime is BEARISH, no alt short while BULLISH. Alt direction must match BTC 4H.",
    },
    {
        "name": "h1_agree_and_stop_cap",
        "rules": {"dominance_agree": True, "btc_agree": True, "h1_agree": True, "max_stop_pct": 2.5, "tp_mult": 1.5},
        "why": "Also require 1H trend to match the trade and skip stops wider than 2.5 percent.",
    },
    {
        "name": "limit_still_reachable",
        "rules": {"dominance_agree": True, "btc_agree": True, "h1_agree": False, "max_stop_pct": None, "price_in_block": True, "tp_mult": 1.5},
        "why": "A shown signal is a limit at the block midpoint. The latest closed 15m bar must still overlap the block, and dominance plus BTC must agree. This replaced the fee filter, which cut the sample without improving mean R.",
    },
    {
        "name": "fee_aware_stop",
        "rules": {"dominance_agree": True, "btc_agree": True, "h1_agree": True, "max_stop_pct": 2.5, "max_fee_r": 0.20, "tp_mult": 1.5},
        "why": "Skip a setup when the 0.18 percent round-trip fee is more than 0.20R, because a tight stop makes the copied 1.5R target unable to pay costs.",
    },
    {
        "name": "same_entries_exit_at_3r",
        "rules": {"dominance_agree": True, "btc_agree": True, "h1_agree": False, "max_stop_pct": None, "price_in_block": True, "tp_mult": 3.0},
        "why": "Same gates as limit_still_reachable, but the planned reward is 3R. This tests whether reward above 3 is reachable. It is not used to force a positive claim.",
    },
]


def run_backtest(repo: Path, symbols, days=75):
    print("fetching dominance proxy", flush=True)
    dominance = historical_proxy(days=90)
    print(f"dominance points {len(dominance)}", flush=True)
    market, sources = load_market(symbols, days=days)
    symbols = [s for s in symbols if s in market]
    results = []
    chosen = None
    for variant in VARIANTS:
        print(f"running {variant['name']}", flush=True)
        trades = run_variant(market, dominance, symbols, variant["rules"])
        summary = summarize_trades(trades)
        print(summary, flush=True)
        summary["name"] = variant["name"]
        summary["why"] = variant["why"]
        summary["rules"] = variant["rules"]
        summary["trades"] = trades
        results.append(summary)
        # keep iterating the entry method while the result is not positive
        if variant["rules"].get("tp_mult", 1.5) < 3 and summary.get("positive"):
            chosen = summary
            break
    # if an earlier variant was positive, still measure 3R on the last non-positive path? 
    # The loop breaks before 3R if a sub-3R variant is positive. Run 3R on the chosen rules.
    if chosen and chosen["rules"].get("tp_mult", 1.5) < 3 and not any(r["name"] == "same_entries_exit_at_3r" for r in results):
        rules = dict(chosen["rules"])
        rules["tp_mult"] = 3.0
        trades = run_variant(market, dominance, symbols, rules)
        summary = summarize_trades(trades)
        summary["name"] = "chosen_entries_exit_at_3r"
        summary["why"] = "Reward-above-3 measurement on the entry rules that were kept."
        summary["rules"] = rules
        summary["trades"] = trades
        results.append(summary)
    report = {
        "live_execution": False,
        "symbols": symbols,
        "days_requested": days,
        "dominance_label": "PROXY reconstructed from CoinGecko market caps of a fixed basket; not CRYPTOCAP and not the live self-built series",
        "dominance_points": len(dominance),
        "kline_sources": sources,
        "fee_round_trip": FEE_RT,
        "positive_definition": "at least 30 settled trades, mean net R > 0, and sum net R > 0, after 0.18 percent round-trip fee",
        "variants": results,
        "chosen": None if not chosen else chosen["name"],
        "any_positive": bool(chosen),
    }
    out = repo / "method" / "reports"
    out.mkdir(parents=True, exist_ok=True)
    (out / "backtest.json").write_text(json.dumps(report, indent=2))
    return report
