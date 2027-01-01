"""In-sample / out-of-sample filter study. Selection uses in-sample only."""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .backtest import FEE_RT, FILL_BARS, HOLD_BARS, _fee_r, _htf_state, _slice_closed, load_market
from .candles import STEP
from .context import asof, load_context, oi_change_known
from .dominance import agrees, dominance_at, historical_proxy
from .paper import load_unique_settled
from .setups import m15_touches
from .structure import atr

BERLIN = ZoneInfo("Europe/Berlin")
TEHRAN = ZoneInfo("Asia/Tehran")


def paper_diagnosis(repo: Path):
    rows = load_unique_settled(repo, books=("hamid",))
    by_outcome = {}
    for row in rows:
        by_outcome.setdefault(row["outcome"], []).append(float(row["R"]))
    outcomes = {
        name: {"n": len(vals), "mean_r": sum(vals) / len(vals), "max_r": max(vals), "min_r": min(vals)}
        for name, vals in by_outcome.items()
    }
    planned = []
    nets = []
    bad_hours = {}
    hour_rows = {}
    for row in rows:
        entry, stop, tp1 = row.get("entry"), row.get("sl"), row.get("tp1")
        if all(isinstance(x, (int, float)) for x in (entry, stop, tp1)) and abs(entry - stop) > 0:
            planned.append(abs(tp1 - entry) / abs(entry - stop))
            nets.append(float(row["R"]) - FEE_RT * entry / abs(entry - stop))
        opened = row.get("opened") or row.get("filled")
        if isinstance(opened, (int, float)):
            hour = datetime.fromtimestamp(opened / 1000, BERLIN).hour
            hour_rows.setdefault(hour, []).append(float(row["R"]))
    for hour, vals in hour_rows.items():
        if len(vals) >= 10 and sum(vals) / len(vals) < 0:
            bad_hours[hour] = {"n": len(vals), "mean_gross_r": sum(vals) / len(vals)}
    gross = [float(r["R"]) for r in rows]
    return {
        "n": len(rows),
        "mean_gross_r": sum(gross) / len(gross),
        "max_gross_r": max(gross),
        "count_gross_r_ge_3": sum(1 for x in gross if x >= 3),
        "mean_planned_tp1_r": sum(planned) / len(planned),
        "max_planned_tp1_r": max(planned),
        "mean_net_r_after_fee": sum(nets) / len(nets),
        "sum_net_r_after_fee": sum(nets),
        "outcomes": outcomes,
        "berlin_hours_n_ge_10_mean_negative": bad_hours,
        "why_cap": "Unique settled Hamid targets cluster at planned TP1, whose mean reward/risk is about 1.50. Trail exits are smaller positive R. No unique settled Hamid row reached 3R.",
        "why_fee": "Published Hamid R matches gross target geometry. Subtracting 0.18 percent round-trip fee turns the copied book mean negative.",
    }


def _simulate_tp1(direction, entry, sl, bars_after, tp_mult):
    risk = abs(entry - sl)
    filled_i = None
    for i, bar in enumerate(bars_after[:FILL_BARS]):
        if bar["l"] <= entry <= bar["h"]:
            filled_i = i
            break
    if filled_i is None:
        return {"outcome": "no_fill", "gross_r": 0.0, "net_r": 0.0, "mfe_r": 0.0, "reached_3": False}
    mfe = 0.0
    reached_3 = False
    for j, bar in enumerate(bars_after[filled_i:]):
        if direction == "LONG":
            fav = (bar["h"] - entry) / risk
            hit_stop = bar["l"] <= sl
            hit_tp = bar["h"] >= entry + tp_mult * risk
        else:
            fav = (entry - bar["l"]) / risk
            hit_stop = bar["h"] >= sl
            hit_tp = bar["l"] <= entry - tp_mult * risk
        mfe = max(mfe, fav)
        reached_3 = reached_3 or fav >= 3.0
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
    return {"outcome": "open_at_end", "gross_r": None, "net_r": None, "mfe_r": mfe, "reached_3": reached_3}


