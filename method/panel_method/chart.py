"""Minimal PNG chart: candles, order block, entry, stop, targets. Stdlib only."""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

# 5x7 glyphs for the labels a signal chart must show.
_FONT = {
    " ": ["00000"] * 7,
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
}


def _chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, width: int, height: int, pixels: bytearray):
    raw = bytearray()
    stride = width * 3
    for y in range(height):
        raw.append(0)
        raw.extend(pixels[y * stride:(y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + _chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


class Canvas:
    def __init__(self, w, h, bg=(16, 18, 24)):
        self.w, self.h = w, h
        self.px = bytearray(bg * (w * h))

    def set(self, x, y, color):
        if 0 <= x < self.w and 0 <= y < self.h:
            i = (y * self.w + x) * 3
            self.px[i:i + 3] = bytes(color)

    def hline(self, y, x0, x1, color):
        if x0 > x1:
            x0, x1 = x1, x0
        for x in range(x0, x1 + 1):
            self.set(x, y, color)

    def vline(self, x, y0, y1, color):
        if y0 > y1:
            y0, y1 = y1, y0
        for y in range(y0, y1 + 1):
            self.set(x, y, color)

    def fill_rect(self, x0, y0, x1, y1, color):
        if x0 > x1:
            x0, x1 = x1, x0
        if y0 > y1:
            y0, y1 = y1, y0
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.set(x, y, color)

    def text(self, x, y, s, color):
        cx = x
        for ch in s.upper():
            glyph = _FONT.get(ch, _FONT[" "])
            for gy, row in enumerate(glyph):
                for gx, bit in enumerate(row):
                    if bit == "1":
                        self.set(cx + gx, y + gy, color)
                        self.set(cx + gx + 1, y + gy, color)
            cx += 12


def render_signal_chart(path: Path, candles, signal):
    if len(candles) < 20:
        raise ValueError("chart needs candles")
    w, h = 960, 520
    pad_l, pad_r, pad_t, pad_b = 16, 120, 28, 24
    canvas = Canvas(w, h)
    view = candles[-120:]
    prices = [signal["entry"], signal["sl"], signal["tp1"], signal["tp2"], signal["block"]["low"], signal["block"]["high"]]
    lo = min(min(c["l"] for c in view), min(prices))
    hi = max(max(c["h"] for c in view), max(prices))
    if hi <= lo:
        raise ValueError("flat chart")
    span = hi - lo
    lo -= span * 0.04
    hi += span * 0.04

    def y_of(price):
        return int(pad_t + (hi - price) / (hi - lo) * (h - pad_t - pad_b))

    plot_w = w - pad_l - pad_r
    slot = plot_w / len(view)
    # order block band
    y1, y2 = y_of(signal["block"]["high"]), y_of(signal["block"]["low"])
    canvas.fill_rect(pad_l, y1, w - pad_r, y2, (40, 48, 70))
    for i, c in enumerate(view):
        x = int(pad_l + i * slot + slot / 2)
        color = (46, 184, 122) if c["c"] >= c["o"] else (214, 78, 78)
        canvas.vline(x, y_of(c["h"]), y_of(c["l"]), color)
        top, bot = y_of(max(c["o"], c["c"])), y_of(min(c["o"], c["c"]))
        canvas.fill_rect(x - 2, top, x + 2, max(bot, top + 1), color)

    def level(price, color, label):
        y = y_of(price)
        canvas.hline(y, pad_l, w - pad_r, color)
        canvas.text(w - pad_r + 6, max(2, y - 3), label, color)

    level(signal["entry"], (230, 230, 230), "ENTRY")
    level(signal["sl"], (230, 90, 90), "STOP")
    level(signal["tp1"], (90, 200, 140), "TP1")
    level(signal["tp2"], (70, 160, 220), "TP2")
    title = f"{signal['symbol']} {signal['dir']}"
    canvas.text(pad_l, 8, title, (230, 230, 230))
    write_png(path, w, h, canvas.px)
    if path.stat().st_size < 100:
        raise ValueError("chart write failed")
    return str(path)
