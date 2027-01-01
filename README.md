# LIAM terminal copy

This branch is a separate copy of the public panel at https://auraliam18.github.io/.sognal/terminal/.

The original hosted site and the original repository https://github.com/Auraliam18/.sognal were left unmodified. Nothing on this branch was pushed back to that host.

The copied files are the published terminal UI, the chart library it loads, the published snapshot, and the published paper-history pages. The panel is display-only. Live order execution is off.

Serve this folder with a static server so `terminal/index.html` can load `../lightweight-charts.js` and `terminal/data/snapshot.json`.

The `method/` folder on `cursor/panel-method-strengthen` is a paper analysis cycle and backtest. It does not change the copied panel files, place orders, or send Telegram messages.
