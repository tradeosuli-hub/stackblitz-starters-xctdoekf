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

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '..');

export const APP_VERSION = '5.1.0-desktop';

export function createApp() {
  const app = express();
  const scanner = new ScanService();
  const SCAN_MS = Number(process.env.SCAN_INTERVAL_MS || 180_000);

  app.use(cors());
  app.use(express.json());
  app.use(express.static(join(ROOT, 'public')));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'online',
      app: 'pul-sakhtan-trader',
      version: APP_VERSION,
      analysisOnly: true,
      engineClockOk: engineClockOk(),
      sendWindowOk: sendWindowOk(),
      lastScan: scanner.lastScan,
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/meta', (_req, res) => {
    res.json({
      method: 'Hamid dominance-first SMC',
      disclaimer: 'خروجی مدل/ایجنت است؛ تضمین سود نیست. فقط تحلیل — بدون اجرای سفارش.',
      liveVsDemo: {
        candles: 'LIVE public Binance futures (Bitunix fallback) unless MARKET_DATA_MODE=demo',
        dominance: 'LIVE PROXY via CoinGecko BTC.D, or DEMO if DOMINANCE_MODE=demo / feed fail',
        execution: 'never — paper journal only'
      },
      symbols: (process.env.SCAN_SYMBOLS || DEFAULT_SYMBOLS.join(',')).split(','),
      env: [
        'PORT', 'HOST', 'SCAN_INTERVAL_MS', 'SCAN_SYMBOLS',
        'MARKET_DATA_MODE=auto|live|demo',
        'DOMINANCE_MODE=auto|live|demo',
        'IGNORE_TEHRAN_CLOCK=1'
      ]
    });
  });

  app.get('/api/dominance', async (req, res) => {
    try {
      const prefer = req.query.mode || process.env.DOMINANCE_MODE || 'auto';
      const snap = await getDominanceSnapshot(prefer);
      res.json(snap);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get('/api/scan', async (req, res) => {
    try {
      const force = req.query.force === '1';
      const state = await scanner.runScan({ force });
      res.json(state);
    } catch (e) {
      res.status(500).json({ error: e.message });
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
    const { id, note } = req.body || {};
    if (!id) return res.status(400).json({ error: 'id الزامی است' });
    const entry = scanner.approve(id, note || '');
    if (!entry) return res.status(404).json({ error: 'سیگنال پیدا نشد' });
    res.json({ ok: true, entry, note: 'فقط ژورنال کاغذی — سفارشی ارسال نشد' });
  });

  app.get('/api/journal', (_req, res) => {
    res.json({ journal: scanner.journal });
  });

  app.get('/api/market/:symbol', async (req, res) => {
    try {
      const symbol = req.params.symbol.toUpperCase();
      const interval = req.query.interval || '15m';
      const [kl, px] = await Promise.all([
        getKlines(symbol, interval, Number(req.query.limit) || 100),
        getTickerPrice(symbol)
      ]);
      res.json({ symbol, ...kl, ticker: px });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get('*', (_req, res) => {
    res.sendFile(join(ROOT, 'public', 'index.html'));
  });

  return { app, scanner, SCAN_MS };
}

/**
 * Start HTTP server. Returns { server, port, host, scanner }.
 * @param {{ port?: number, host?: string }} opts
 */
export async function startServer(opts = {}) {
  const { app, scanner, SCAN_MS } = createApp();
  // Allow port 0 (ephemeral) for desktop — do not coalesce 0 → 3000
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

  scanner.runScan({ force: true }).catch((e) => console.error('initial scan', e.message));
  const timer = setInterval(() => {
    scanner.runScan({ force: process.env.IGNORE_TEHRAN_CLOCK === '1' }).catch(() => {});
  }, SCAN_MS);
  if (typeof timer.unref === 'function') timer.unref();

  server._scanTimer = timer;
  return { server, port: boundPort, host: HOST, scanner, SCAN_MS };
}
