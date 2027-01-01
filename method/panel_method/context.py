"""Public funding and open-interest history. Missing history stays missing."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .sources import SourceError, fetch_json

CACHE = Path(__file__).resolve().parents[1] / ".cache" / "context"


def _inst(symbol: str) -> str:
    if not symbol.endswith("USDT"):
        raise SourceError(f"unsupported symbol {symbol}")
    return symbol[:-4] + "-USDT-SWAP"


def funding_history(symbol: str):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"funding_{symbol}.json"
    if path.exists():
        return json.loads(path.read_text())
    rows = []
    after = None
    for _ in range(8):
        url = f"https://www.okx.com/api/v5/public/funding-rate-history?instId={_inst(symbol)}&limit=100"
        if after:
            url += f"&after={after}"
        data = fetch_json(url)
        page = data.get("data") if isinstance(data, dict) else None
        if not page:
            break
        for item in page:
            rows.append({"t": int(item["fundingTime"]), "rate": float(item["fundingRate"])})
        after = page[-1]["fundingTime"]
        if len(page) < 100:
            break
        time.sleep(0.15)
    rows.sort(key=lambda r: r["t"])
    # unique timestamps
    uniq = []
    seen = set()
    for row in rows:
        if row["t"] in seen:
            continue
        seen.add(row["t"])
        uniq.append(row)
    path.write_text(json.dumps(uniq))
    return uniq


def oi_daily(symbol: str):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"oi_{symbol}.json"
    if path.exists():
        return json.loads(path.read_text())
    url = (
        "https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?"
        f"instId={_inst(symbol)}&period=1D&limit=100"
    )
    data = fetch_json(url)
    page = data.get("data") if isinstance(data, dict) else None
    if not isinstance(page, list):
        raise SourceError(f"OI history unavailable for {symbol}")
    rows = []
    for item in page:
        # [ts, oi, oiCcy, oiUsd]
        rows.append({"t": int(item[0]), "oi": float(item[2])})
    rows.sort(key=lambda r: r["t"])
    path.write_text(json.dumps(rows))
    return rows


def asof(rows, t_ms, key="rate"):
    best = None
    for row in rows:
        if row["t"] <= t_ms:
            best = row
        else:
            break
    if best is None:
        return None
    return best[key]


def oi_change_known(rows, t_ms):
    """Use only a daily point whose day has fully closed before the decision."""
    known = [r for r in rows if r["t"] + 86_400_000 <= t_ms]
    if len(known) < 2 or known[-2]["oi"] <= 0:
        return None
    return known[-1]["oi"] / known[-2]["oi"] - 1.0


def load_context(symbols):
    out = {}
    for symbol in symbols:
        item = {"funding": [], "oi": [], "funding_error": None, "oi_error": None}
        try:
            item["funding"] = funding_history(symbol)
        except (SourceError, KeyError, TypeError, ValueError) as exc:
            item["funding_error"] = str(exc)
        try:
            item["oi"] = oi_daily(symbol)
        except (SourceError, KeyError, TypeError, ValueError, IndexError) as exc:
            item["oi_error"] = str(exc)
        out[symbol] = item
        print(
            f"context {symbol} funding={len(item['funding'])} oi={len(item['oi'])} "
            f"ferr={item['funding_error']} oerr={item['oi_error']}",
            flush=True,
        )
    return out
