/** قوانین ارسال لایهٔ ۱ — analysis-only ledger classification */

import {
  SEND_HOUR_FIRST,
  SEND_HOUR_LAST,
  MIN_PRE_PASSES,
  RELAY_PROBE_KIND,
  RELAY_ZONE_STATES,
  LONGS_PAPER_ONLY
} from './constants.js';
import { sendWindowOk } from './dominance.js';

export function classifyRecord(rec, now = new Date()) {
  const reasons = [];

  if (!rec.dominance || rec.dominance.mode === 'blocked') {
    reasons.push('dominance_missing_or_blocked');
  }
  if (LONGS_PAPER_ONLY && rec.side === 'LONG') {
    reasons.push('longs_paper_only');
  }
  if (rec.paperOnly) {
    reasons.push(rec.relayReason || 'paper_only');
  }
  if (!sendWindowOk(now)) {
    reasons.push('outside_send_window_10_21_tehran');
  }

  if (rec.kind === 'probe') {
    if (rec.preScore < MIN_PRE_PASSES) reasons.push('pre_score_lt_7');
    if (rec.zoneKind !== RELAY_PROBE_KIND) reasons.push('probe_not_ob15');
    if (!RELAY_ZONE_STATES.has(rec.zoneState)) reasons.push('zone_state_not_fresh_wall');
  }

  let status;
  if (reasons.includes('dominance_missing_or_blocked')) status = 'never_sendable';
  else if (reasons.length) status = 'skipped';
  else status = 'sendable';

  // در این اپ هیچ پیام واقعی ارسال نمی‌شود
  if (status === 'sendable') status = 'paper_sendable';

  return {
    ...rec,
    ledgerStatus: status,
    skipReasons: reasons,
    hourOk: (() => {
      const h = Number(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Tehran', hour: '2-digit', hour12: false
      }).format(now));
      return h >= SEND_HOUR_FIRST && h <= SEND_HOUR_LAST;
    })()
  };
}

export function mergeLedger(existing, incoming) {
  const map = new Map();
  for (const r of existing) map.set(r.id, r);
  for (const r of incoming) map.set(r.id, r);
  return [...map.values()].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}