def _simulate_trail(direction, entry, sl, tp1, bars_after):
    """Copied paper trail: after 1/3 of the way to TP1, stop moves to entry plus fee buffer.
    After 2/3, stop moves to 1/3 of the target path. Trail uses prior bars only."""
    risk = abs(entry - sl)
    filled_i = None
    for i, bar in enumerate(bars_after[:FILL_BARS]):
        if bar["l"] <= entry <= bar["h"]:
            filled_i = i
            break
    if filled_i is None:
        return {"outcome": "no_fill", "gross_r": 0.0, "net_r": 0.0, "mfe_r": 0.0, "reached_3": False}
    long = direction == "LONG"
    sgn = 1 if long else -1
    tp_dist = abs(tp1 - entry)
    fee_px = entry * 0.0015
    sl_eff = sl
    best = entry
    mfe = 0.0
    reached_3 = False
    path = bars_after[filled_i:]
    for j, bar in enumerate(path):
        if tp_dist > 0:
            prog = sgn * (best - entry) / tp_dist
            if prog >= 2 / 3:
                lvl = entry + sgn * tp_dist / 3
            elif prog >= 1 / 3:
                lvl = entry + sgn * fee_px
            else:
                lvl = None
            if lvl is not None:
                sl_eff = max(sl_eff, lvl) if long else min(sl_eff, lvl)
        fav = ((bar["h"] - entry) if long else (entry - bar["l"])) / risk
        mfe = max(mfe, fav)
        reached_3 = reached_3 or fav >= 3.0
        hit_sl = bar["l"] <= sl_eff if long else bar["h"] >= sl_eff
        hit_tp = bar["h"] >= tp1 if long else bar["l"] <= tp1
        trailed = sl_eff > sl if long else sl_eff < sl
        if hit_sl:
            gross = sgn * (sl_eff - entry) / risk if trailed else -1.0
            return {"outcome": "trail" if trailed else "stop", "gross_r": gross, "net_r": gross - _fee_r(entry, risk), "mfe_r": mfe, "reached_3": reached_3, "bars": j + 1}
        if hit_tp:
            gross = tp_dist / risk
            return {"outcome": "target", "gross_r": gross, "net_r": gross - _fee_r(entry, risk), "mfe_r": mfe, "reached_3": reached_3, "bars": j + 1}
        best = max(best, bar["h"]) if long else min(best, bar["l"])
        if j + 1 >= HOLD_BARS:
            px = bar["c"]
            gross = (px - entry) / risk if long else (entry - px) / risk
            return {"outcome": "timeout", "gross_r": gross, "net_r": gross - _fee_r(entry, risk), "mfe_r": mfe, "reached_3": reached_3, "bars": j + 1}
    return {"outcome": "open_at_end", "gross_r": None, "net_r": None, "mfe_r": mfe, "reached_3": reached_3}


