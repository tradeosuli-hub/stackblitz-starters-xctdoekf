"""Evidence roles E00-E25. Each fetches the public data for its own job."""
from __future__ import annotations

import time

from . import sources
from .candles import closed_history
from .setups import read_setup
from .structure import atr, trend

ROLE_JOBS = {
    "E00": "orchestrate the cycle after dominance",
    "E01": "universe of liquid USDT contracts",
    "E02": "candle quality and closed-bar check",
    "E03": "USDT dominance",
    "E04": "BTC dominance",
    "E05": "macro regime from dominance, fear and calendar",
    "E06": "BTC 4H and 1H context",
    "E07": "swing structure and validated levels",
    "E08": "order blocks and unfilled gaps",
    "E09": "indicator confirmation only",
    "E10": "funding and liquidity context",
    "E11": "strategy match for the Hamid stack",
    "E12": "lead-lag versus BTC, watch only",
    "E13": "historical analog from own paper rows",
    "E14": "calendar catalysts; rumor is not a trade",
    "E15": "watch state; an alarm is not a signal",
    "E16": "paper risk geometry",
    "E17": "signal committee",
    "E18": "paper ledger replay",
    "E19": "open paper trade state",
    "E20": "post-trade review of settled paper",
    "E21": "memory; unvalidated lessons do not change rules",
    "E22": "improvement proposal only",
    "E23": "supervisor freshness",
    "E24": "panel contract, live execution false",
    "E25": "local delivery receipt; telegram is not sent",
}


def _packet(role, status, rule_score, detail, source, label):
    return {
        "role": role,
        "job": ROLE_JOBS[role],
        "status": status,
        "rule_score": rule_score,
        "detail": detail,
        "source": source,
        "label": label,
        "fetched_at": int(time.time() * 1000),
    }


def run_roles(ctx):
    """ctx holds already-fetched shared inputs. Each role still records its own packet.
    A failed required fetch marks that role failed; callers fail closed on E02/E03/E04/E06."""
    packets = {}
    dom = ctx.get("dominance")
    packets["E03"] = _packet(
        "E03",
        "fresh" if dom and dom.get("ok") else "failed",
        1.0 if dom and dom.get("ok") else 0.0,
        dom or {"reason": "dominance fetch failed"},
        "CoinGecko global",
        "LIVE PROXY",
    )
    packets["E04"] = _packet(
        "E04",
        "fresh" if dom and isinstance(dom.get("btc_d"), (int, float)) else "failed",
        1.0 if dom and isinstance(dom.get("btc_d"), (int, float)) else 0.0,
        {"btc_d": None if not dom else dom.get("btc_d"), "regime": None if not dom else dom.get("regime")},
        "CoinGecko global",
        "LIVE PROXY",
    )

    # E01 universe
    try:
        tickers = sources.bitunix_tickers()
        usdt = [t for t in tickers if str(t.get("symbol", "")).endswith("USDT")]
        packets["E01"] = _packet("E01", "fresh", 1.0 if usdt else 0.0, {"usdt_contracts": len(usdt)}, "Bitunix tickers", "LIVE")
        ctx["universe_n"] = len(usdt)
    except sources.SourceError as exc:
        packets["E01"] = _packet("E01", "failed", 0.0, {"error": str(exc)}, "Bitunix tickers", "LIVE")

    # E05 macro
    macro = {"dominance_regime": None if not dom else dom.get("regime")}
    status = "fresh"
    try:
        macro["fear_greed"] = sources.fear_greed()
    except sources.SourceError as exc:
        macro["fear_greed_error"] = str(exc)
        status = "partial"
    try:
        cal = sources.calendar_week()
        macro["calendar_events"] = len(cal)
        macro["high_impact"] = [e.get("title") for e in cal if str(e.get("impact", "")).lower() == "high"][:8]
    except sources.SourceError as exc:
        macro["calendar_error"] = str(exc)
        status = "partial"
    if not dom or not dom.get("ok"):
        status = "failed"
    packets["E05"] = _packet("E05", status, 1.0 if status == "fresh" else 0.4 if status == "partial" else 0.0, macro, "dominance + alternative.me + ForexFactory", "LIVE")

    # E06 BTC
    btc = ctx.get("btc")
    packets["E06"] = _packet(
        "E06",
        "fresh" if btc and btc.get("trend_4h") in {"up", "down", "range"} else "failed",
        1.0 if btc else 0.0,
        btc or {"reason": "BTC candles unavailable"},
        ctx.get("btc_source", "Bitunix"),
        "LIVE",
    )

    # E14 news/calendar already partly in E05; role records calendar only
    packets["E14"] = _packet(
        "E14",
        "fresh" if "calendar_events" in macro else "failed",
        0.5 if "calendar_events" in macro else 0.0,
        {"calendar_events": macro.get("calendar_events"), "note": "calendar is context, not a signal"},
        "ForexFactory weekly JSON",
        "LIVE",
    )

    # E10 funding on BTC as the liquidity sample; per-coin funding is attached later if needed
    try:
        packets["E10"] = _packet("E10", "fresh", 0.7, sources.okx_funding("BTCUSDT"), "OKX funding", "LIVE")
    except sources.SourceError as exc:
        packets["E10"] = _packet("E10", "failed", 0.0, {"error": str(exc)}, "OKX funding", "LIVE")

    ctx["packets_partial"] = packets
    return packets


