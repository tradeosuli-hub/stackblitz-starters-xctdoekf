# پول ساختن — سایت + داشبورد تریدر (روش حمید)

اپ تریدر فارسی برای استفادهٔ روزمره: اسکن نواحی SMC، هشدار probe (۱۰٪)، تأیید ۹۰٪، دروازهٔ **دامیننس اول**، و ژورنال کاغذی.

> **فقط تحلیل.** هیچ سفارشی به صرافی ارسال نمی‌شود. خروجی‌ها مدل/ایجنت هستند — تضمین سود نیست.

## صفحات وب

| مسیر | نقش |
|------|------|
| `/` (`public/index.html`) | لندینگ سینمایی RTL — برند «پول ساختن» + نبض زنده دامیننس/سیگنال |
| `/desk.html` | میز کاغذی یک‌صفحه‌ای: چارت، یک سیگنال یا دروازه، شواهد، ژورنال |
| `/app.html` | داشبورد عملیاتی قبلی، همچنان در دسترس |

دسکتاپ Electron مستقیم `/desk.html` را باز می‌کند. `/app.html` جابه‌جا نشده است.

## اجرا (وب)

```bash
npm install
cp .env.example .env   # اختیاری
npm start
```

سرویس روی `0.0.0.0:$PORT` (پیش‌فرض ۳۰۰۰) گوش می‌دهد — سازگار با Render. باز کردن `http://localhost:3000`.

## اپ دسکتاپ (Electron)

پنجرهٔ بومی لپ‌تاپ؛ موتور Express داخل همان پروسه بالا می‌آید و با نوار وضعیت زنده + reconnect خودکار آنلاین می‌ماند (بدون «مرورگر را باز کن و رفرش کن»).

```bash
npm install
npm run desktop          # حالت توسعه
npm run desktop:build    # نصب‌کننده برای سیستم فعلی
```

| سیستم | خروجی build |
|--------|-------------|
| Linux | `dist/*.AppImage` و `.deb` |
| Windows | NSIS `.exe` (`desktop:build:win`) |
| macOS | DMG (`desktop:build:mac` روی مک) |

جزئیات: `desktop/README.md`.

## دادهٔ LIVE در برابر DEMO

| لایه | پیش‌فرض | توضیح |
|------|---------|--------|
| کندل ۱۵m/1h | **LIVE** | Bitunix Futures عمومی؛ در صورت قطع، Binance؛ در نهایت DEMO مصنوعی اگر `MARKET_DATA_MODE=auto` |
| دامیننس | **LIVE PROXY** / DEMO | CoinGecko درصد USDT.D/USDC.D/BTC.D/ETH.D — CRYPTOCAP کامل نیاز به فید خصوصی allowlistشده دارد |
| خبر / DXY / پول بزرگ | **LIVE** یا BLOCKED | RSS عمومی، Yahoo DXY، Bitunix/OKX/Gate — فقط زمینه، بدون سیگنال |
| اجرا | هرگز | فقط ژورنال کاغذی پس از تأیید دستی |

برچسب‌ها در UI: `LIVE` / `LIVE PROXY` / `DEMO` / `کاغذی`.

## منطق سیگنال (خلاصه)

1. ساعت تهران ۰۷–۲۲ (اسکن اجباری با `?force=1` یا `IGNORE_TEHRAN_CLOCK=1`)
2. دروازهٔ دامیننس — اگر مسدود باشد سیگنال ساخته نمی‌شود
3. نقشهٔ OB / S/R / FVG روی کندل بسته‌شده
4. لمس لبه ⇒ watch + probe در صورت پیش‌امتیاز ≥۷ و هم‌خوانی دامیننس
5. فتیلهٔ رد + حد نصاب ۶/۱۰ + RR>1 ⇒ سیگنال ۹۰٪
6. لانگ‌ها طبق سیاست ۵ دسامبر ۲۰۲۶ فقط کاغذی

جزئیات متدولوژی در نوت داخلی پروژه (`grok-analysis-synthesis.md`).

## بک‌تست و صحت‌سنجی

```bash
IGNORE_TEHRAN_CLOCK=1 npm run verify    # health + live scan + agent/source checks
npm run backtest                        # historical Hamid probe→confirm on public klines
IGNORE_TEHRAN_CLOCK=1 npm run test:pipeline
```

متغیرهای مفید: `BACKTEST_DAYS`, `BACKTEST_SYMBOLS`, `BACKTEST_DOMINANCE=demo|auto`, `BACKTEST_OUT`.  
دامیننس در بک‌تست به‌خاطر نبود سری عمومی CRYPTOCAP معمولاً DEMO فریز می‌شود — جزئیات در گزارش پروژه.

## API

- `GET /api/health`
- `GET /api/meta`
- `GET /api/dominance`
- `GET /api/agents` / `GET /api/sources` / `POST /api/agents/refresh`
- `GET /api/scan?force=1`
- `GET /api/state` / `/api/signals`
- `POST /api/approve-signal` `{ "id": "..." }`
- `GET /api/journal`
- `GET /api/market/:symbol`

## متغیرهای محیطی

ببینید `.env.example`. **هیچ سکرتی در ریپو نیست.** کلیدهای اختیاری (CoinGlass، تلگرام) فقط برای گسترش‌های بعدی.

## منبع

منطق از مواد استراتژی حمید / ایجنت‌های روزمند و اسکلت قبلی SMC Analyzer v4 در همین ریپو.