def collect_candidates(market, dominance, symbols, context):
    clock = market["BTCUSDT"]["15m"]
    start_t = clock[0]["t"] + 200 * STEP["4h"]
    htf_cache = {sym: {"key": None, "state": None} for sym in symbols}
    out = []
    for bar in clock:
        t_close = bar["t"] + STEP["15m"]
        if t_close < start_t:
            continue
        dom = dominance_at(dominance, t_close)
        btc_state_key_ready = False
        btc_tr = None
        # BTC trend first so alts can read it even if BTC has no setup
        c1b = _slice_closed(market["BTCUSDT"]["1h"], STEP["1h"], t_close)[-220:]
        c4b = _slice_closed(market["BTCUSDT"]["4h"], STEP["4h"], t_close)[-220:]
        if len(c1b) >= 200 and len(c4b) >= 200:
            keyb = (c1b[-1]["t"], c4b[-1]["t"])
            if htf_cache["BTCUSDT"]["key"] != keyb:
                htf_cache["BTCUSDT"]["state"] = _htf_state(c4b, c1b)
                htf_cache["BTCUSDT"]["key"] = keyb
            btc_tr = htf_cache["BTCUSDT"]["state"]["t4"]
            btc_state_key_ready = True
        for sym in symbols:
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
            state = htf_cache[sym]["state"]
            if state["t4"] == "range" or not state["blocks"]:
                continue
            a15 = atr(c15w) or c15w[-1]["c"] * 0.003
            best = None
            for block in state["blocks"]:
                direction = "SHORT" if block.dir == "bearish" else "LONG"
                if (state["t4"] == "down" and direction != "SHORT") or (state["t4"] == "up" and direction != "LONG"):
                    continue
                level = None
                for lv in state["levels"]:
                    if block.low - a15 * 0.3 <= lv.price <= block.high + a15 * 0.3:
                        if level is None or lv.reactions > level.reactions:
                            level = lv
                if level is None:
                    continue
                entry = block.mid
                hunt = a15 * 0.8
                sl = block.high + hunt if direction == "SHORT" else block.low - hunt
                risk = abs(entry - sl)
                if risk <= 0:
                    continue
                touches = m15_touches(block, c15w, a15)
                if touches < 2:
                    continue
                last = c15w[-1]
                cand = {
                    "symbol": sym,
                    "dir": direction,
                    "shown_at": t_close,
                    "entry": entry,
                    "sl": sl,
                    "tp1": entry - 1.5 * risk if direction == "SHORT" else entry + 1.5 * risk,
                    "risk": risk,
                    "stop_pct": abs(sl - entry) / entry * 100,
                    "fee_r": _fee_r(entry, risk),
                    "touches": touches,
                    "impulse": block.impulse,
                    "t1": state["t1"],
                    "t4": state["t4"],
                    "btc_tr": btc_tr if btc_state_key_ready else None,
                    "regime": dom.get("regime"),
                    "dom_ok": bool(dom.get("ok")),
                    "dom_agree": agrees(direction, sym, dom),
                    "price_in_block": last["l"] <= block.high and last["h"] >= block.low,
                    "berlin_hour": datetime.fromtimestamp(t_close / 1000, BERLIN).hour,
                    "tehran_hour": datetime.fromtimestamp(t_close / 1000, TEHRAN).hour,
                    "funding": asof(context.get(sym, {}).get("funding") or [], t_close),
                    "oi_change": oi_change_known(context.get(sym, {}).get("oi") or [], t_close),
                    "block_low": block.low,
                    "block_high": block.high,
                }
                if best is None or (cand["touches"], cand["impulse"]) > (best["touches"], best["impulse"]):
                    best = cand
            if best and best["dom_ok"]:
                out.append(best)
    return out


def _passes(cand, rules, bad_hours):
    if rules.get("dominance_agree") and not cand["dom_agree"]:
        return False
    if rules.get("btc_agree") and cand["symbol"] != "BTCUSDT":
        if cand["dir"] == "LONG" and cand["btc_tr"] != "up":
            return False
        if cand["dir"] == "SHORT" and cand["btc_tr"] != "down":
            return False
    if rules.get("h1_agree"):
        if cand["dir"] == "LONG" and cand["t1"] != "up":
            return False
        if cand["dir"] == "SHORT" and cand["t1"] != "down":
            return False
    if rules.get("max_stop_pct") is not None and cand["stop_pct"] > rules["max_stop_pct"]:
        return False
    if rules.get("price_in_block") and not cand["price_in_block"]:
        return False
    if rules.get("skip_paper_bad_hours") and cand["berlin_hour"] in bad_hours:
        return False
    if rules.get("tehran_send_window") and not (10 <= cand["tehran_hour"] <= 21):
        return False
    if rules.get("avoid_crowded_funding"):
        if cand["funding"] is None:
            return False
        if cand["dir"] == "LONG" and cand["funding"] > 0.0001:
            return False
        if cand["dir"] == "SHORT" and cand["funding"] < -0.0001:
            return False
    if rules.get("oi_not_falling"):
        if cand["oi_change"] is None:
            return False
        if cand["oi_change"] < 0:
            return False
    return True


