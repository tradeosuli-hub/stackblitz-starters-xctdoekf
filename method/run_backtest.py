#!/usr/bin/env python3
"""Walk-forward backtest on live public klines. Paper only."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "method"))

from panel_method.backtest import run_backtest
from panel_method.paper import load_unique_settled, summarize

SYMBOLS = [
    "BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT",
    "AVAXUSDT", "DOTUSDT", "LTCUSDT", "BCHUSDT", "TRXUSDT", "NEARUSDT", "ATOMUSDT", "UNIUSDT",
    "FILUSDT", "APTUSDT", "SUIUSDT", "INJUSDT", "OPUSDT", "ARBUSDT", "ETCUSDT", "WLDUSDT", "POLUSDT",
]

if __name__ == "__main__":
    paper = {}
    for book in ("hamid", "scan", "alarm", "practice", "first", "inducement"):
        paper[book] = summarize(load_unique_settled(ROOT, books=(book,)))
    report = run_backtest(ROOT, SYMBOLS, days=90)
    report["copied_paper"] = paper
    slim = []
    for variant in report["variants"]:
        item = {k: v for k, v in variant.items() if k != "trades"}
        slim.append(item)
    report["variants"] = slim
    (ROOT / "method" / "reports" / "backtest.json").write_text(json.dumps(report, indent=2))
    print(json.dumps({"paper_hamid": paper["hamid"], "variants": slim, "chosen": report["chosen"]}, indent=2))
