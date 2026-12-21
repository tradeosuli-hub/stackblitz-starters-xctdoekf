/**
 * Per-source quality labels: LIVE | LIVE PROXY | DEMO | BLOCKED | STALE
 */

const sources = new Map();

export function markSource(id, patch) {
  const prev = sources.get(id) || {
    id,
    label: 'BLOCKED',
    mode: 'blocked',
    ok: false,
    stale: false,
    lastOkAt: null,
    lastError: null,
    detail: ''
  };
  const next = {
    ...prev,
    ...patch,
    id,
    updatedAt: new Date().toISOString()
  };
  sources.set(id, next);
  return next;
}

export function sourceSnapshot() {
  return [...sources.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function qualitySummary() {
  const rows = sourceSnapshot();
  const counts = { live: 0, live_proxy: 0, demo: 0, blocked: 0, stale: 0 };
  for (const r of rows) {
    if (r.stale) counts.stale += 1;
    if (r.mode === 'live') counts.live += 1;
    else if (r.mode === 'live_proxy') counts.live_proxy += 1;
    else if (r.mode === 'demo') counts.demo += 1;
    else counts.blocked += 1;
  }
  return { counts, sources: rows };
}
