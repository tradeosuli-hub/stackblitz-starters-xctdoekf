/** ثابت‌های روش حمید — از strategy.py / method_constants (۵ آذر ۱۴۰۵) */

export const TEHRAN = 'Asia/Tehran';

export const ENGINE_HOUR_START = 7;
export const ENGINE_HOUR_END = 22;
export const SEND_HOUR_FIRST = 10;
export const SEND_HOUR_LAST = 21;

export const LOOKBACK_BARS = 4;
export const WATCH_BARS = 8;
export const PROBE_STOP = 0.03;
export const MIN_PRE_PASSES = 7;
export const QUORUM = 6;
export const DOM_AGREE = 0.15;
export const FEE_RT = 0.0018;
export const MAX_STOP = 0.06;
export const MIN_STOP_ATR = 2.0;
export const DISP = 1.5;

export const PARAMS = [
  'dxy', 'trendline', 'dominance', 'ob_channel', 'structure',
  'fvg_ob', 'band_history', 'rsi_div', 'volume', 'news'
];

export const PARAM_FA = {
  dxy: 'شاخص دلار (DXY)',
  trendline: 'قانون خط روند/کانال',
  dominance: 'هم‌خوانی دامیننس',
  ob_channel: 'هم‌راستایی اوردر بلاک با کانال',
  structure: 'شکست ساختار (BOS/CHoCH)',
  fvg_ob: 'هم‌پوشانی FVG با اوردر بلاک',
  band_history: 'سابقهٔ تست ناحیه',
  rsi_div: 'RSI/واگرایی',
  volume: 'حجم',
  news: 'اخبار'
};

export const ZONE_PRIORITY = { ob1h: 4, brk: 3, ob15: 2, sr1h: 1 };
export const ENGINE_PROBE_KINDS = new Set(['ob1h', 'brk', 'ob15']);
export const RELAY_PROBE_KIND = 'ob15';
export const RELAY_ZONE_STATES = new Set(['fresh', 'wall']);

/** لانگ‌ها فقط کاغذی (از ۵ دسامبر ۲۰۲۶) */
export const LONGS_PAPER_ONLY = true;

export const DEFAULT_SYMBOLS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'NEARUSDT', 'AVAXUSDT', 'SUIUSDT', 'ADAUSDT'
];

export const EVIDENCE_HINT = {
  'ENGINE|short|rising': 'شواهد probe مثبت در رژیم صعودی USDT.D',
  'ENGINE|long|falling': 'شواهد منفی — لانگ کاغذی',
  'ENGINE|long|range': 'شواهد منفی — لانگ کاغذی'
};
