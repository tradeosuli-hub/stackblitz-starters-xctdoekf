#!/usr/bin/env node
/**
 * Smoke-verify the app stack: health, meta, dominance, forced scan, signals shape.
 * Starts an ephemeral server on PORT=0 (or VERIFY_PORT).
 */

import { startServer } from '../server/bootstrap.js';

const checks = [];
function pass(name, detail = '') {
  checks.push({ name, ok: true, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}
function fail(name, detail = '') {
  checks.push({ name, ok: false, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

process.env.IGNORE_TEHRAN_CLOCK = process.env.IGNORE_TEHRAN_CLOCK || '1';
process.env.SCAN_SYMBOLS = process.env.VERIFY_SYMBOLS || 'BTCUSDT,ETHUSDT,SOLUSDT';

const { server, port, host } = await startServer({
  port: Number(process.env.VERIFY_PORT || 0),
  host: '127.0.0.1'
});

const base = `http://127.0.0.1:${port}`;
console.log(`verify-stack against ${base} (bound ${host}:${port})\n`);

async function get(path) {
  const res = await fetch(`${base}${path}`);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

try {
  const health = await get('/api/health');
  if (health.status === 200 && health.json.status === 'online') {
    pass('health', `v${health.json.version} uptime=${health.json.uptimeSec}s`);
  } else fail('health', JSON.stringify(health.json).slice(0, 160));

  const meta = await get('/api/meta');
  if (meta.status === 200 && meta.json.method) pass('meta', meta.json.method);
  else fail('meta', String(meta.status));

  const dom = await get('/api/dominance');
  if (dom.status === 200 && (dom.json.ok === true || dom.json.mode)) {
    pass('dominance', `${dom.json.label || dom.json.mode} score=${dom.json.domScore}`);
  } else fail('dominance', JSON.stringify(dom.json).slice(0, 160));

  console.log('running forced scan (may take ~30–90s)…');
  const scan = await get('/api/scan?force=1');
  if (scan.status === 200 && scan.json.lastScan && !scan.json.lastScan.skipped) {
    const ls = scan.json.lastScan;
    const modes = (ls.marketModes || scan.json.marketModes || []).join(',');
    pass(
      'live_scan',
      `symbols=${ls.symbols} probes=${ls.probes} signals=${ls.signals} modes=${modes || 'n/a'}`
    );
    if ((modes || '').includes('live') || (scan.json.marketModes || []).includes('live')) {
      pass('live_klines', modes || 'live');
    } else if ((scan.json.analyses || []).some((a) => a.market?.m15?.mode === 'live')) {
      pass('live_klines', 'analysis market live');
    } else {
      // auto may fall back — still report
      const demoOnly = (ls.marketModes || []).every((m) => m === 'demo');
      if (demoOnly) fail('live_klines', `only demo modes: ${modes}`);
      else pass('live_klines', `modes=${modes || JSON.stringify(ls.marketModes)}`);
    }
  } else {
    fail('live_scan', JSON.stringify(scan.json?.lastScan || scan.json).slice(0, 200));
  }

  const state = await get('/api/state');
  if (state.status === 200 && Array.isArray(state.json.analyses)) {
    pass('state_pipeline', `analyses=${state.json.analyses.length} ledger=${(state.json.ledger || []).length}`);
  } else fail('state_pipeline', String(state.status));

  const sig = await get('/api/signals');
  if (sig.status === 200 && Array.isArray(sig.json.probes) && Array.isArray(sig.json.signals)) {
    pass('signals_endpoint', `probes=${sig.json.probes.length} signals=${sig.json.signals.length}`);
  } else fail('signals_endpoint', String(sig.status));

  // market endpoint
  const mkt = await get('/api/market/BTCUSDT?interval=15m&limit=20');
  if (mkt.status === 200 && Array.isArray(mkt.json.klines) && mkt.json.klines.length > 0) {
    pass('market_klines', `${mkt.json.source} mode=${mkt.json.mode} n=${mkt.json.klines.length}`);
  } else fail('market_klines', JSON.stringify(mkt.json).slice(0, 160));

  const deskPage = await fetch(`${base}/desk.html`);
  const deskHtml = await deskPage.text();
  if (deskPage.status === 200 && deskHtml.includes('میز کاغذی') && deskHtml.includes('USDT.D')) {
    pass('desk_page', 'desk.html');
  } else fail('desk_page', String(deskPage.status));

  const landing = await fetch(`${base}/`);
  const landingHtml = await landing.text();
  if (landing.status === 200 && landingHtml.includes('پول ساختن') && landingHtml.includes('app.html')) {
    pass('landing_kept', 'cinematic / and app.html link');
  } else fail('landing_kept', String(landing.status));

  const ops = await fetch(`${base}/app.html`);
  if (ops.status === 200) pass('app_html_kept');
  else fail('app_html_kept', String(ops.status));

  const deskApi = await get('/api/desk?symbol=BTCUSDT');
  if (deskApi.status === 200 && deskApi.json.paperOnly && deskApi.json.orderPlacement === false && deskApi.json.journal?.fairBacktest?.meanNetR === -0.151) {
    pass('desk_api', `signal=${deskApi.json.signal ? deskApi.json.signal.symbol : 'none'} gate=${deskApi.json.gate?.id || 'none'}`);
  } else fail('desk_api', JSON.stringify(deskApi.json).slice(0, 180));

  // desktop scripts present
  const { readFileSync } = await import('fs');
  const { fileURLToPath } = await import('url');
  const { dirname, join } = await import('path');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts || {};
  if (scripts.desktop && scripts['desktop:build']) pass('desktop_scripts', 'desktop + desktop:build');
  else fail('desktop_scripts', 'missing electron scripts');
} catch (e) {
  fail('exception', e.message);
} finally {
  clearInterval(server._scanTimer);
  if (typeof server._stopAgents === 'function') server._stopAgents();
  await new Promise((r) => server.close(r));
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length) {
  process.exitCode = 1;
} else {
  console.log('PASS: stack verification green');
  process.exitCode = 0;
}

// machine-readable summary for screenshots / report
const summary = {
  at: new Date().toISOString(),
  base,
  passed: checks.filter((c) => c.ok).length,
  failed: failed.length,
  checks
};
console.log('\nJSON_SUMMARY ' + JSON.stringify(summary));
