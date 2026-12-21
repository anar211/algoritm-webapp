import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { AppContext } from './context.js';
import { HttpError } from './context.js';
import { requireSecret, requireTelegramUser } from './auth/middleware.js';
import { safeEqual } from './auth/initData.js';
import { secretProblems } from './config.js';
import { limiter, securityHeaders, strictCors } from './security/http.js';
import { logAbuse } from './security/audit.js';
import {
  CASH_CODES,
  MIN_AMOUNT,
  OFFICE,
  WHOLESALE_FROM,
  XFER_DESTINATIONS,
  officeStatus,
  parseStartParam,
} from './domain/catalog.js';
import { STATUS_LABEL } from './domain/deals.js';
import { validateAddress, detectNetwork } from './domain/crypto.js';
import {
  CalcSchema,
  CreateDealSchema,
  changeStatus,
  createDeal,
  createRateLock,
  getDeal,
  listDeals,
  priceCalc,
  publicQuote,
} from './services/deals.js';
import { deliverManagerMessage, ensureDealContext, listMessages, sendClientMessage } from './services/chat.js';
import { CreateAlertSchema, createAlert, deleteAlert, listAlerts } from './services/alerts.js';
import { ingestRates, ratesBoard, ratesHealth, usdtQuote } from './services/rates.js';
import { marketBoard } from './services/market.js';
import { RatesPushSchema } from './rates/repository.js';
import { demoStep } from './services/demo.js';
import { MAX_UPLOAD_BYTES, readSignedUpload, saveUpload } from './services/uploads.js';
import { handleUpdate } from './bot/handlers.js';
import { DEAL_STATUSES } from './domain/deals.js';