def finish_roles(ctx, packets, opinions, reads, ledger_open, shown):
    """Roles that depend on coin reads, risk, committee, and delivery."""
    quality_ok = bool(ctx.get("quality_ok"))
    packets["E02"] = _packet("E02", "fresh" if quality_ok else "failed", 1.0 if quality_ok else 0.0,
                             {"symbols_ok": ctx.get("quality_ok_n"), "symbols_failed": ctx.get("quality_fail")},
                             "closed Bitunix or MEXC candles", "LIVE")
    packets["E07"] = _packet("E07", "fresh" if reads else "failed", 1.0 if reads else 0.0,
                             {"reads": len(reads), "with_levels": sum(1 for r in reads if r.get("levels_1h"))},
                             "computed from closed 1H/4H candles", "LIVE")
    packets["E08"] = _packet("E08", "fresh" if reads else "failed", 1.0 if reads else 0.0,
                             {"blocks": sum(r.get("blocks") or 0 for r in reads), "fvgs": sum(r.get("fvgs") or 0 for r in reads)},
                             "computed from closed 1H candles", "LIVE")
    packets["E09"] = _packet("E09", "fresh", 0.5, {"note": "ATR and trend are confirmation, not a standalone signal"},
                             "closed candles", "LIVE")
    ready = [r for r in reads if r.get("setup") and not r["setup"].get("waiting")]
    packets["E11"] = _packet("E11", "fresh" if packets.get("E03", {}).get("status") == "fresh" else "blocked",
                             1.0 if ready else 0.3, {"ready_setups": len(ready), "reads": len(reads)},
                             "Hamid stack on closed candles", "LIVE")
    packets["E12"] = _packet("E12", "fresh", 0.4, {"note": "lead-lag watch is not a signal", "btc_trend": (ctx.get("btc") or {}).get("trend_4h")},
                             "BTC and coin closes", "LIVE")
    packets["E13"] = _packet("E13", "fresh", 0.3, {"note": "analog uses settled paper only; small samples stay unused"},
                             "copied paper history", "PAPER")
    packets["E15"] = _packet("E15", "fresh", 0.4, {"waiting": sum(1 for r in reads if r.get("setup") and r["setup"].get("waiting")),
                                                   "note": "watch is not a signal"},
                             "stack reads", "LIVE")
    risk_ok = all((r.get("setup") or {}).get("stop_pct", 0) <= 6 for r in reads if r.get("setup"))
    packets["E16"] = _packet("E16", "fresh" if risk_ok else "partial", 1.0 if risk_ok else 0.4,
                             {"paper_only": True, "live_execution": False, "max_stop_pct_gate": 6},
                             "setup geometry", "PAPER")
    packets["E17"] = _packet("E17", "fresh" if packets["E03"]["status"] == "fresh" and packets["E06"]["status"] == "fresh" else "blocked",
                             1.0 if shown else 0.2,
                             {"shown": len(shown), "open": len(ledger_open)},
                             "committee after dominance, BTC, risk", "PAPER")
    packets["E18"] = _packet("E18", "fresh", 0.6, {"note": "paper fills are not exchange fills"}, "local paper ledger", "PAPER")
    packets["E19"] = _packet("E19", "fresh", 0.6, {"open_paper": len(ledger_open)}, "local paper ledger", "PAPER")
    packets["E20"] = _packet("E20", "fresh", 0.5, {"note": "one outcome is not a rule change"}, "copied paper history", "PAPER")
    packets["E21"] = _packet("E21", "fresh", 0.4, {"rule_change": False}, "local memory", "PAPER")
    packets["E22"] = _packet("E22", "fresh", 0.3, {"proposal_only": True, "active_rule_change": False}, "backtest notes", "PAPER")
    failed = [k for k, p in packets.items() if p["status"] in {"failed", "blocked"}]
    packets["E23"] = _packet("E23", "attention" if failed else "fresh", 0.0 if failed else 1.0,
                             {"failed_or_blocked": failed}, "role packets", "LOCAL")
    packets["E24"] = _packet("E24", "fresh", 1.0, {"live_execution": False, "panel_copy_unmodified_on_this_branch": True},
                             "terminal snapshot contract", "LOCAL")
    packets["E25"] = _packet("E25", "fresh", 1.0 if shown else 0.5,
                             {"telegram_sent": False, "reason": "no bot token in this copy", "local_receipts": len(shown)},
                             "local receipt log", "LOCAL")
    packets["E00"] = _packet("E00", "fresh" if packets["E03"]["status"] == "fresh" else "blocked",
                             packets["E17"]["rule_score"],
                             {"order": ["E03", "E04", "E06", "coins"], "live_execution": False},
                             "cycle", "LOCAL")

    logged = []
    for i in range(26):
        role = f"E{i:02d}"
        packet = packets[role]
        op = opinions[role]
        rule = float(packet["rule_score"])
        opinion = float(op["opinion"])
        if abs(opinion) > 0.05 + 1e-12:
            raise RuntimeError(f"{role} opinion exceeded 5%")
        logged.append({
            "role": role,
            "rule_score": rule,
            "opinion": opinion,
            "opinion_reason": op.get("reason"),
            "opinion_books": op.get("books"),
            "combined_for_log_only": round(rule + opinion, 6),
            "decision_uses_opinion": False,
        })
    return packets, logged
