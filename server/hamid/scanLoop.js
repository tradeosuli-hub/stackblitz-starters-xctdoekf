import { DEFAULT_SYMBOLS } from './constants.js';
import { getDominanceSnapshot, engineClockOk } from './dominance.js';
import { analyzeSymbol } from './engine.js';
import { classifyRecord, mergeLedger } from './relay.js';
import { getKlines } from '../market/klines.js';
import { parseSymbol } from '../runtime/validate.js';
import { latestContext, latestDominance } from '../agents/hub.js';

function parseSymbols() {
  const raw = process.env.SCAN_SYMBOLS || '';
  const list = (!raw.trim() ? DEFAULT_SYMBOLS : raw.split(',').map((s) => s.trim()).filter(Boolean));
  const out = [];
  for (const s of list) {
    try {
      out.push(parseSymbol(s));
    } catch {
      /* skip invalid */
    }
  }
  return out.length ? out : DEFAULT_SYMBOLS;
}

export class ScanService {
  constructor() {
    this.running = false;
    /** @type {Promise<object>|null} */
    this._inFlight = null;
    this.lastScan = null;
    this.dominance = null;
    this.analyses = [];
    this.ledger = [];
    this.journal = [];
    this.errors = [];
    this.marketModes = new Set();
  }

  snapshot() {
    const watches = [];
    for (const a of this.analyses || []) {
      for (const w of a.watches || []) {
        watches.push({
          ...w,
          id: `${a.symbol}-watch-${w.zoneKind}-${w.edge}`,
          kind: 'watch',
          labelFa: 'زیر نظر (لمس ناحیه)',
          price: a.price,
          market: a.market?.m15,
          modelDisclaimer: 'خروجی مدل/ایجنت — هنوز سیگنال تأیید نیست'
        });
      }
    }
    return {
      lastScan: this.lastScan,
      dominance: this.dominance,
      analyses: this.analyses,
      signals: this.ledger.filter((r) => r.kind === 'signal'),
      probes: this.ledger.filter((r) => r.kind === 'probe'),
      watches,
      ledger: this.ledger.slice(0, 80),
      journal: this.journal,
      marketModes: [...this.marketModes],
      engineClockOk: engineClockOk(),
      errors: this.errors.slice(-10),
      context: latestContext(),
      analysisOnly: true,
      orderPlacement: false
    };
  }

  async scanOne(symbol, dominance) {
    const [m15, h1] = await Promise.all([
      getKlines(symbol, '15m', 200),
      getKlines(symbol, '1h', 200)
    ]);
    this.marketModes.add(m15.mode);
    this.marketModes.add(h1.mode);

    const analysis = analyzeSymbol({
      symbol,
      klines15: m15.klines,
      klines1h: h1.klines,
      dominance
    });
    analysis.market = {
      m15: { source: m15.source, mode: m15.mode, fallbackReason: m15.fallbackReason },
      h1: { source: h1.source, mode: h1.mode, fallbackReason: h1.fallbackReason }
    };
    return analysis;
  }

  async runScan({ force = false } = {}) {
    while (this._inFlight) {
      const snap = await this._inFlight;
      if (!force) return snap || this.snapshot();
    }

    this.running = true;
    const run = this._runScanBody({ force });
    this._inFlight = run;
    try {
      return await run;
    } finally {
      if (this._inFlight === run) this._inFlight = null;
      this.running = false;
    }
  }

  async _runScanBody({ force = false } = {}) {
    this.errors = [];
    this.marketModes = new Set();

    const clockOk = engineClockOk();
    if (!clockOk && !force && process.env.IGNORE_TEHRAN_CLOCK !== '1') {
      this.lastScan = {
        at: new Date().toISOString(),
        skipped: true,
        reason: 'خارج از ساعت موتور تهران (۰۷–۲۲) — برای اجبار: force=1 یا IGNORE_TEHRAN_CLOCK=1'
      };
      return this.snapshot();
    }

    const prefer = process.env.DOMINANCE_MODE || 'auto';
    this.dominance = latestDominance() || await getDominanceSnapshot(prefer);

    if (!this.dominance.ok && !force) {
      this.lastScan = {
        at: new Date().toISOString(),
        skipped: true,
        reason: 'dominance_blocked',
        dominance: this.dominance
      };
      this.analyses = [];
      return this.snapshot();
    }

    const symbols = parseSymbols();
    const analyses = [];
    const fresh = [];

    for (const symbol of symbols) {
      try {
        const a = await this.scanOne(symbol, this.dominance);
        analyses.push(a);
        for (const p of a.probes || []) fresh.push(classifyRecord(p));
        for (const s of a.signals || []) fresh.push(classifyRecord(s));
      } catch (err) {
        this.errors.push({ symbol, message: err.message });
      }
    }

    this.analyses = analyses;
    this.ledger = mergeLedger(this.ledger, fresh).slice(0, 200);
    this.lastScan = {
      at: new Date().toISOString(),
      skipped: false,
      symbols: symbols.length,
      probes: fresh.filter((r) => r.kind === 'probe').length,
      signals: fresh.filter((r) => r.kind === 'signal').length,
      marketModes: [...this.marketModes],
      forced: force || !clockOk
    };
    return this.snapshot();
  }

  approve(id, note = '') {
    const rec = this.ledger.find((r) => r.id === id);
    if (!rec) return null;
    const entry = {
      ...rec,
      status: 'APPROVED',
      approvedAt: new Date().toISOString(),
      note,
      execution: 'paper_journal_only'
    };
    this.journal.unshift(entry);
    this.journal = this.journal.slice(0, 100);
    return entry;
  }
}
