"""Shown paper signals stay until a final result. Duplicates are refused."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

H12 = 12 * 3_600_000
H3 = 3 * 3_600_000


def signal_id(setup_key, bar_t, entry, sl, tp1):
    raw = f"{setup_key}|{bar_t}|{entry:.8f}|{sl:.8f}|{tp1:.8f}"
    return "S-" + hashlib.sha256(raw.encode()).hexdigest()[:16]


class Ledger:
    def __init__(self, path: Path):
        self.path = path
        self.rows = []
        if path.exists():
            self.rows = json.loads(path.read_text())

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self.rows, indent=2))

    def open_rows(self):
        return [r for r in self.rows if r.get("status") == "shown"]

    def duplicate_reason(self, symbol, direction, timeframe, strategy, now_ms):
        recent = [r for r in self.rows if now_ms - r["shown_at"] <= H12 and r.get("status") in {"shown", "settled"}]
        same = [r for r in recent if r["symbol"] == symbol and r["dir"] == direction and r["tf"] == timeframe and r["strategy"] == strategy]
        if same:
            return "same strategy symbol timeframe direction within 12h"
        any_same = [r for r in recent if r["symbol"] == symbol and r["dir"] == direction and r["tf"] == timeframe and now_ms - r["shown_at"] <= H3]
        if any_same:
            return "same symbol timeframe direction within 3h"
        sym_count = sum(1 for r in recent if r["symbol"] == symbol)
        if sym_count >= 2:
            return "symbol already shown twice in 12h"
        if any(r["symbol"] == symbol and r["status"] == "shown" for r in self.rows):
            return "symbol still has a shown signal awaiting its final result"
        return None

    def show(self, row):
        if not row.get("chart"):
            raise ValueError("signal refused: chart image missing")
        for key in ("entry", "sl", "tp1", "tp2"):
            if row.get(key) is None:
                raise ValueError(f"signal refused: missing {key}")
        self.rows.append(row)
        self.save()
        return row

    def settle_open(self, symbol, bars, now_ms):
        """Update shown signals from closed bars after they were shown. Stop wins a same-bar tie."""
        changed = []
        for row in self.rows:
            if row.get("status") != "shown" or row["symbol"] != symbol:
                continue
            after = [b for b in bars if b["t"] > row["shown_bar"]]
            result = _walk(row, after)
            if result is None:
                continue
            row.update(result)
            row["status"] = "settled"
            row["settled_at"] = now_ms
            changed.append(row)
        if changed:
            self.save()
        return changed


def _walk(row, bars):
    direction = row["dir"]
    entry, sl, tp1, tp2 = row["entry"], row["sl"], row["tp1"], row["tp2"]
    filled = row.get("filled_at")
    risk = abs(entry - sl)
    for bar in bars:
        if filled is None:
            touched = bar["l"] <= entry <= bar["h"]
            if not touched:
                if bar["t"] - row["shown_bar"] > 16 * 900_000:
                    return {"outcome": "no_fill", "R": 0.0, "filled_at": None}
                continue
            filled = bar["t"]
            row["filled_at"] = filled
        # management: full exit at TP1, matching the copied hamid book whose max unique R is about 1.5
        hit_stop = bar["l"] <= sl if direction == "LONG" else bar["h"] >= sl
        hit_tp = bar["h"] >= tp1 if direction == "LONG" else bar["l"] <= tp1
        if hit_stop:
            return {"outcome": "stop", "R": -1.0, "exit": sl, "filled_at": filled}
        if hit_tp:
            return {"outcome": "target", "R": 1.5, "exit": tp1, "filled_at": filled}
        if bar["t"] - filled > 192 * 900_000:
            px = bar["c"]
            raw = (px - entry) / risk if direction == "LONG" else (entry - px) / risk
            return {"outcome": "timeout", "R": raw, "exit": px, "filled_at": filled}
    return None
