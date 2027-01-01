#!/usr/bin/env python3
"""Run one paper analysis cycle. Places no orders and sends no telegram."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "method"))

from panel_method.cycle import run_cycle

if __name__ == "__main__":
    report = run_cycle(ROOT)
    print(json.dumps({
        "live_execution": report.get("live_execution"),
        "blocked": report.get("blocked"),
        "regime": (report.get("dominance") or {}).get("regime"),
        "shown": len(report.get("shown") or []),
        "open": len(report.get("open") or []),
        "quality_fail": report.get("quality_fail"),
    }, indent=2))
