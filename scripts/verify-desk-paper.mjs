/** Paper settlement checks. No network. */

import { settleRow, feeInR } from '../server/desk/paper.js';
import { costInR } from '../server/desk/setups.js';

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

if (!process.exitCode) console.log('PASS desk paper checks');
