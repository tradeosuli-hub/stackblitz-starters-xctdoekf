"""One paper analysis cycle. Dominance first. No live orders. No telegram send."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .candles import closed_history
from .chart import render_signal_chart
from .dominance import agrees, live_dominance
from .ledger import Ledger, signal_id
from .paper import role_opinions
from .roles import finish_roles, run_roles
from .setups import read_setup
from .sources import SourceError

SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT"]


def run_cycle(repo: Path, symbols=None):
    symbols = symbols or SYMBOLS
    out = repo / "method" / "out"
    out.mkdir(parents=True, exist_ok=True)
    now = int(time.time() * 1000)
    report = {"live_execution": False, "telegram_sent": False, "started_at": now, "symbols": symbols}

    try:
        dom = live_dominance(now)
    except SourceError as exc:
        report["blocked"] = f"dominance failed closed: {exc}"
        (out / "cycle.json").write_text(json.dumps(report, indent=2))
        return report
    report["dominance"] = dom

    ctx = {"dominance": dom}

    # BTC first, after dominance
    try:
        btc4, src4 = closed_history("BTCUSDT", "4h", 220)
        btc1, src1 = closed_history("BTCUSDT", "1h", 220)
        btc15, src15 = closed_history("BTCUSDT", "15m", 80)
        btc_read = read_setup("BTCUSDT", btc4, btc1, btc15)
        ctx["btc"] = {"trend_4h": btc_read["trend_4h"], "trend_1h": btc_read["trend_1h"], "source": src4}
        ctx["btc_source"] = src4
    except (SourceError, ValueError) as exc:
        report["blocked"] = f"BTC context failed closed: {exc}"
        (out / "cycle.json").write_text(json.dumps(report, indent=2))
        return report

    packets = run_roles(ctx)

    if not dom.get("ok"):
        report["blocked"] = f"dominance regime {dom.get('regime')} blocks new signals"
        # still finish role log
    ledger = Ledger(out / "signals.json")
    reads = []
    quality_fail = []
    quality_ok_n = 0
    shown = []
    opinions = role_opinions(repo)

    for symbol in symbols:
        try:
            c4, s4 = closed_history(symbol, "4h", 220)
            c1, s1 = closed_history(symbol, "1h", 220)
            c15, s15 = closed_history(symbol, "15m", 80)
            c5, s5 = closed_history(symbol, "5m", 140)
            quality_ok_n += 1
        except (SourceError, ValueError) as exc:
            quality_fail.append({"symbol": symbol, "error": str(exc)})
            continue
        ledger.settle_open(symbol, c15, now)
        read = read_setup(symbol, c4, c1, c15)
        read["sources"] = {"4h": s4, "1h": s1, "15m": s15, "5m": s5}
        reads.append(read)
        setup = read.get("setup")
        if not setup or setup.get("waiting"):
            continue
        if not dom.get("ok"):
            continue
        if symbol != "BTCUSDT" and (ctx.get("btc") or {}).get("trend_4h") not in {"up", "down", "range"}:
            continue
        if not agrees(setup["dir"], symbol, dom):
            read["veto"] = "dominance does not agree"
            continue
        reason = ledger.duplicate_reason(symbol, setup["dir"], "15m", "hamid", now)
        if reason:
            read["veto"] = reason
            continue
        sid = signal_id(f"{symbol}|{setup['dir']}|hamid", c15[-1]["t"], setup["entry"], setup["sl"], setup["tp1"])
        chart_path = out / "charts" / f"{sid}.png"
        signal = {
            "symbol": symbol,
            "dir": setup["dir"],
            "entry": setup["entry"],
            "sl": setup["sl"],
            "tp1": setup["tp1"],
            "tp2": setup["tp2"],
            "block": setup["block"],
        }
        try:
            render_signal_chart(chart_path, c5, signal)
        except (ValueError, OSError) as exc:
            read["veto"] = f"chart failed: {exc}"
            continue
        row = {
            "signal_id": sid,
            "symbol": symbol,
            "dir": setup["dir"],
            "tf": "15m",
            "strategy": "hamid",
            "entry": setup["entry"],
            "sl": setup["sl"],
            "tp1": setup["tp1"],
            "tp2": setup["tp2"],
            "status": "shown",
            "shown_at": now,
            "shown_bar": c15[-1]["t"],
            "chart": str(chart_path.relative_to(repo)),
            "dominance_regime": dom.get("regime"),
            "paper": True,
            "live_order": False,
        }
        ledger.show(row)
        shown.append(row)

    ctx["quality_ok"] = quality_ok_n > 0 and not quality_fail
    ctx["quality_ok_n"] = quality_ok_n
    ctx["quality_fail"] = quality_fail
    packets, opinion_log = finish_roles(ctx, packets, opinions, reads, ledger.open_rows(), shown)
    (out / "opinions.jsonl").write_text("\n".join(json.dumps(x) for x in opinion_log) + "\n")
    (out / "roles.json").write_text(json.dumps(packets, indent=2, default=str))
    report.update({
        "reads": [{k: r.get(k) for k in ("symbol", "trend_4h", "trend_1h", "trend_15m", "blocked", "veto", "setup")} for r in reads],
        "shown": shown,
        "open": ledger.open_rows(),
        "quality_fail": quality_fail,
        "opinion_log": "method/out/opinions.jsonl",
    })
    (out / "cycle.json").write_text(json.dumps(report, indent=2, default=str))
    return report
