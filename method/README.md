# Paper analysis cycle

This folder is the working copy of the analysis cycle for the panel on branch `cursor/panel-copy-analysis`.

It places no orders. It sends no Telegram messages. It reads public market data and the copied paper history under `terminal/data/`.

## Run

```bash
PYTHONPATH=method python3 -m panel_method.selfcheck
PYTHONPATH=method python3 method/run_cycle.py
PYTHONPATH=method python3 method/run_backtest.py
```

Order of one cycle: USDT dominance and BTC dominance, BTC context, then each coin. A missing dominance feed blocks new signals.

Each role E00–E25 writes a rule score. A personal opinion, capped at 5 percent and based only on that role's own settled paper book, is logged separately and does not create a signal.

A shown paper signal needs entry, stop, TP1, TP2, and a PNG chart. It stays open until stop, target, timeout, or no-fill. Duplicate live signals are refused.

Backtest output is written to `method/reports/backtest.json`. Kline and dominance caches stay in `method/.cache/` and are not committed.