def replay(candidates, market, rules, bad_hours):
    trades = []
    shown_log = []
    open_until = {}
    ordered = sorted(candidates, key=lambda c: (c["shown_at"], c["symbol"]))
    for cand in ordered:
        sym = cand["symbol"]
        t_close = cand["shown_at"]
        if sym in open_until and open_until[sym] <= t_close:
            del open_until[sym]
        if sym in open_until:
            continue
        if not _passes(cand, rules, bad_hours):
            continue
        recent = [s for s in shown_log if t_close - s[0] <= 12 * 3_600_000 and s[1] == sym]
        if len(recent) >= 2 or any(s[2] == cand["dir"] for s in recent):
            continue
        after = [b for b in market[sym]["15m"] if b["t"] >= t_close]
        if rules.get("management") == "trail":
            sim = _simulate_trail(cand["dir"], cand["entry"], cand["sl"], cand["tp1"], after)
        else:
            sim = _simulate_tp1(cand["dir"], cand["entry"], cand["sl"], after, rules.get("tp_mult", 1.5))
        if sim is None:
            continue
        if sim["outcome"] == "no_fill":
            finish = t_close + FILL_BARS * STEP["15m"]
        elif sim["outcome"] == "open_at_end":
            finish = t_close + 10**15
        else:
            finish = t_close + (sim.get("bars") or 1) * STEP["15m"]
        open_until[sym] = finish
        shown_log.append((t_close, sym, cand["dir"]))
        trades.append({**cand, **sim})
    return trades


def summarize(trades):
    settled = [t for t in trades if t.get("net_r") is not None and t["outcome"] not in {"no_fill", "open_at_end"}]
    if not settled:
        return {"shown": len(trades), "settled": 0, "positive": False, "count_gross_r_ge_3": 0, "count_mfe_ge_3": 0}
    nets = [t["net_r"] for t in settled]
    gross = [t["gross_r"] for t in settled]
    mean = sum(nets) / len(nets)
    ge3 = sum(1 for t in settled if (t.get("gross_r") or 0) >= 3)
    mfe3 = sum(1 for t in settled if t.get("reached_3") or (t.get("mfe_r") or 0) >= 3)
    return {
        "shown": len(trades),
        "no_fill": sum(1 for t in trades if t["outcome"] == "no_fill"),
        "settled": len(settled),
        "win_rate": sum(1 for x in nets if x > 0) / len(settled),
        "mean_net_r": mean,
        "mean_gross_r": sum(gross) / len(gross),
        "sum_net_r": sum(nets),
        "max_gross_r": max(gross),
        "count_gross_r_ge_3": ge3,
        "count_mfe_ge_3": mfe3,
        "outcomes": {k: sum(1 for t in settled if t["outcome"] == k) for k in sorted({t["outcome"] for t in settled})},
        "positive": bool(len(settled) >= 30 and mean > 0 and sum(nets) > 0),
    }


VARIANTS = [
    {"name": "tp1_baseline", "rules": {"management": "tp1", "tp_mult": 1.5}, "why": "Second-pullback setups, full exit at 1.5R."},
    {"name": "tp1_dom_btc", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True}, "why": "Dominance and BTC 4H must agree."},
    {"name": "tp1_dom_btc_h1", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "h1_agree": True}, "why": "Also require 1H trend confirmation."},
    {"name": "tp1_dom_btc_stop_2_5", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "max_stop_pct": 2.5}, "why": "Skip stops wider than 2.5 percent."},
    {"name": "tp1_dom_btc_stop_1_37", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "max_stop_pct": 1.37}, "why": "Stop cap at the copied Hamid median stop of 1.37 percent."},
    {"name": "tp1_dom_btc_in_block", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "price_in_block": True}, "why": "Latest closed 15m bar must still overlap the block."},
    {"name": "tp1_dom_btc_paper_hours", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "skip_paper_bad_hours": True}, "why": "Skip Berlin hours where the copied Hamid book, n>=10, had negative mean gross R."},
    {"name": "tp1_dom_btc_tehran_window", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "tehran_send_window": True}, "why": "Only the documented Tehran send window, 10:00 through 21:59."},
    {"name": "tp1_dom_btc_funding", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "avoid_crowded_funding": True}, "why": "Skip longs when OKX funding is above +0.01 percent and shorts when funding is below -0.01 percent. Missing funding fails closed."},
    {"name": "tp1_dom_btc_oi", "rules": {"management": "tp1", "tp_mult": 1.5, "dominance_agree": True, "btc_agree": True, "oi_not_falling": True}, "why": "Require the last fully closed daily OKX open-interest change to be non-negative. Missing OI fails closed."},
    {"name": "trail_baseline", "rules": {"management": "trail"}, "why": "Copied paper trail management on the same second-pullback setups."},
    {"name": "trail_dom_btc", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True}, "why": "Trail management plus dominance and BTC agreement."},
    {"name": "trail_dom_btc_h1", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "h1_agree": True}, "why": "Trail plus 1H confirmation."},
    {"name": "trail_dom_btc_in_block", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "price_in_block": True}, "why": "Trail plus price still in the block."},
    {"name": "trail_dom_btc_paper_hours", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "skip_paper_bad_hours": True}, "why": "Trail plus the paper-book bad-hour skip."},
    {"name": "trail_dom_btc_tehran_window", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "tehran_send_window": True}, "why": "Trail plus the Tehran send window."},
    {"name": "trail_dom_btc_funding", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "avoid_crowded_funding": True}, "why": "Trail plus the crowded-funding skip."},
    {"name": "trail_dom_btc_oi", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "oi_not_falling": True}, "why": "Trail plus non-falling daily open interest."},
    {"name": "trail_dom_btc_h1_in_block", "rules": {"management": "trail", "dominance_agree": True, "btc_agree": True, "h1_agree": True, "price_in_block": True}, "why": "Trail, dominance, BTC, 1H confirmation, and price still in the block."},
    {"name": "r3_dom_btc_in_block", "rules": {"management": "tp1", "tp_mult": 3.0, "dominance_agree": True, "btc_agree": True, "price_in_block": True}, "why": "Same reachable-limit gates, planned reward 3R. Reported for the 3R count, not to lower the bar."},
]