const WEB_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/web') + '/';

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** async-обёртка: ошибки уходят в общий обработчик */
const h =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(422, 'VALIDATION_ERROR', 'Проверьте введённые данные', {
      issues: r.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

export function createApp(ctx: AppContext) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Railway: один прокси перед приложением → req.ip = реальный IP клиента
  app.use(securityHeaders());
  app.use('/api', strictCors(ctx));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const auth = requireTelegramUser(ctx);
  const json = express.json({ limit: '32kb' });
  const ipLimit = limiter(ctx, 'api_ip', { windowMs: 60_000, limit: 300 });
  app.use('/api', ipLimit);

  // ── Публичные ручки ────────────────────────────────────────────────
  app.get(
    '/api/health',
    h(async (_req, res) => {
      let db = false;
      try {
        await ctx.db.query('SELECT 1');
        db = true;
      } catch {
        db = false;
      }
      const rates = db ? await ratesHealth(ctx).catch(() => ({ fresh: false, lastCheckedAt: null })) : { fresh: false, lastCheckedAt: null };
      const insecure = ctx.cfg.insecureDev || secretProblems(ctx.cfg).length > 0;
      res.status(db ? 200 : 503).json({ ok: db, db, insecure, rates, version: ctx.cfg.version });
    }),
  );

  app.get(
    '/api/config',
    h(async (_req, res) => {
      res.json({
        office: { ...OFFICE, status: officeStatus() },
        minimums: MIN_AMOUNT,
        wholesaleFrom: WHOLESALE_FROM,
        cashCodes: CASH_CODES,
        xferDestinations: XFER_DESTINATIONS,
        statusLabels: STATUS_LABEL,
        demoMode: ctx.cfg.DEMO_MODE,
        botUsername: ctx.cfg.BOT_USERNAME ?? null,
        insecureDev: ctx.cfg.insecureDev,
      });
    }),
  );

  app.get('/api/rates', h(async (_req, res) => res.json(await ratesBoard(ctx))));
  app.get('/api/market', h(async (_req, res) => res.json(await marketBoard(ctx))));
  app.get('/api/usdt/quote', h(async (_req, res) => res.json(await usdtQuote(ctx))));

  // Калькулятор доступен и в браузерном превью; расчёт всегда серверный
  app.post(
    '/api/quote',
    limiter(ctx, 'quote', { windowMs: 60_000, limit: 120 }),
    json,
    h(async (req, res) => {
      const input = parse(CalcSchema, req.body);
      const p = await priceCalc(ctx, ctx.db, input, { enforceMin: false });
      res.json(publicQuote(p));
    }),
  );

  app.post(
    '/api/validate-address',
    limiter(ctx, 'addr', { windowMs: 60_000, limit: 60 }),
    json,
    h(async (req, res) => {
      const b = parse(z.object({ network: z.enum(['TRC20', 'ERC20']), address: z.string().max(100) }), req.body);
      const v = validateAddress(b.network, b.address);
      res.json({ ...v, detected: detectNetwork(b.address) });
    }),
  );

  // ── Приватные ручки (initData на каждом запросе) ───────────────────
  app.get(
    '/api/me',
    auth,
    h(async (req, res) => {
      const sp = parseStartParam(req.tg!.startParam);
      res.json({ user: { id: req.tg!.user.id, firstName: req.tg!.user.first_name ?? null, username: req.tg!.user.username ?? null }, start: sp });
    }),
  );

  app.post(
    '/api/rate-locks',
    auth,
    limiter(ctx, 'locks', { windowMs: 60_000, limit: 20, byUser: true }),
    json,
    h(async (req, res) => {
      const input = parse(CalcSchema, req.body);
      res.status(201).json(await createRateLock(ctx, req.tg!.user.id, input));
    }),
  );

  app.get('/api/deals', auth, h(async (req, res) => res.json({ items: await listDeals(ctx, req.tg!.user.id) })));

  app.post(
    '/api/deals',
    auth,
    limiter(ctx, 'deals', { windowMs: 60_000, limit: 10, byUser: true }),
    json,
    h(async (req, res) => {
      const input = parse(CreateDealSchema, req.body);
      const key = req.get('Idempotency-Key') ?? '';
      const bodySource = typeof req.body?.source === 'string' && /^[a-z0-9_-]{1,32}$/i.test(req.body.source) ? req.body.source : null;
      const r = await createDeal(ctx, { id: req.tg!.user.id, username: req.tg!.user.username }, key, input, req.tg!.source ?? bodySource, { ip: req.ip });
      if (r.replayed) res.setHeader('Idempotent-Replayed', 'true');
      res.status(r.replayed ? 200 : 201).json(r.deal);
    }),
  );

  app.get(
    '/api/deals/:id',
    auth,
    h(async (req, res) => res.json(await getDeal(ctx, req.tg!.user.id, parse(idParam, req.params.id)))),
  );

  app.post(
    '/api/deals/:id/cancel',
    auth,
    limiter(ctx, 'cancel', { windowMs: 60_000, limit: 20, byUser: true }),
    h(async (req, res) => {
      const id = parse(idParam, req.params.id);
      await changeStatus(ctx, id, 'canceled', 'client', { userId: req.tg!.user.id });
      res.json(await getDeal(ctx, req.tg!.user.id, id));
    }),
  );

  app.post(
    '/api/deals/:id/demo-step',
    auth,
    limiter(ctx, 'demo', { windowMs: 60_000, limit: 20, byUser: true }),
    h(async (req, res) => {
      const id = parse(idParam, req.params.id);
      res.json(await demoStep(ctx, req.tg!.user.id, id));
    }),
  );

  app.get(
    '/api/chat',
    auth,
    h(async (req, res) => {
      const after = parse(z.coerce.number().int().min(0).default(0), req.query.after ?? 0);
      res.json({ items: await listMessages(ctx, req.tg!.user.id, after) });
    }),
  );

  app.post(
    '/api/chat/context',
    auth,
    json,
    h(async (req, res) => {
      const b = parse(z.object({ dealId: idParam }), req.body);
      res.json(await ensureDealContext(ctx, req.tg!.user.id, b.dealId));
    }),
  );

  app.post(
    '/api/chat/messages',
    auth,
    limiter(ctx, 'chat', { windowMs: 60_000, limit: 20, byUser: true }),
    json,
    h(async (req, res) => {
      const key = req.get('Idempotency-Key') ?? '';
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Нужен заголовок Idempotency-Key');
      const b = parse(z.object({ text: z.string().trim().min(1).max(2000), dealId: idParam.nullable().optional() }), req.body);
      const r = await sendClientMessage(ctx, req.tg!.user.id, key, b.text, b.dealId ?? null);
      res.status(r.replayed ? 200 : 201).json(r.message);
    }),
  );

  app.get('/api/alerts', auth, h(async (req, res) => res.json({ items: await listAlerts(ctx, req.tg!.user.id), limit: ctx.cfg.MAX_ACTIVE_ALERTS_PER_USER })));

  app.post(
    '/api/alerts',
    auth,
    limiter(ctx, 'alerts', { windowMs: 60_000, limit: 10, byUser: true }),
    json,
    h(async (req, res) => res.status(201).json(await createAlert(ctx, req.tg!.user.id, parse(CreateAlertSchema, req.body)))),
  );

  app.delete(
    '/api/alerts/:id',
    auth,
    h(async (req, res) => {
      await deleteAlert(ctx, req.tg!.user.id, parse(idParam, req.params.id));
      res.status(204).end();
    }),
  );

  app.post(
    '/api/uploads',
    auth,
    limiter(ctx, 'uploads', { windowMs: 10 * 60_000, limit: 15, byUser: true }),
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_UPLOAD_BYTES }),
    h(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'UNSUPPORTED_TYPE', 'Нужно фото в JPEG, PNG или WebP');
      res.status(201).json(await saveUpload(ctx, req.tg!.user.id, req.get('content-type')?.split(';')[0], req.body));
    }),
  );

  app.get(
    '/api/uploads/:id',
    h(async (req, res) => {
      const f = await readSignedUpload(ctx, String(req.params.id), String(req.query.exp ?? ''), String(req.query.sig ?? ''));
      res.setHeader('Content-Type', f.mime);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Content-Disposition', 'inline');
      res.send(f.data);
    }),
  );

  // ── Внутренние ручки (отдельные секреты) ───────────────────────────
  const ratesSecret = requireSecret(ctx, 'X-Rates-Secret', ctx.cfg.RATES_SYNC_SECRET);
  const crmSecret = requireSecret(ctx, 'X-Crm-Secret', ctx.cfg.CRM_WEBHOOK_SECRET);
  const internalJson = express.json({ limit: '256kb' });

  app.post(
    '/api/internal/rates',
    ratesSecret,
    internalJson,
    h(async (req, res) => {
      const b = parse(RatesPushSchema, req.body);
      const r = await ingestRates(
        ctx,
        b.rates.map((x) => ({ code: x.code, buy: x.buy, sell: x.sell, buySteps: x.buySteps, sellSteps: x.sellSteps })),
        `push:${b.source}`,
        b.sentAt ? new Date(b.sentAt) : null,
      );
      res.json({ ok: true, ...r });
    }),
  );

  app.post(
    '/api/internal/deals/:id/status',
    crmSecret,
    internalJson,
    h(async (req, res) => {
      const id = parse(idParam, req.params.id);
      const b = parse(z.object({ status: z.enum(DEAL_STATUSES).exclude(['pending']) }), req.body);
      const deal = await changeStatus(ctx, id, b.status, 'crm');
      res.json({ ok: true, changed: deal !== null, deal });
    }),
  );

  app.post(
    '/api/internal/chat/inbound',
    crmSecret,
    internalJson,
    h(async (req, res) => {
      const b = parse(
        z.object({
          telegramId: z.union([z.string().regex(/^\d{1,16}$/), z.number().int().positive()]).transform(Number),
          dealId: idParam.nullable().optional(),
          text: z.string().trim().min(1).max(4000),
          externalMessageId: z.string().min(1).max(128),
        }),
        req.body,
      );
      const r = await deliverManagerMessage(ctx, { userId: b.telegramId, dealId: b.dealId ?? null, text: b.text, externalMessageId: b.externalMessageId });
      res.status(r.duplicate ? 200 : 201).json({ ok: true, duplicate: r.duplicate });
    }),
  );

  // ── Webhook бота ───────────────────────────────────────────────────
  const webhookSecret = async (req: Request, res: Response, next: NextFunction) => {
    const secret = ctx.cfg.BOT_WEBHOOK_SECRET;
    if (!secret || !ctx.cfg.TELEGRAM_BOT_TOKEN) return res.status(503).json({ error: 'NOT_CONFIGURED' });
    if (!safeEqual(req.get('X-Telegram-Bot-Api-Secret-Token'), secret)) {
      await logAbuse(ctx.db, { ip: req.ip, kind: 'bad_webhook_secret' });
      return res.status(401).json({ error: 'UNAUTHORIZED' });
    }
    next();
  };
  app.post(
    '/api/bot/webhook',
    webhookSecret,
    express.json({ limit: '256kb' }),
    h(async (req, res) => {
      // 200 даже при ошибке обработки — иначе Telegram будет бесконечно ретраить апдейт
      await handleUpdate(ctx, req.body).catch((e) => console.error('[bot] update failed', (e as Error).message));
      res.json({ ok: true });
    }),
  );

  app.use('/api', (_req, res) => res.status(404).json({ error: 'NOT_FOUND' }));

  // ── Статика WebApp ─────────────────────────────────────────────────
  if (existsSync(WEB_DIST)) {
    app.use(
      express.static(WEB_DIST, {
        index: false,
        setHeaders: (res, path) => {
          if (/\/assets\//.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(WEB_DIST + 'index.html');
    });
  }

  // ── Ошибки: без стектрейсов и секретов наружу ──────────────────────
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      if (err.status === 429 && err.extra?.retryAfter) res.setHeader('Retry-After', String(err.extra.retryAfter));
      return res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra ?? {}) });
    }
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'BAD_JSON' });
    console.error('[http] unhandled', err?.message ?? err);
    res.status(500).json({ error: 'INTERNAL', message: 'Что-то пошло не так. Попробуйте ещё раз.' });
  });

  return app;
}
