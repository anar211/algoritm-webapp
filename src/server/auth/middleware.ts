import type { NextFunction, Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { InitDataValidationError, safeEqual, verifyInitData, type TelegramUser } from './initData.js';
import { logAbuse } from '../security/audit.js';
import { parseStartParam } from '../domain/catalog.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tg?: { user: TelegramUser; startParam?: string; source: string | null };
    }
  }
}

export const DEV_USER: TelegramUser = { id: 100000001, first_name: 'Dev', username: 'dev_user' };

async function upsertUser(ctx: AppContext, u: TelegramUser, source: string | null) {
  await ctx.db.query(
    `INSERT INTO users (id, username, first_name, language_code, first_source) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, first_name = EXCLUDED.first_name,
       language_code = EXCLUDED.language_code, last_seen_at = now(),
       first_source = COALESCE(users.first_source, EXCLUDED.first_source)`,
    [u.id, u.username ?? null, u.first_name ?? null, u.language_code ?? null, source],
  );
}

/**
 * Проверка Telegram initData на КАЖДОМ приватном запросе (чтения и мутации).
 * Идентичность — только из подписанного initData; user_id из тела/query игнорируется.
 * Fail-closed: в production без TELEGRAM_BOT_TOKEN — 503.
 */
export function requireTelegramUser(ctx: AppContext) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = ctx.cfg.TELEGRAM_BOT_TOKEN;
      if (!token) {
        if (ctx.cfg.insecureDev) {
          await upsertUser(ctx, DEV_USER, 'dev');
          req.tg = { user: DEV_USER, source: 'dev' };
          return next();
        }
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Авторизация временно недоступна' });
      }
      const raw = req.get('X-Telegram-Init-Data');
      let v;
      try {
        v = verifyInitData(raw, {
          botToken: token,
          maxAgeSec: ctx.cfg.INITDATA_MAX_AGE_SEC,
          futureSkewSec: ctx.cfg.INITDATA_FUTURE_SKEW_SEC,
        });
      } catch (e) {
        if (e instanceof InitDataValidationError) {
          if (e.code !== 'MISSING') {
            await logAbuse(ctx.db, { ip: req.ip, kind: e.code === 'EXPIRED' ? 'stale_init_data' : 'bad_init_data', details: { code: e.code, path: req.path } });
          }
          const expired = e.code === 'EXPIRED';
          return res.status(401).json({
            error: expired ? 'INIT_DATA_EXPIRED' : 'UNAUTHORIZED',
            message: expired ? 'Сессия устарела — перезапустите приложение' : 'Откройте приложение из Telegram',
          });
        }
        throw e;
      }
      const { source } = parseStartParam(v.startParam);
      await upsertUser(ctx, v.user, source);
      req.tg = { user: v.user, startParam: v.startParam, source };
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** Внутренние ручки: отдельный секрет на каждый контур, сравнение constant-time, fail-closed. */
export function requireSecret(ctx: AppContext, header: string, secret: string | undefined) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!secret) return res.status(503).json({ error: 'NOT_CONFIGURED' });
    if (!safeEqual(req.get(header), secret)) {
      await logAbuse(ctx.db, { ip: req.ip, kind: 'bad_internal_secret', details: { path: req.path } });
      return res.status(401).json({ error: 'UNAUTHORIZED' });
    }
    next();
  };
}
