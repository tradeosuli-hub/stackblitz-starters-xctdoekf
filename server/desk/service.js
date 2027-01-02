/**
 * Paper desk cycle. One unique current signal, or the gate holding it.
 * Analysis only. No orders. No Telegram.
 */

import { DEFAULT_SYMBOLS } from '../hamid/constants.js';
import { parseSymbol } from '../runtime/validate.js';
import { closedCandles, toCandles, trend } from './structure.js';
import { dominanceAgrees, readSetup } from './setups.js';
import {
  fetchBitunixKlines,
  fetchBitunixTicker,
  loadBasketDominance,
  tfMs
} from './feeds.js';
import { FAIR_BACKTEST, settleRow, summarizeJournal } from './paper.js';

const SCAN_MS = Number(process.env.DESK_SCAN_MS || 90_000);

function symbols() {
  const raw = process.env.SCAN_SYMBOLS || '';
  const list = !raw.trim() ? DEFAULT_SYMBOLS : raw.split(',').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const s of list) {
    try {
      out.push(parseSymbol(s));
    } catch {
      /* skip */
    }
  }
  return out.length ? out : DEFAULT_SYMBOLS;
}

function opinion(rows) {
  const settled = rows.filter((r) => r.status === 'settled' && Number.isFinite(r.netR));
  if (settled.length < 30) {
    return { value: 0, reason: 'کمتر از ۳۰ تسویهٔ خود نقش', n: settled.length };
  }
  const mean = settled.reduce((s, r) => s + r.netR, 0) / settled.length;
  const raw = mean * 0.05;
  const value = Math.max(-0.05, Math.min(0.05, raw));
  return { value, reason: 'میانگین R خالص نقش، سقف ۵٪', n: settled.length };
}

function card(id, title, checked, status, detail, label, op) {
  return {
    id,
    title,
    checked,
    status,
    detail,
    label,
    opinion: op.value,
    opinionReason: op.reason,
    opinionN: op.n
  };
}

export class DeskService {
  constructor() {
    this.reads = [];
    this.bySymbol = new Map();
    this.dominance = null;
    this.btc = null;
    this.signal = null;
    this.gate = { id: 'warming', fa: 'میز در حال خواندن فیدهاست' };
    this.journal = [];
    this.lastScan = null;
    this.errors = [];
    this.symbolErrors = new Map();
    this.running = false;
    this.timer = null;
    this.feed = { bitunix: 'unavailable', basket: 'unavailable' };
  }

