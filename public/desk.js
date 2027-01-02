const initialSymbol = new URLSearchParams(location.search).get('symbol');
const state = { symbol: (initialSymbol || 'BTCUSDT').toUpperCase(), chart: null, series: null, lines: [], data: null };

function fmt(n, d = 2) {
  if (n == null || !Number.isFinite(Number(n))) return 'unavailable';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function ensureChart() {
  if (state.chart) return;
  const el = document.getElementById('chart');
  state.chart = LightweightCharts.createChart(el, {
    layout: { background: { color: '#0b1220' }, textColor: '#c5d2e0' },
    grid: { vertLines: { color: 'rgba(255,255,255,.04)' }, horzLines: { color: 'rgba(255,255,255,.04)' } },
    rightPriceScale: { borderColor: 'rgba(255,255,255,.08)' },
    timeScale: { borderColor: 'rgba(255,255,255,.08)', timeVisible: true },
    crosshair: { mode: 0 }
  });
  state.series = state.chart.addCandlestickSeries({
    upColor: '#7fbf8a', downColor: '#d36b76', borderVisible: false,
    wickUpColor: '#7fbf8a', wickDownColor: '#d36b76'
  });
  const resize = () => {
    state.chart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
    drawOverlay(state.data);
  };
  new ResizeObserver(resize).observe(el);
  resize();
}

function clearLines() {
  for (const line of state.lines) state.series.removePriceLine(line);
  state.lines = [];
}

function addLine(price, color, title) {
  if (!Number.isFinite(price)) return;
  state.lines.push(state.series.createPriceLine({
    price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title
  }));
}

function drawOverlay(data) {
  const box = document.getElementById('obBox');
  const overlay = data?.chart?.overlay;
  if (!overlay || !state.series) {
    box.hidden = true;
    return;
  }
  const y1 = state.series.priceToCoordinate(overlay.high);
  const y2 = state.series.priceToCoordinate(overlay.low);
  if (y1 == null || y2 == null) {
    box.hidden = true;
    return;
  }
  const top = Math.min(y1, y2) + 36;
  const height = Math.max(2, Math.abs(y2 - y1));
  box.hidden = false;
  box.style.top = `${top}px`;
  box.style.height = `${height}px`;
  box.style.left = '8px';
  box.style.right = '64px';
}

function renderSignal(data) {
  const body = document.getElementById('signalBody');
  const sig = data.signal;
  if (sig && sig.status === 'shown') {
    body.innerHTML = `
      <div class="lvl"><span>نماد</span><b>${sig.symbol}</b></div>
      <div class="lvl"><span>جهت <span class="pill demo">DEMO</span></span><b>${sig.dir}</b></div>
      <div class="lvl"><span>ورود</span><b>${fmt(sig.entry, 4)}</b></div>
      <div class="lvl"><span>استاپ</span><b>${fmt(sig.stop, 4)}</b></div>
      <div class="lvl"><span>TP1</span><b>${fmt(sig.tp1, 4)}</b></div>
      <div class="lvl"><span>TP2</span><b>${fmt(sig.tp2, 4)}</b></div>
      <p class="note">کاغذی است. سفارشی ارسال نمی‌شود. عدد قیمت از ستاپ LIVE است و برچسب اجرا DEMO می‌ماند.</p>`;
    return;
  }
  const gate = data.gate || { fa: 'سیگنالی نیست' };
  body.innerHTML = `
    <div class="gate">${gate.fa || 'سیگنالی نیست'}</div>
    <p class="note">${gate.symbol ? 'نماد دروازه: ' + gate.symbol : 'سیگنال یکتای جاری وجود ندارد.'}</p>
    <p class="note">تا وقتی دروازه باز نشود، سیگنال تکراری نشان داده نمی‌شود.</p>`;
}

function renderAgents(agents) {
  const rail = document.getElementById('rail');
  rail.innerHTML = (agents || []).map((a) => `
    <article class="card">
      <div class="t">${a.title} <span class="pill ${a.label === 'LIVE' ? 'live' : a.label === 'PROXY' ? 'proxy' : a.label === 'DEMO' ? 'demo' : 'bad'}">${a.label}</span></div>
      <div class="note">${a.checked}</div>
      <div class="st ${a.status}">${a.status}</div>
      <div class="note">${a.detail || ''}</div>
      <div class="op">نظر شخصی ۵٪: ${fmt(a.opinion, 3)} — ${a.opinionReason}</div>
    </article>`).join('');
}

function renderJournal(journal) {
  const live = journal?.live || {};
  const fair = journal?.fairBacktest || {};
  const useLive = live.settled > 0;
  const src = useLive ? live : fair;
  setText('jLabel', useLive ? 'DEMO' : 'DEMO');
  setText('grossWin', src.grossWinPct == null ? 'unavailable' : fmt(src.grossWinPct, 1) + '%');
  setText('trailTarget', `${src.trail ?? '—'} trail / ${src.target ?? '—'} target`);
  setText('netR', src.meanNetR == null ? 'unavailable' : fmt(src.meanNetR, 3));
  setText('grossNote', useLive
    ? `ژورنال کاغذی همین میز · ${live.settled} تسویه`
    : `ژورنال زنده هنوز تسویه ندارد · عدد کنار از بک‌تست منصفانه است`);
  setText('fairNote', fair.note
    ? `بک‌تست DEMO: ${fair.settled} تسویه، برد ناخالص ${fair.grossWinPct}٪، trail ${fair.trail} در برابر target ${fair.target}، میانگین R خالص ${fair.meanNetR} بعد از ۰٫۱۸٪. بیرون‌نمونه ${fair.outOfSampleSettled} تسویه، میانگین خالص ${fair.outOfSampleMeanNetR}. ${fair.note}`
    : '');
}

function renderChart(data) {
  ensureChart();
  const candles = (data.chart?.candles || []).map((k) => ({
    time: Math.floor(Number(k.timestamp) / 1000),
    open: Number(k.open), high: Number(k.high), low: Number(k.low), close: Number(k.close)
  }));
  state.series.setData(candles);
  clearLines();
  const ov = data.chart?.overlay;
  if (ov) {
    addLine(ov.entry, '#d4b35a', 'ورود');
    addLine(ov.stop, '#d36b76', 'استاپ');
    addLine(ov.tp1, '#7fbf8a', 'TP1');
    addLine(ov.tp2, '#8eb4d8', 'TP2');
  }
  state.chart.timeScale().fitContent();
  drawOverlay(data);
  const label = data.chart?.label || 'unavailable';
  const px = data.chart?.price;
  const why = data.chart?.reason ? ` · ${data.chart.reason}` : '';
  setText('chartMeta', `${data.chart?.symbol || state.symbol} · ${label} · ${px == null ? 'قیمت unavailable' : fmt(px, 2)} · کندل ۱۵د${why}`);
}

function fillSymbols(list) {
  const sel = document.getElementById('symbol');
  if (sel.options.length) return;
  for (const s of list || []) {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = s;
    sel.appendChild(opt);
  }
  if ([...sel.options].some((o) => o.value === state.symbol)) sel.value = state.symbol;
  else state.symbol = sel.value || 'BTCUSDT';
}

function render(data) {
  state.data = data;
  fillSymbols(data.symbols);
  const dom = data.dominance || {};
  setText('usdtD', dom.usdtD == null ? 'unavailable' : fmt(dom.usdtD, 3));
  setText('btcD', dom.btcD == null ? 'unavailable' : fmt(dom.btcD, 3));
  const bars = dom.bars1h ? ` · ${dom.bars1h}س` : '';
  setText('regime', `رژیم PROXY: ${dom.regime || 'unavailable'}${bars} · CRYPTOCAP unavailable`);
  const btc = data.btc || {};
  setText('btc4h', btc.status === 'unavailable' || !btc.trend4h ? 'unavailable' : btc.trend4h);
  const feed = document.getElementById('feedPill');
  feed.textContent = `Bitunix ${data.feeds?.bitunix || 'unavailable'} · سبد ${data.feeds?.basket || 'unavailable'}`;
  feed.className = 'pill ' + (data.feeds?.bitunix === 'LIVE' ? 'live' : 'bad');
  renderChart(data);
  renderSignal(data);
  renderAgents(data.agents);
  renderJournal(data.journal);
}

async function load() {
  const res = await fetch(`/api/desk?symbol=${encodeURIComponent(state.symbol)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'desk failed');
  render(data);
}

document.getElementById('symbol').addEventListener('change', (e) => {
  state.symbol = e.target.value;
  load().catch((err) => setText('chartMeta', err.message));
});

load().catch((err) => setText('chartMeta', err.message));
setInterval(() => load().catch(() => {}), 12000);
