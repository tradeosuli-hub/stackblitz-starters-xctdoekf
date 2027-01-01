# Method backtest

Paper only. No live orders. No Telegram send. Not a profit claim.

Full report: the project store document `panel-method-backtest.md`.

Backtest window uses Bitunix candles from 2026-10-03 18:00 Europe/Berlin through 2027-01-01 21:45 Europe/Berlin, after a 200-bar 4H warmup. Dominance is a CoinGecko market-cap basket PROXY, not CRYPTOCAP.

Positive means at least 30 settled trades, mean net R above 0, and sum net R above 0, after a 0.18 percent round-trip fee.

No variant met that definition. See `backtest.json`.

The copied Hamid paper book has 397 unique settled rows, mean R 0.080, max R 1.5006, and zero rows at or above 3R.
