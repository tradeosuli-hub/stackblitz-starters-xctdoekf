/**
 * Inbound HTTP hardening for the analysis server.
 */

import { ipRateLimit } from './rateLimit.js';

export function applyHttpGuards(app) {
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api', ipRateLimit({ windowMs: 60_000, max: Number(process.env.API_RATE_LIMIT_PER_MIN || 180) }));
}
