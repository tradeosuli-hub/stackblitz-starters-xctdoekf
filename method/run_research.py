#!/usr/bin/env python3
"""In-sample / out-of-sample method study. Paper only. No orders."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "method"))

from panel_method.research import run_research

SYMBOLS = [
    "BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT",
    "AVAXUSDT", "DOTUSDT", "LTCUSDT", "BCHUSDT", "TRXUSDT", "NEARUSDT", "ATOMUSDT", "UNIUSDT",
    "FILUSDT", "APTUSDT", "SUIUSDT", "INJUSDT", "OPUSDT", "ARBUSDT", "ETCUSDT", "WLDUSDT", "POLUSDT",
]

if __name__ == "__main__":
    report = run_research(ROOT, SYMBOLS, days=90)
    print(json.dumps({
        "chosen_on_in_sample": report["chosen_on_in_sample"],
        "out_of_sample_meets_bar": report["out_of_sample_meets_bar"],
        "paper_net": report["paper_diagnosis"]["mean_net_r_after_fee"],
    }, indent=2))
