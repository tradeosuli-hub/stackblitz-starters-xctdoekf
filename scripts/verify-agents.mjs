#!/usr/bin/env node
/**
 * Fail-closed agent/runtime checks + live source health against an ephemeral server.
 */

import { readFileSync, readdirSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { parseSafeUrl } from '../server/runtime/allowlist.js';
import { parseInterval, parseLimit, parseSymbol, validateKlines } from '../server/runtime/validate.js';
import { redact, secretPresence } from '../server/runtime/secrets.js';
import { startServer } from '../server/bootstrap.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
function pass(name, detail = '') {
  checks.push({ name, ok: true, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}
function fail(name, detail = '') {
  checks.push({ name, ok: false, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

function expectThrow(fn, label) {
  try {
    fn();
    fail(label, 'expected throw');
  } catch {
    pass(label);
  }
}

expectThrow(() => parseSafeUrl('http://api.coingecko.com/api/v3/global'), 'allowlist_https_only');
expectThrow(() => parseSafeUrl('https://127.0.0.1/secret'), 'allowlist_ip_blocked');
expectThrow(() => parseSafeUrl('https://localhost/x'), 'allowlist_localhost_blocked');
expectThrow(() => parseSafeUrl('https://evil.example/x'), 'allowlist_unknown_host');
try {
  parseSafeUrl('https://api.coingecko.com/api/v3/global');
  pass('allowlist_public_ok');
} catch (e) {
  fail('allowlist_public_ok', e.message);
}

expectThrow(() => parseSymbol('../etc/passwd'), 'validate_symbol');
expectThrow(() => parseInterval('2h'), 'validate_interval');
expectThrow(() => parseLimit('9999', { min: 20, max: 200 }), 'validate_limit');
try {
  parseSymbol('btcusdt');
  parseInterval('15m');
  pass('validate_ok');
} catch (e) {
  fail('validate_ok', e.message);
}

try {
  validateKlines([
    { timestamp: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    { timestamp: 2, open: 1.5, high: 2, low: 1, close: 1.2, volume: 11 }
  ]);
  pass('klines_valid');
} catch (e) {
  fail('klines_valid', e.message);
}
expectThrow(() => validateKlines([
  { timestamp: 2, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
  { timestamp: 1, open: 1.5, high: 2, low: 1, close: 1.2, volume: 11 }
]), 'klines_unsorted_rejected');

const red = redact('token=supersecrettokenvalue');
if (red.includes('supersecrettokenvalue')) fail('redact_query', red);
else pass('redact_query');

const presence = secretPresence();
if (Object.values(presence).some((v) => v === true) && !process.env.COINGECKO_API_KEY) {
  // presence may be true if CI injected keys — still must be boolean only
}
if (Object.values(presence).every((v) => typeof v === 'boolean')) pass('secrets_presence_boolean_only');
else fail('secrets_presence_boolean_only');

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
const secretHits = [];
for (const file of walk(root)) {
  if (!/\.(js|mjs|cjs|json|html|md|example)$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  if (/BEGIN (RSA |OPENSSH )?PRIVATE KEY/.test(text)) secretHits.push(file);
  if (/TELEGRAM_BOT_TOKEN\s*=\s*['\"][0-9]{6,}/.test(text)) secretHits.push(file);
}
if (secretHits.length) fail('repo_no_secrets', secretHits.join(','));
else pass('repo_no_secrets');

const bootstrap = readFileSync(join(root, 'server/bootstrap.js'), 'utf8');
if (bootstrap.includes('executionEngine') || /placeOrder|createOrder/.test(bootstrap)) {
  fail('no_order_engine', 'bootstrap references execution');
} else pass('no_order_engine');

process.env.IGNORE_TEHRAN_CLOCK = process.env.IGNORE_TEHRAN_CLOCK || '1';
process.env.SCAN_SYMBOLS = process.env.VERIFY_SYMBOLS || 'BTCUSDT,ETHUSDT';

const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${port}`;

async function get(path) {
  const res = await fetch(`${base}${path}`);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

try {
  const bad = await get('/api/market/NOTACOIN?interval=15m&limit=20');
  if (bad.status === 400) pass('market_rejects_bad_symbol');
  else fail('market_rejects_bad_symbol', String(bad.status));

  const health = await get('/api/health');
  if (health.json.analysisOnly && health.json.orderPlacement === false) pass('health_analysis_only');
  else fail('health_analysis_only', JSON.stringify(health.json).slice(0, 160));

  console.log('waiting for agent hub…');
  let agents = null;
  for (let i = 0; i < 20; i++) {
    const row = await get('/api/agents');
    agents = row.json;
    if (agents.lastRunAt) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (agents?.analysisOnly && agents.orderPlacement === false && agents.lastRunAt) {
    pass('agents_hub', `lastRun=${agents.lastRunAt}`);
  } else fail('agents_hub', JSON.stringify(agents).slice(0, 200));

  const leaked = JSON.stringify(agents || {});
  if (/COINGECKO_API_KEY.:.[A-Za-z0-9]{8,}/.test(leaked) || leaked.includes(process.env.COINGECKO_API_KEY || '___none___')) {
    fail('agents_no_secret_leak');
  } else pass('agents_no_secret_leak');

  const src = await get('/api/sources');
  const ids = (src.json.sources || []).map((s) => s.id);
  if (src.status === 200 && ids.length) pass('sources_endpoint', ids.join(','));
  else fail('sources_endpoint', JSON.stringify(src.json).slice(0, 160));

  const labels = Object.fromEntries((src.json.sources || []).map((s) => [s.id, s.label]));
  if (labels.cryptocap === 'BLOCKED') pass('cryptocap_honest_blocked');
  else fail('cryptocap_honest_blocked', labels.cryptocap || 'missing');

  await get('/api/scan?force=1');
  const src2 = await get('/api/sources');
  const labels2 = Object.fromEntries((src2.json.sources || []).map((s) => [s.id, s.label]));
  const klines = labels2.klines_bitunix === 'LIVE' || labels2.klines === 'LIVE' || labels2.klines === 'DEMO';
  if (klines) pass('klines_labeled', labels2.klines || labels2.klines_bitunix);
  else fail('klines_labeled', JSON.stringify(labels2));

  const ctx = agents?.agents || {};
  if (ctx.news?.contextOnly && ctx.bigmoney?.contextOnly && ctx.macro?.contextOnly) {
    pass('context_agents_isolated');
  } else fail('context_agents_isolated', JSON.stringify(ctx).slice(0, 200));

  const approve = await fetch(`${base}/api/approve-signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: '<script>' })
  });
  if (approve.status === 400) pass('approve_rejects_bad_id');
  else fail('approve_rejects_bad_id', String(approve.status));
} catch (e) {
  fail('exception', e.message);
} finally {
  clearInterval(server._scanTimer);
  if (typeof server._stopAgents === 'function') server._stopAgents();
  await new Promise((r) => server.close(r));
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} agent checks passed`);
if (failed.length) process.exitCode = 1;
else {
  console.log('PASS: agent verification green');
  process.exitCode = 0;
}
console.log('\nJSON_SUMMARY ' + JSON.stringify({ passed: checks.filter((c) => c.ok).length, failed: failed.length, checks }));
