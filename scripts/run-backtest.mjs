#!/usr/bin/env node
/**
 * CLI: historical Hamid pipeline backtest on public Bitunix/Binance klines.
 *
 * Usage:
 *   npm run backtest
 *   BACKTEST_DAYS=14 BACKTEST_SYMBOLS=BTCUSDT,ETHUSDT,SOLUSDT npm run backtest
 *   node scripts/run-backtest.mjs --days 10 --symbols BTCUSDT,ETHUSDT --out /tmp/bt.json
 */

import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { runBacktest } from '../server/hamid/backtest.js';

function arg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const days = Number(arg('days', process.env.BACKTEST_DAYS || 14));
const symbolsRaw = arg('symbols', process.env.BACKTEST_SYMBOLS || 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT');
const outPath = resolve(arg('out', process.env.BACKTEST_OUT || 'backtest-results.json'));
const dominanceMode = arg('dominance', process.env.BACKTEST_DOMINANCE || 'demo');

console.log('=== Hamid pipeline backtest ===');
console.log(`days=${days} symbols=${symbolsRaw} dominance=${dominanceMode}`);
console.log('(analysis-only — no orders)\n');

const result = await runBacktest({
  days,
  symbols: symbolsRaw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  dominanceMode,
  onProgress: (m) => console.log(`  · ${m}`)
});

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(result, null, 2));

const m = result.metrics;
console.log('\n--- metrics ---');
console.log(`period:   ${m.periodFrom} → ${m.periodTo}`);
console.log(`source:   ${result.meta.dataSource}`);
console.log(`dominance:${result.meta.dominance.label} regime=${result.meta.dominance.regime} score=${result.meta.dominance.domScore} (frozen)`);
console.log(`probes:   ${m.probes}`);
console.log(`signals:  ${m.signals}`);
console.log(`trades:   ${m.trades}  (wins=${m.wins} losses=${m.losses})`);
console.log(`winRate:  ${m.winRate}%`);
console.log(`avg R:    ${m.avgR}  sumR=${m.sumR}`);
console.log(`avg RR:   ${m.avgSignalRR} (signal T1 distance / risk)`);
console.log(`wrote:    ${outPath}`);

if (result.trades.length) {
  console.log('\n--- sample trades (up to 8) ---');
  for (const t of result.trades.slice(0, 8)) {
    console.log(
      `  ${t.symbol} ${t.side} ${t.zoneKind} R=${t.rMultiple} outcome=${t.outcome} rr=${t.rr} bars=${t.barsHeld}`
    );
  }
}

// Non-zero exit only on hard failures (no live data). Sparse signals are OK.
const liveOk = result.perSymbol.some((p) => p.ok && p.source15 && p.source15 !== 'synthetic');
if (!liveOk) {
  console.error('\nFAIL: no live historical klines fetched');
  process.exit(2);
}
console.log('\nPASS: historical backtest completed on live-fetchable klines');
process.exit(0);
