import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { AppContext } from '../context.js';
import { logAbuse } from './audit.js';

export function securityHeaders() {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", 'https://telegram.org'],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', 'blob:'],
        'font-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        // Открывается в Telegram WebView и web.telegram.org, но не встраивается сторонними сайтами
        'frame-ancestors': ['https://web.telegram.org', 'https://*.telegram.org'],
      },
    },
    xFrameOptions: false, // заменено CSP frame-ancestors (X-Frame-Options не умеет список доменов)
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: { maxAge: 15552000, includeSubDomains: true },
  });
}

/** Строгий CORS: отвечаем только своему origin и без credentials. */
export function strictCors(ctx: AppContext) {
  const allowed = ctx.cfg.publicUrl ? new URL(ctx.cfg.publicUrl).origin : null;
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('origin');
    if (origin && allowed && origin === allowed) {
      res.setHeader('Access-Control-Allow-Origin', allowed);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, x-telegram-init-data, idempotency-key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  };
}

/**
 * Лимиты по реальному IP (trust proxy = 1) или по проверенному Telegram id.
 * Ответ 429 + Retry-After, событие пишется в abuse_events.
 */
export function limiter(ctx: AppContext, name: string, opts: { windowMs: number; limit: number; byUser?: boolean }) {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => (opts.byUser && req.tg ? `u:${req.tg.user.id}` : `ip:${ipKeyGenerator(req.ip ?? '0.0.0.0')}`),
    handler: async (req, res) => {
      const retryAfter = Math.ceil(opts.windowMs / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      await logAbuse(ctx.db, { userId: req.tg?.user.id, ip: req.ip, kind: 'rate_limited', details: { limiter: name, path: req.path } });
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Слишком много запросов, попробуйте чуть позже', retryAfter });
    },
  });
}