def run_research(repo: Path, symbols, days=90):
    diagnosis = paper_diagnosis(repo)
    bad_hours = set(diagnosis["berlin_hours_n_ge_10_mean_negative"])
    print("paper diagnosis", json.dumps({k: diagnosis[k] for k in ("n", "mean_gross_r", "mean_net_r_after_fee", "max_gross_r")}), flush=True)
    dominance = historical_proxy(days=90)
    market, sources = load_market(symbols, days=days)
    symbols = [s for s in symbols if s in market]
    context = load_context(symbols)
    print("collecting candidates", flush=True)
    candidates = collect_candidates(market, dominance, symbols, context)
    print(f"candidates {len(candidates)}", flush=True)
    times = [c["shown_at"] for c in candidates]
    if not times:
        raise RuntimeError("no candidates")
    t0, t1 = min(times), max(times)
    split = t0 + int(0.6 * (t1 - t0))
    results = []
    for variant in VARIANTS:
        trades = replay(candidates, market, variant["rules"], bad_hours)
        ins = [t for t in trades if t["shown_at"] < split]
        oos = [t for t in trades if t["shown_at"] >= split]
        row = {
            "name": variant["name"],
            "why": variant["why"],
            "rules": variant["rules"],
            "in_sample": summarize(ins),
            "out_of_sample": summarize(oos),
            "full_window_not_used_for_positive_claim": summarize(trades),
        }
        results.append(row)
        print(variant["name"], "IS", row["in_sample"], "OOS", row["out_of_sample"], flush=True)
    # Choose using in-sample only. A variant is eligible only if in-sample meets the bar.
    eligible = [r for r in results if r["in_sample"].get("positive")]
    chosen = None
    if eligible:
        chosen = max(eligible, key=lambda r: r["in_sample"]["mean_net_r"])
    oos_pass = bool(chosen and chosen["out_of_sample"].get("positive"))
    report = {
        "live_execution": False,
        "bar": "at least 30 settled trades, mean net R > 0, sum net R > 0, after 0.18 percent round-trip fee",
        "split": {"rule": "first 60 percent of candidate time is in-sample; last 40 percent is out-of-sample", "split_ms": split, "start_ms": t0, "end_ms": t1},
        "symbols": symbols,
        "kline_sources": sources,
        "paper_diagnosis": diagnosis,
        "liquidation_history": "OKX public liquidation orders covered only minutes, not the backtest window. No liquidation filter was applied.",
        "oi_history": "OKX daily open-interest history. A daily point is used only after that day has closed.",
        "funding_history": "OKX public funding-rate history, last print at or before the decision.",
        "dominance": "PROXY basket series, not CRYPTOCAP",
        "candidates": len(candidates),
        "variants": results,
        "chosen_on_in_sample": None if not chosen else chosen["name"],
        "out_of_sample_meets_bar": oos_pass,
    }
    out = repo / "method" / "reports"
    out.mkdir(parents=True, exist_ok=True)
    (out / "research.json").write_text(json.dumps(report, indent=2))
    return report
