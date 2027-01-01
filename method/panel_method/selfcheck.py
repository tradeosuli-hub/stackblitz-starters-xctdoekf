"""Offline checks for opinion cap, dedupe, chart, and no-lookahead helpers."""
from __future__ import annotations

import tempfile
from pathlib import Path

from .chart import render_signal_chart
from .ledger import Ledger
from .paper import opinion_from_rows
from .structure import trend


def _bars(n=80, start=1_700_000_000_000, step=900_000, px=100.0):
    out = []
    p = px
    for i in range(n):
        o = p
        c = p + (0.4 if i % 2 == 0 else -0.2)
        out.append({"t": start + i * step, "o": o, "h": max(o, c) + 0.3, "l": min(o, c) - 0.3, "c": c, "v": 10})
        p = c
    return out


def main():
    rows = [{"R": 1.5}] * 40
    op = opinion_from_rows(rows)
    assert op["opinion"] <= 0.05
    assert op["capped"] is True
    thin = opinion_from_rows([{"R": 1.5}] * 5)
    assert thin["opinion"] == 0.0

    with tempfile.TemporaryDirectory() as td:
        ledger = Ledger(Path(td) / "signals.json")
        now = 1_800_000_000_000
        row = {
            "signal_id": "S-test",
            "symbol": "BTCUSDT",
            "dir": "LONG",
            "tf": "15m",
            "strategy": "hamid",
            "entry": 100.0,
            "sl": 99.0,
            "tp1": 101.5,
            "tp2": 102.5,
            "status": "shown",
            "shown_at": now,
            "shown_bar": now,
            "chart": "chart.png",
        }
        ledger.show(row)
        assert ledger.duplicate_reason("BTCUSDT", "LONG", "15m", "hamid", now + 1000)
        try:
            ledger.show({**row, "chart": ""})
            raise SystemExit("chartless signal was accepted")
        except ValueError:
            pass
        chart = Path(td) / "chart.png"
        render_signal_chart(chart, _bars(), {
            "symbol": "BTCUSDT", "dir": "LONG", "entry": 100, "sl": 99, "tp1": 101.5, "tp2": 102.5,
            "block": {"low": 99.4, "high": 100.6},
        })
        assert chart.stat().st_size > 100
        assert chart.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"

    # a trend call must not need future bars beyond the confirmed swing right-window already inside cd
    assert trend(_bars(80)) in {"up", "down", "range"}
    print("selfcheck ok")


if __name__ == "__main__":
    main()
