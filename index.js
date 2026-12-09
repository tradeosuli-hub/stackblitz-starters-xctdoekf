/**
 * پول ساختن — داشبورد تریدر (روش حمید)
 * فقط تحلیل؛ هیچ سفارشی ثبت نمی‌شود.
 * Bind: 0.0.0.0:$PORT (Render)
 */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { ScanService } from './server/hamid/scanLoop.js';
import { getDominanceSnapshot, engineClockOk, sendWindowOk } from './server/hamid/dominance.js';
import { getKlines, getTickerPrice } from './server/market/klines.js';
import { DEFAULT_SYMBOLS } from './server/hamid/constants.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

app.use(cors());
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

const scanner = new ScanService();
const SCAN_MS = Number(process.env.SCAN_INTERVAL_MS || 180_000);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'online',
    app: 'pul-sakhtan-trader',
    version: '5.0.0-hamid',
    analysisOnly: true,
    engineClockOk: engineClockOk(),
    sendWindowOk: sendWindowOk(),
    lastScan: scanner.lastScan,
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
      'PORT', 'HOST', 'SCAN_SYMBOLS', 'SCAN_INTERVAL_MS',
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
  res.sendFile(join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Trader app on http://${HOST}:${PORT}`);
  // اسکن اولیه با force تا در هر ساعتی UI پر شود؛ ساعت تهران در پاسخ مشخص است
  scanner.runScan({ force: true }).catch((e) => console.error('initial scan', e.message));
  setInterval(() => {
    scanner.runScan({ force: process.env.IGNORE_TEHRAN_CLOCK === '1' }).catch(() => {});
  }, SCAN_MS);
});
