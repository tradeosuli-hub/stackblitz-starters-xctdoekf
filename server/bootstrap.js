/**
 * Shared Express bootstrap for web (`npm start`) and Electron desktop.
 * Analysis only — never places orders.
 */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { ScanService } from './hamid/scanLoop.js';
import { getDominanceSnapshot, engineClockOk, sendWindowOk } from './hamid/dominance.js';
import { getKlines, getTickerPrice } from './market/klines.js';
import { DEFAULT_SYMBOLS } from './hamid/constants.js';
import { applyHttpGuards } from './runtime/httpGuard.js';
import { parseInterval, parseLimit, parseMode, parseNote, parseRecordId, parseSymbol } from './runtime/validate.js';
import { startAgentHub, refreshAgents, hubSnapshot, stopAgentHub } from './agents/hub.js';
import { qualitySummary } from './runtime/sourceHealth.js';
import { redact } from './runtime/secrets.js';
import { desk } from './desk/service.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '..');

export const APP_VERSION = '5.3.0-agents';

function corsOptions() {
  const raw = (process.env.CORS_ORIGINS || '').trim();
  if (!raw) return { origin: false };
  const allowed = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return { origin: allowed };
}

export function createApp() {
  const app = express();
  const scanner = new ScanService();
  const SCAN_MS = Number(process.env.SCAN_INTERVAL_MS || 180_000);

  applyHttpGuards(app);
  app.use(cors(corsOptions()));
  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(join(ROOT, 'public')));

  app.get('/api/health', (_req, res) => {
    const hub = hubSnapshot();
    res.json({
      status: 'online',
      app: 'pul-sakhtan-trader',
      version: APP_VERSION,
      analysisOnly: true,
      orderPlacement: false,
      engineClockOk: engineClockOk(),
      sendWindowOk: sendWindowOk(),
      lastScan: scanner.lastScan,
      agentsLastRun: hub.lastRunAt,
      sourceCounts: hub.sources?.counts || {},
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/meta', (_req, res) => {
    res.json({
      method: 'Hamid dominance-first SMC',
      disclaimer: 'خروجی مدل/ایجنت است؛ تضمین سود نیست. فقط تحلیل — بدون اجرای سفارش.',
      liveVsDemo: {
        candles: 'LIVE public Bitunix futures (Binance fallback) unless MARKET_DATA_MODE=demo',
        dominance: 'LIVE PROXY via CoinGecko USDT.D/BTC.D, or optional private feed, or DEMO if feed fail',
        cryptocap: 'BLOCKED without private CRYPTOCAP-compatible feed',
        context: 'news/macro/bigmoney/universe are context-only and never emit signals',
        execution: 'never — paper journal only'
      },
      symbols: (process.env.SCAN_SYMBOLS || DEFAULT_SYMBOLS.join(',')).split(','),
      env: [
        'PORT', 'HOST', 'SCAN_INTERVAL_MS', 'SCAN_SYMBOLS',
        'MARKET_DATA_MODE=auto|live|demo',
        'DOMINANCE_MODE=auto|live|demo',
        'IGNORE_TEHRAN_CLOCK=1',
        'COINGECKO_API_KEY (optional)',
        'USDT_D_FEED_URL + FEED_ALLOW_HOSTS (optional private dominance)'
      ]
    });
  });

  app.get('/api/dominance', async (req, res) => {
    try {
      const prefer = parseMode(req.query.mode || process.env.DOMINANCE_MODE || 'auto');
      const snap = await getDominanceSnapshot(prefer);
      res.json(snap);
    } catch (e) {
      res.status(e.status || 500).json({ error: redact(e.message) });
    }
  });

  app.get('/api/agents', (_req, res) => {
    res.json(hubSnapshot());
  });

  app.get('/api/sources', (_req, res) => {
    res.json(qualitySummary());
  });

  app.post('/api/agents/refresh', async (_req, res) => {
    try {
      const snap = await refreshAgents();
      res.json(snap);
    } catch (e) {
      res.status(500).json({ error: redact(e.message) });
    }
  });

  app.get('/api/scan', async (req, res) => {
    try {
      const force = req.query.force === '1';
      const state = await scanner.runScan({ force });
      res.json(state);
    } catch (e) {
      res.status(500).json({ error: redact(e.message) });
    }
  });

  app.get('/api/state', (_req, res) => {
    res.json(scanner.snapshot());
  });

  app.get('/api/signals', (_req, res) => {
    const s = scanner.snapshot();
    res.json({
      dominance: s.dominance,
      probes: s.probes,
      signals: s.signals,
      ledger: s.ledger,
      lastScan: s.lastScan,
      marketModes: s.marketModes
    });
  });

  app.post('/api/approve-signal', (req, res) => {
    try {
      const id = parseRecordId(req.body?.id);
      const note = parseNote(req.body?.note);
      const entry = scanner.approve(id, note);
      if (!entry) return res.status(404).json({ error: 'سیگنال پیدا نشد' });
      res.json({ ok: true, entry, note: 'فقط ژورنال کاغذی — سفارشی ارسال نشد' });
    } catch (e) {
      res.status(e.status || 400).json({ error: redact(e.message) });
    }
  });

  app.get('/api/journal', (_req, res) => {
    res.json({ journal: scanner.journal });
  });

  app.get('/api/desk', async (req, res) => {
    try {
      const symbol = parseSymbol(req.query.symbol || 'BTCUSDT');
      if (!desk.lastScan && !desk.running) {
        desk.refresh().catch((e) => console.error('desk refresh', redact(e.message)));
      }
      if (!desk.bySymbol.has(symbol) && (desk.lastScan || desk.running)) {
        await desk.ensureSymbol(symbol);
      }
      res.json(desk.snapshot(symbol));
    } catch (e) {
      res.status(e.status || 500).json({ error: redact(e.message) });
    }
  });

  app.get(['/desk', '/desk.html'], (_req, res) => {
    res.sendFile(join(ROOT, 'public', 'desk.html'));
  });

  app.get('/api/market/:symbol', async (req, res) => {
    try {
      const symbol = parseSymbol(req.params.symbol);
      const interval = parseInterval(req.query.interval || '15m');
      const limit = parseLimit(req.query.limit, { min: 20, max: 200, fallback: 100 });
      const [kl, px] = await Promise.all([
        getKlines(symbol, interval, limit),
        getTickerPrice(symbol)
      ]);
      res.json({ symbol, ...kl, ticker: px });
    } catch (e) {
      res.status(e.status || 500).json({ error: redact(e.message) });
    }
  });

  app.get('*', (_req, res) => {
    res.sendFile(join(ROOT, 'public', 'index.html'));
  });

  return { app, scanner, SCAN_MS };
}

export async function startServer(opts = {}) {
  const { app, scanner, SCAN_MS } = createApp();
  const rawPort = opts.port !== undefined ? opts.port : process.env.PORT;
  const PORT = rawPort === undefined || rawPort === '' ? 3000 : Number(rawPort);
  const HOST = opts.host || process.env.HOST || '0.0.0.0';

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(PORT, HOST, () => resolve(s));
    s.on('error', reject);
  });

  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : PORT;

  console.log(`Trader app on http://${HOST}:${boundPort}`);

  startAgentHub();
  desk.start();
  scanner.runScan({ force: true }).catch((e) => console.error('initial scan', redact(e.message)));
  const timer = setInterval(() => {
    scanner.runScan({ force: process.env.IGNORE_TEHRAN_CLOCK === '1' }).catch(() => {});
  }, SCAN_MS);
  if (typeof timer.unref === 'function') timer.unref();

  server._scanTimer = timer;
  server._stopAgents = () => {
    stopAgentHub();
    desk.stop();
  };
  return { server, port: boundPort, host: HOST, scanner, SCAN_MS };
}
