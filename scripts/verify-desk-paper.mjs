/** Paper settlement checks. No network. */

import { settleRow, feeInR } from '../server/desk/paper.js';
import { costInR } from '../server/desk/setups.js';
import { regimeFromDominanceSeries } from '../server/desk/feeds.js';

function assert(name, cond, detail = '') {
  if (!cond) {
    console.error('FAIL', name, detail);
    process.exitCode = 1;
  } else {
    console.log('PASS', name, detail);
  }
}

const row = {
  dir: 'LONG',
  entry: 100,
  stop: 98,
  tp1: 103,
  tp2: 105,
  shownBar: 0
};

const sameBar = settleRow(row, [
  { t: 1, o: 100, h: 104, l: 97.5, c: 101 }
]);
assert('same_bar_stop_wins', sameBar.outcome === 'stop' && sameBar.grossR === -1, JSON.stringify(sameBar));

const target = settleRow(row, [
  { t: 1, o: 100, h: 100.2, l: 99.8, c: 100 },
  { t: 2, o: 100, h: 103.2, l: 99.9, c: 103 }
]);
assert('full_exit_tp1', target.outcome === 'target' && target.grossR === 1.5, JSON.stringify(target));
assert('net_below_gross', target.netR < target.grossR, `${target.netR}`);

const fee = feeInR(100, 99, 0.0018);
assert('fee_in_r', Math.abs(fee - 0.18) < 1e-9, String(fee));
assert('fee_gate', costInR(100, 99.5, 0.0015) >= 0.25, String(costInR(100, 99.5, 0.0015)));
assert('fee_gate_wide_stop_passes', costInR(100, 98, 0.0015) < 0.25, String(costInR(100, 98, 0.0015)));

const hour = 3_600_000;
const now = 80 * hour;
function series(usdtAt) {
  return Array.from({ length: 64 }, (_, i) => ({
    t: i * hour,
    usdtD: usdtAt(i),
    btcD: 50
  }));
}
const short = regimeFromDominanceSeries(series(() => 10).slice(0, 20), now);
assert('regime_short_series', short.regime === 'INSUFFICIENT' && short.ok === false, short.reason);

const rising = regimeFromDominanceSeries(series((i) => 10 + i * 0.2), now);
assert('regime_usdt_up_bearish', rising.regime === 'BEARISH' && rising.ok === true, JSON.stringify(rising));

const falling = regimeFromDominanceSeries(series((i) => 20 - i * 0.2), now);
assert('regime_usdt_down_bullish', falling.regime === 'BULLISH' && falling.ok === true, JSON.stringify(falling));

const flat = regimeFromDominanceSeries(series(() => 10.2), now);
assert('regime_flat_range', flat.regime === 'RANGE' && flat.ok === true, JSON.stringify(flat));

if (!process.exitCode) console.log('PASS desk paper checks');
