/**
 * پول ساختن — داشبورد تریدر (روش حمید)
 * فقط تحلیل؛ هیچ سفارشی ثبت نمی‌شود.
 * Bind: 0.0.0.0:$PORT (Render) — یا پورت محلی برای Electron
 * ایجنت‌ها ایزوله و fail-closed هستند؛ کلید فقط از env.
 */

import { startServer } from './server/bootstrap.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

await startServer({ port: PORT, host: HOST });