  start() {
    if (this.timer) return;
    this.refresh().catch((e) => this.errors.push(e.message));
    this.timer = setInterval(() => {
      this.refresh().catch((e) => this.errors.push(String(e.message || e)));
    }, SCAN_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async loadSymbol(symbol) {
    const [h4, h1, m15, ticker] = await Promise.all([
      fetchBitunixKlines(symbol, '4h', 210),
      fetchBitunixKlines(symbol, '1h', 210),
      fetchBitunixKlines(symbol, '15m', 80),
      fetchBitunixTicker(symbol).catch(() => null)
    ]);
    const now = Date.now();
    const c4h = closedCandles(toCandles(h4.klines), tfMs('4h'), now);
    const c1h = closedCandles(toCandles(h1.klines), tfMs('1h'), now);
    const c15 = closedCandles(toCandles(m15.klines), tfMs('15m'), now);
    const read = readSetup(symbol, c4h, c1h, c15);
    if (read.trend4h === 'unknown' && c4h.length >= 8) read.trend4h = trend(c4h);
    const pack = {
      symbol,
      label: 'LIVE',
      source: 'bitunix_futures',
      price: ticker?.price ?? c15[c15.length - 1]?.c ?? null,
      priceLabel: ticker ? 'LIVE' : (c15.length ? 'LIVE' : 'unavailable'),
      candles15: m15.klines,
      closed15: c15,
      read
    };
    this.bySymbol.set(symbol, pack);
    this.symbolErrors.delete(symbol);
    return pack;
  }

  settleOpen() {
    for (const row of this.journal) {
      if (row.status !== 'shown') continue;
      const pack = this.bySymbol.get(row.symbol);
      if (!pack) continue;
      const result = settleRow(row, pack.closed15);
      Object.assign(row, result);
      if (result.status !== 'shown') row.settledAt = new Date().toISOString();
    }
  }

  pickSignal(dominance, btcTrend) {
    if (!dominance || dominance.status === 'unavailable' || dominance.usdtD == null || dominance.btcD == null) {
      return { signal: null, gate: { id: 'dominance_unavailable', fa: 'دامیننس PROXY در دسترس نیست' } };
    }
    if (!dominance.ok) {
      const why = dominance.reason ? ` — ${dominance.reason}` : '';
      return {
        signal: null,
        gate: { id: 'dominance_regime', fa: `رژیم دامیننس ${dominance.regime} سیگنال را نگه داشته${why}` }
      };
    }
    if (!btcTrend || btcTrend === 'unknown') {
      return { signal: null, gate: { id: 'btc_unavailable', fa: 'جهت ۴ ساعته بیت‌کوین از Bitunix در دسترس نیست' } };
    }

    const open = this.journal.find((r) => r.status === 'shown');
    if (open) {
      return {
        signal: open,
        gate: null
      };
    }

    const ready = [];
    const holds = [];
    for (const pack of this.bySymbol.values()) {
      const read = pack.read;
      if (!read?.setup) {
        holds.push({ symbol: pack.symbol, gate: read?.gate || 'no_setup', fa: read?.gateFa || 'ستاپ نیست' });
        continue;
      }
      if (!dominanceAgrees(read.setup.dir, pack.symbol, dominance.regime)) {
        holds.push({ symbol: pack.symbol, gate: 'dominance_disagree', fa: 'جهت با رژیم USDT.D هم‌خوان نیست' });
        continue;
      }
      if (pack.symbol !== 'BTCUSDT') {
        if (read.setup.dir === 'LONG' && btcTrend === 'down') {
          holds.push({ symbol: pack.symbol, gate: 'btc_4h', fa: 'جهت ۴ ساعته بیت‌کوین خلاف لانگ است' });
          continue;
        }
        if (read.setup.dir === 'SHORT' && btcTrend === 'up') {
          holds.push({ symbol: pack.symbol, gate: 'btc_4h', fa: 'جهت ۴ ساعته بیت‌کوین خلاف شورت است' });
          continue;
        }
      }
      if (read.setup.waiting) {
        holds.push({ symbol: pack.symbol, gate: 'second_pullback', fa: 'منتظر پولبک دوم ۱۵ دقیقه', setup: read.setup });
        continue;
      }
      if (read.setup.feeRejected) {
        holds.push({ symbol: pack.symbol, gate: 'fee_gate', fa: 'دروازه کارمزد', setup: read.setup });
        continue;
      }
      ready.push({ pack, setup: read.setup });
    }

    if (!ready.length) {
      const priority = ['second_pullback', 'fee_gate', 'dominance_disagree', 'btc_4h', 'no_level', 'no_block', 'range_4h', 'short_history'];
      holds.sort((a, b) => priority.indexOf(a.gate) - priority.indexOf(b.gate));
      const top = holds[0];
      return {
        signal: null,
        gate: top
          ? { id: top.gate, fa: top.fa, symbol: top.symbol }
          : { id: 'no_setup', fa: 'ستاپ یکتایی برای نمایش نیست' },
        holds
      };
    }

    ready.sort((a, b) => b.setup.touches - a.setup.touches || b.setup.impulse - a.setup.impulse);
    const chosen = ready[0];
    const shownBar = chosen.pack.closed15[chosen.pack.closed15.length - 1].t;
    const row = {
      id: `P-${chosen.pack.symbol}-${shownBar}`,
      symbol: chosen.pack.symbol,
      dir: chosen.setup.dir,
      entry: chosen.setup.entry,
      stop: chosen.setup.stop,
      tp1: chosen.setup.tp1,
      tp2: chosen.setup.tp2,
      block: chosen.setup.block,
      level: chosen.setup.level,
      touches: chosen.setup.touches,
      costInR: chosen.setup.costInR,
      shownBar,
      shownAt: new Date().toISOString(),
      status: 'shown',
      label: 'DEMO',
      paper: true
    };
    const dup = this.journal.find((r) => r.symbol === row.symbol && r.dir === row.dir && Date.now() - Date.parse(r.shownAt) < 12 * 3600_000);
    if (dup) {
      return {
        signal: dup.status === 'shown' ? dup : null,
        gate: dup.status === 'shown' ? null : { id: 'duplicate', fa: 'همین نماد و جهت در ۱۲ ساعت گذشته یک بار دیده شده', symbol: row.symbol }
      };
    }
    this.journal.unshift(row);
    return { signal: row, gate: null };
  }

  agents(selected) {
    const op = opinion(this.journal);
    const dom = this.dominance;
    const pack = this.bySymbol.get(selected) || null;
    const read = pack?.read || null;
    const feedError = this.symbolErrors.get(selected) || 'کندل Bitunix نماد انتخابی نیامد';
    const checked = Boolean(pack && read);
    const why = read?.gateFa || 'ستاپ این نماد ساخته نشد';
    const btcOk = this.btc?.trend4h && this.btc.trend4h !== 'unknown';
    return [
      card('usdt', 'USDT.D', 'سهم تتر از سبد مارکت‌کپ CoinGecko، سپس سری ساعتی', dom?.usdtD == null ? 'unavailable' : (dom.regime === 'INSUFFICIENT' ? 'fail' : 'pass'), dom?.usdtD == null ? (dom?.reason || 'unavailable') : `${dom.usdtD.toFixed(3)} · ${dom.regime || 'INSUFFICIENT'} · ${dom.bars1h || 0} کندل ۱س`, 'PROXY', op),
      card('btcd', 'BTC.D', 'سهم بیت‌کوین از همان سبد، بعد از USDT.D', dom?.btcD == null ? 'unavailable' : (dom.btc1hDir ? 'pass' : 'fail'), dom?.btcD == null ? (dom?.reason || 'unavailable') : `${dom.btcD.toFixed(3)} · ۱س ${dom.btc1hDir || 'unavailable'}`, 'PROXY', op),
      card('cryptocap', 'CRYPTOCAP', 'سری TradingView CRYPTOCAP', 'unavailable', 'فید عمومی CRYPTOCAP در این مسیر نیست', 'unavailable', op),
      card('btc4h', 'BTC 4H', 'جهت ۴ ساعته بیت‌کوین از کندل Bitunix', btcOk ? 'pass' : 'unavailable', btcOk ? this.btc.trend4h : 'unavailable', 'LIVE', op),
      card('feed', 'Bitunix', 'کندل عمومی فیوچرز نماد انتخابی', checked ? 'pass' : 'unavailable', checked ? `${pack.symbol} LIVE · ${pack.closed15.length} کندل ۱۵د` : feedError, 'LIVE', op),
      card('trend', '4H coin', 'جهت ۴ ساعته نماد انتخابی', !checked || read.trend4h === 'unknown' ? 'unavailable' : (read.trend4h === 'range' ? 'fail' : 'pass'), checked ? `${selected} · ${read.trend4h}` : feedError, 'LIVE', op),
      card('block', '1H OB', 'اوردر بلاک ۱ ساعته معتبر', !checked ? 'unavailable' : (read.blocks > 0 ? 'pass' : 'fail'), checked ? `${selected} · ${read.blocks} block` : feedError, 'LIVE', op),
      card('level', 'Level', 'سطح معتبر با واکنش ۶ کندل و ۳ برابر تلورانس', !checked ? 'unavailable' : (read.setup?.level != null ? 'pass' : 'fail'), !checked ? feedError : (read.setup?.level != null ? `${selected} · ${read.setup.level}` : `${selected} · ${why}`), 'LIVE', op),
      card('pullback', '15m pullback', 'پولبک دوم ۱۵ دقیقه', !checked ? 'unavailable' : (read.setup && !read.setup.waiting ? 'pass' : 'fail'), !checked ? feedError : (read.setup ? `${selected} · ${read.setup.touches} touch` : `${selected} · ${why}`), 'LIVE', op),
      card('fee', 'Fee gate', 'رد اگر cost_in_r با کارمزد ۰٫۱۵٪ دست‌کم ۰٫۲۵R باشد', !checked ? 'unavailable' : (!read.setup ? 'fail' : (read.setup.feeRejected ? 'fail' : 'pass')), !checked ? feedError : (read.setup ? `${selected} · ${read.setup.costInR.toFixed(3)}R` : `${selected} · ${why}`), 'LIVE', op)
    ];
  }

  snapshot(symbol) {
    const selected = symbol || 'BTCUSDT';
    const pack = this.bySymbol.get(selected) || null;
    const read = pack?.read || null;
    const overlay = read?.setup
      ? {
          low: read.setup.block.low,
          high: read.setup.block.high,
          entry: read.setup.entry,
          stop: read.setup.stop,
          tp1: read.setup.tp1,
          tp2: read.setup.tp2,
          dir: read.setup.dir,
          waiting: read.setup.waiting
        }
      : null;
    return {
      analysisOnly: true,
      orderPlacement: false,
      telegram: false,
      paperOnly: true,
      profitClaim: false,
      lastScan: this.lastScan,
      selected,
      symbols: symbols(),
      dominance: this.dominance || {
        ok: false,
        label: 'PROXY',
        status: 'unavailable',
        usdtD: null,
        btcD: null,
        regime: 'INSUFFICIENT',
        cryptocap: 'unavailable',
        note: 'CoinGecko basket, not TradingView CRYPTOCAP'
      },
      btc: this.btc || { trend4h: null, label: 'LIVE', status: 'unavailable', source: 'bitunix_futures' },
      signal: this.signal,
      gate: this.gate,
      chart: pack
        ? {
            symbol: pack.symbol,
            label: pack.label,
            source: pack.source,
            price: pack.price,
            priceLabel: pack.priceLabel,
            interval: '15m',
            candles: pack.candles15,
            overlay,
            trend4h: read?.trend4h || null,
            gateFa: read?.gateFa || null
          }
        : {
            symbol: selected,
            label: 'unavailable',
            source: 'bitunix_futures',
            price: null,
            candles: [],
            overlay: null,
            status: 'unavailable',
            reason: this.symbolErrors.get(selected) || 'کندل Bitunix نماد انتخابی نیامد'
          },
      agents: this.agents(selected),
      journal: {
        live: summarizeJournal(this.journal),
        rows: this.journal.slice(0, 12),
        fairBacktest: FAIR_BACKTEST
      },
      feeds: this.feed,
      errors: this.errors.slice(-6)
    };
  }

  async refresh() {
    if (this.running) return this.snapshot('BTCUSDT');
    this.running = true;
    this.errors = [];
    try {
      try {
        this.dominance = await loadBasketDominance();
        if (this.dominance?.usdtD == null) {
          await new Promise((r) => setTimeout(r, 12000));
          this.dominance = await loadBasketDominance();
        }
        this.feed.basket = this.dominance?.usdtD == null ? 'unavailable' : 'PROXY';
      } catch (e) {
        this.dominance = {
          ok: false,
          label: 'PROXY',
          status: 'unavailable',
          usdtD: null,
          btcD: null,
          regime: 'INSUFFICIENT',
          reason: e.message,
          cryptocap: 'unavailable',
          note: 'CoinGecko basket, not TradingView CRYPTOCAP'
        };
        this.feed.basket = 'unavailable';
      }

      try {
        const btc = await this.loadSymbol('BTCUSDT');
        this.btc = {
          trend4h: btc.read.trend4h,
          label: 'LIVE',
          status: btc.read.trend4h === 'unknown' ? 'unavailable' : 'live',
          source: 'bitunix_futures',
          price: btc.price
        };
        this.feed.bitunix = 'LIVE';
      } catch (e) {
        this.btc = { trend4h: null, label: 'LIVE', status: 'unavailable', source: 'bitunix_futures', reason: e.message };
        this.feed.bitunix = 'unavailable';
        this.symbolErrors.set('BTCUSDT', e.message);
        this.errors.push(`BTCUSDT: ${e.message}`);
      }

      for (const symbol of symbols()) {
        if (symbol === 'BTCUSDT' && this.bySymbol.has('BTCUSDT')) continue;
        try {
          await this.loadSymbol(symbol);
          this.feed.bitunix = 'LIVE';
        } catch (e) {
          this.symbolErrors.set(symbol, e.message);
          this.errors.push(`${symbol}: ${e.message}`);
        }
        await new Promise((r) => setTimeout(r, 180));
      }
      for (const symbol of symbols()) {
        if (this.bySymbol.has(symbol)) continue;
        try {
          await this.loadSymbol(symbol);
        } catch (e) {
          this.symbolErrors.set(symbol, e.message);
          this.errors.push(`${symbol} retry: ${e.message}`);
        }
      }

      this.settleOpen();
      const picked = this.pickSignal(this.dominance, this.btc?.trend4h);
      this.signal = picked.signal;
      this.gate = picked.gate;
      this.lastScan = new Date().toISOString();
    } finally {
      this.running = false;
    }
    return this.snapshot('BTCUSDT');
  }

  async ensureSymbol(symbol) {
    if (!this.bySymbol.has(symbol)) {
      try {
        await this.loadSymbol(symbol);
      } catch (e) {
        this.symbolErrors.set(symbol, e.message);
        this.errors.push(`${symbol}: ${e.message}`);
      }
    }
    return this.snapshot(symbol);
  }
}

export const desk = new DeskService();
