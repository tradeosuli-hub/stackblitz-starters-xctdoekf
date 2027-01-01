"""Copied paper history. Unique settled rows only. Not a live result."""
from __future__ import annotations

import json
from pathlib import Path

SETTLED_SKIP = {"expired", "no_data", "no_fill", None, ""}

# The ledger has no evidence-role id. Books are the only ownership mark.
ROLE_BOOKS = {
    "E11": ("scan",),
    "E15": ("alarm",),
    "E17": ("hamid",),
    "E18": ("hamid", "scan", "first", "v2"),
    "E20": ("hamid",),
}


def history_root(repo: Path) -> Path:
    return repo / "terminal" / "data"


def load_unique_settled(repo: Path, books=None, closed_before=None):
    root = history_root(repo)
    snap = json.loads((root / "snapshot.json").read_text())
    wanted = None if books is None else set(books)
    rows = []
    for page in snap["ledger"]["pages"]:
        page_books = set(page.get("books") or [])
        if wanted is not None and page_books.isdisjoint(wanted):
            continue
        payload = json.loads((root / page["url"]).read_text())
        for row in payload:
            if wanted is not None and row.get("book") not in wanted:
                continue
            if row.get("evidence") != "unique":
                continue
            if row.get("outcome") in SETTLED_SKIP:
                continue
            if not isinstance(row.get("R"), (int, float)):
                continue
            if closed_before is not None:
                closed = row.get("closed")
                if not isinstance(closed, (int, float)) or closed > closed_before:
                    continue
            rows.append(row)
    return rows


def summarize(rows):
    if not rows:
        return {"n": 0, "mean_r": None, "win_rate": None, "max_r": None, "share_r_ge_3": None, "sum_r": 0.0}
    rs = [float(r["R"]) for r in rows]
    wins = sum(1 for x in rs if x > 0)
    ge3 = sum(1 for x in rs if x >= 3)
    return {
        "n": len(rs),
        "mean_r": sum(rs) / len(rs),
        "win_rate": wins / len(rs),
        "max_r": max(rs),
        "min_r": min(rs),
        "share_r_ge_3": ge3 / len(rs),
        "count_r_ge_3": ge3,
        "sum_r": sum(rs),
    }


def opinion_from_rows(rows, cap=0.05, min_n=30):
    """Personal opinion in [-cap, cap], from this role's own settled mean R only."""
    stats = summarize(rows)
    if stats["n"] < min_n or stats["mean_r"] is None:
        return {
            "opinion": 0.0,
            "capped": False,
            "reason": "fewer than 30 own settled outcomes",
            "stats": stats,
        }
    raw = stats["mean_r"] * cap
    opinion = max(-cap, min(cap, raw))
    return {
        "opinion": opinion,
        "raw": raw,
        "capped": abs(raw) > cap,
        "reason": "own settled mean R, scaled and capped at 5%",
        "stats": stats,
    }


def role_opinions(repo: Path, closed_before=None):
    out = {}
    for i in range(26):
        role = f"E{i:02d}"
        books = ROLE_BOOKS.get(role)
        if not books:
            out[role] = {
                "opinion": 0.0,
                "reason": "no own settled paper book in the copied ledger",
                "books": [],
                "stats": summarize([]),
            }
            continue
        rows = load_unique_settled(repo, books=books, closed_before=closed_before)
        item = opinion_from_rows(rows)
        item["books"] = list(books)
        out[role] = item
    return out
