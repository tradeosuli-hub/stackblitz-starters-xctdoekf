/**
 * Macro context: Yahoo DXY + Alternative.me Fear & Greed.
 * DXY is computed for display; method scoring still does not count it (since 10 Dec).
 */

import { secureGetJson } from '../runtime/httpClient.js';
import { finiteNumber } from '../runtime/validate.js';
import { markSource } from '../runtime/sourceHealth.js';

export const macroAgent = {
  id: 'macro',
  group: 'context',
  role: 'macro',
  contextOnly: true,
  async run({ signal }) {
    const out = {
      ok: false,
      contextOnly: true,
      dxy: null,
      dxyChange: null,
      fearGreed: null,
      errors: []
    };

    try {
      const chart = await secureGetJson(
        'https://query1.finance.yahoo.com/v8/finance/chart/DX-Y.NYB?interval=1h&range=5d',
        { signal, timeoutMs: 8000 }
      );
      const closes = (chart?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || []).filter((n) => Number.isFinite(n));
      const last = finiteNumber(chart?.chart?.result?.[0]?.meta?.regularMarketPrice ?? closes.at(-1), { min: 50, max: 200 });
      const prev = closes.length >= 6 ? closes[closes.length - 6] : closes[0];
      out.dxy = last;
      out.dxyChange = last != null && Number.isFinite(prev) ? Number((last - prev).toFixed(3)) : null;
      markSource('dxy', {
        mode: last != null ? 'live' : 'blocked',
        label: last != null ? 'LIVE' : 'BLOCKED',
        ok: last != null,
        lastOkAt: last != null ? new Date().toISOString() : null,
        detail: last != null ? `DXY=${last}` : 'no dxy'
      });
    } catch (e) {
      out.errors.push(`dxy:${e.message}`);
      markSource('dxy', { mode: 'blocked', label: 'BLOCKED', ok: false, lastError: e.message });
    }

    try {
      const fng = await secureGetJson('https://api.alternative.me/fng/?limit=2', { signal, timeoutMs: 8000 });
      const row = fng?.data?.[0];
      const value = finiteNumber(row?.value, { min: 0, max: 100 });
      out.fearGreed = value == null ? null : {
        value,
        classification: String(row.value_classification || '').slice(0, 40),
        timestamp: row.timestamp || null
      };
      markSource('fear_greed', {
        mode: value != null ? 'live' : 'blocked',
        label: value != null ? 'LIVE' : 'BLOCKED',
        ok: value != null,
        lastOkAt: value != null ? new Date().toISOString() : null,
        detail: value != null ? `${value} ${out.fearGreed.classification}` : 'no fng'
      });
    } catch (e) {
      out.errors.push(`fng:${e.message}`);
      markSource('fear_greed', { mode: 'blocked', label: 'BLOCKED', ok: false, lastError: e.message });
    }

    out.ok = out.dxy != null || out.fearGreed != null;
    return out;
  }
};
