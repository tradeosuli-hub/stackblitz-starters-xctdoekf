"""Allowlisted public HTTPS fetches. Fail closed. No secrets."""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

ALLOWED_HOSTS = {
    "api.coingecko.com",
    "fapi.bitunix.com",
    "api.mexc.com",
    "api.alternative.me",
    "nfs.faireconomy.media",
    "www.okx.com",
    "api.bitget.com",
}

UA = "panel-method-strengthen/1.0 (paper analysis; no orders)"


class SourceError(RuntimeError):
    pass


def fetch_json(url: str, timeout: float = 25.0, retries: int = 3):
    host = urlparse(url).hostname or ""
    if urlparse(url).scheme != "https" or host not in ALLOWED_HOSTS:
        raise SourceError(f"host not allowlisted: {host}")
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                final_host = urlparse(resp.geturl()).hostname or ""
                if final_host not in ALLOWED_HOSTS:
                    raise SourceError(f"redirect left allowlist: {final_host}")
                raw = resp.read()
            return json.loads(raw.decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, SourceError) as exc:
            last = exc
            time.sleep(1.5 * (attempt + 1))
    raise SourceError(f"{url.split('?')[0]} failed: {last}")


def coingecko_global():
    data = fetch_json("https://api.coingecko.com/api/v3/global")
    block = data.get("data") if isinstance(data, dict) else None
    if not isinstance(block, dict):
        raise SourceError("CoinGecko global missing data")
    pct = block.get("market_cap_percentage") or {}
    usdt = pct.get("usdt")
    btc = pct.get("btc")
    if not isinstance(usdt, (int, float)) or not isinstance(btc, (int, float)):
        raise SourceError("CoinGecko global missing dominance percentages")
    return {
        "usdt_d": float(usdt),
        "btc_d": float(btc),
        "updated_at": block.get("updated_at"),
        "source": "CoinGecko /api/v3/global",
        "label": "LIVE PROXY",
        "note": "Not TradingView CRYPTOCAP",
    }


def coingecko_market_caps(coin_id: str, days: int = 90):
    url = (
        "https://api.coingecko.com/api/v3/coins/"
        f"{coin_id}/market_chart?vs_currency=usd&days={int(days)}"
    )
    data = fetch_json(url, timeout=40)
    caps = data.get("market_caps") if isinstance(data, dict) else None
    if not isinstance(caps, list) or len(caps) < 24:
        raise SourceError(f"short market-cap history for {coin_id}")
    out = []
    for row in caps:
        if isinstance(row, list) and len(row) >= 2 and isinstance(row[1], (int, float)) and row[1] > 0:
            out.append((int(row[0]), float(row[1])))
    if len(out) < 24:
        raise SourceError(f"unusable market-cap history for {coin_id}")
    return out


def bitunix_kline_page(symbol: str, interval: str, end_ms: int, limit: int):
    limit = max(1, min(int(limit), 200))
    url = (
        "https://fapi.bitunix.com/api/v1/futures/market/kline?"
        f"symbol={symbol}&interval={interval}&endTime={int(end_ms)}&limit={limit}&type=LAST_PRICE"
    )
    data = fetch_json(url)
    if str(data.get("code")) != "0" or not isinstance(data.get("data"), list):
        raise SourceError(f"Bitunix kline rejected {symbol} {interval}")
    rows = []
    for item in data["data"]:
        try:
            rows.append({
                "t": int(item["time"]),
                "o": float(item["open"]),
                "h": float(item["high"]),
                "l": float(item["low"]),
                "c": float(item["close"]),
                "v": float(item.get("baseVol") or 0),
            })
        except (KeyError, TypeError, ValueError) as exc:
            raise SourceError(f"bad Bitunix candle {symbol}") from exc
    return rows


def mexc_kline_page(symbol: str, interval: str, end_ms: int, limit: int):
    mexc_iv = {"15m": "15m", "1h": "60m", "4h": "4h", "5m": "5m"}.get(interval)
    if not mexc_iv:
        raise SourceError(f"MEXC interval unsupported: {interval}")
    url = (
        "https://api.mexc.com/api/v3/klines?"
        f"symbol={symbol}&interval={mexc_iv}&endTime={int(end_ms)}&limit={min(int(limit), 1000)}"
    )
    data = fetch_json(url)
    if not isinstance(data, list):
        raise SourceError(f"MEXC kline rejected {symbol}")
    rows = []
    for item in data:
        rows.append({
            "t": int(item[0]),
            "o": float(item[1]),
            "h": float(item[2]),
            "l": float(item[3]),
            "c": float(item[4]),
            "v": float(item[5]),
        })
    return rows


def bitunix_tickers():
    data = fetch_json("https://fapi.bitunix.com/api/v1/futures/market/tickers")
    if str(data.get("code")) != "0" or not isinstance(data.get("data"), list):
        raise SourceError("Bitunix tickers unavailable")
    return data["data"]


def fear_greed():
    data = fetch_json("https://api.alternative.me/fng/?limit=2")
    rows = data.get("data") if isinstance(data, dict) else None
    if not rows:
        raise SourceError("fear and greed unavailable")
    return {"value": int(rows[0]["value"]), "label": rows[0].get("value_classification"), "source": "alternative.me", "feed": "LIVE"}


def calendar_week():
    data = fetch_json("https://nfs.faireconomy.media/ff_calendar_thisweek.json")
    if not isinstance(data, list):
        raise SourceError("calendar unavailable")
    return data


def okx_funding(symbol: str):
    base = symbol.replace("USDT", "")
    inst = f"{base}-USDT-SWAP"
    data = fetch_json(f"https://www.okx.com/api/v5/public/funding-rate?instId={inst}")
    rows = data.get("data") if isinstance(data, dict) else None
    if not rows:
        raise SourceError(f"OKX funding unavailable for {symbol}")
    return {"symbol": symbol, "funding": float(rows[0]["fundingRate"]), "source": "OKX", "feed": "LIVE"}
