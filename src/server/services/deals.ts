import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import type { Queryable } from '../db/db.js';
import { ALL_XFER_DESTINATIONS, CASH_CODES, MIN_AMOUNT, RATE_META, type Product, type RateCode } from '../domain/catalog.js';
import { validateAddress, type Network } from '../domain/crypto.js';
import { CLIENT_CANCELABLE, OPEN_STATUSES, canTransition, type DealStatus } from '../domain/deals.js';
import { Decimal, MoneyError, parseAmount, fmt2 } from '../domain/money.js';
import { PricingError, quote as priceQuote, type Quote, type Side } from '../domain/pricing.js';
import { isFresh, loadRate } from '../rates/repository.js';
import { enqueueOutbox } from '../crm/adapter.js';
import { logAbuse } from '../security/audit.js';
import { notifyDealCreated, notifyDealStatus } from './notify.js';

export const LOCK_MINUTES = 60;

const amountStr = z.union([z.string().max(32), z.number()]);
const side = z.enum(['buy', 'sell']);
const amountField = z.enum(['give', 'get']);

export const CalcSchema = z.discriminatedUnion('product', [
  z.object({ product: z.literal('cash'), code: z.enum(CASH_CODES), side, amount: amountStr, amountField }),
  z.object({ product: z.literal('usdt'), cashCur: z.enum(['RUB', 'USD', 'EUR']), side, amount: amountStr, amountField }),
]);
export type CalcInput = z.infer<typeof CalcSchema>;

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().max(max);

export const CreateDealSchema = z.discriminatedUnion('product', [
  z.object({
    product: z.literal('cash'),
    code: z.enum(CASH_CODES),
    side,
    amount: amountStr,
    amountField,
    rateLockId: uuid.optional(),
  }),
  z.object({
    product: z.literal('usdt'),
    cashCur: z.enum(['RUB', 'USD', 'EUR']),
    side,
    amount: amountStr,
    amountField,
    network: z.enum(['TRC20', 'ERC20']),
    address: text(80).optional(),
    rateLockId: uuid.optional(),
  }),
  z.object({
    product: z.literal('worn'),
    cur: z.enum(['USD', 'EUR', 'GBP', 'CHF']),
    amount: amountStr,
    payout: z.enum(['RUB', 'USD_NEW']),
    uploadIds: z.array(uuid).max(5).optional(),
    comment: text(500).optional(),
  }),
  z.object({
    product: z.literal('invoice'),
    cur: z.enum(['USD', 'EUR']),
    amount: amountStr,
    payWith: z.enum(['RUB', 'USDT']),
    country: text(60).min(2),
    purpose: text(200).optional(),
  }),
  z.object({
    product: z.literal('xfer'),
    cur: z.enum(['RUB', 'USD', 'EUR']),
    amount: amountStr,
    destination: z.string().refine((v) => ALL_XFER_DESTINATIONS.includes(v), 'unknown destination'),
    comment: text(300).optional(),
  }),
]);
export type CreateDealInput = z.infer<typeof CreateDealSchema>;

export function usdtCode(cashCur: 'RUB' | 'USD' | 'EUR'): RateCode {
  return cashCur === 'RUB' ? 'USDT_RUB' : cashCur === 'USD' ? 'USDT_USD' : 'USDT_EUR';
}

function parseOrThrow(amount: unknown): Decimal {
  try {
    return parseAmount(amount);
  } catch (e) {
    throw new HttpError(422, 'INVALID_AMOUNT', 'Некорректная сумма', { reason: (e as MoneyError).code });
  }
}

export interface Priced {
  code: RateCode;
  side: Side;
  quote: Quote;
  giveCur: string;
  getCur: string;
  product: Product;
  title: string;
  checkedAt: Date;
}

/** Серверный расчёт для cash/usdt. Курс клиента никогда не принимается. */
export async function priceCalc(ctx: AppContext, q: Queryable, input: CalcInput, opts: { enforceMin: boolean }): Promise<Priced> {
  const code: RateCode = input.product === 'cash' ? input.code : usdtCode(input.cashCur);
  const meta = RATE_META[code];
  const amount = parseOrThrow(input.amount);
  const row = await loadRate(q, code);
  if (!row) throw new HttpError(503, 'RATES_UNAVAILABLE', 'Курсы ещё загружаются');
  if (!isFresh(row, ctx.cfg.RATES_STALE_AFTER_SEC)) throw new HttpError(409, 'RATES_STALE', 'Курс обновляется, попробуйте через минуту');
  let qt: Quote;
  try {
    qt = priceQuote(row, input.side, amount, input.amountField);
  } catch (e) {
    if (e instanceof PricingError) throw new HttpError(409, 'RATE_UNAVAILABLE', 'Курс временно недоступен');
    throw e;
  }
  const min = input.product === 'cash' ? MIN_AMOUNT.cash : MIN_AMOUNT.usdt;
  if (opts.enforceMin && new Decimal(qt.base).lt(min)) {
    throw new HttpError(422, 'BELOW_MINIMUM', `Минимальная сумма — ${min.toLocaleString('ru-RU')} ${meta.unit}`, { min: String(min), unit: meta.unit });
  }
  const giveCur = input.side === 'buy' ? meta.unit : meta.quote;
  const getCur = input.side === 'buy' ? meta.quote : meta.unit;
  const product: Product = input.product === 'cash' ? 'cash' : meta.quote === 'RUB' ? 'usdt_cash' : 'usdt_fx';
  const curWord: Record<string, string> = { RUB: 'Наличные ₽', USD: 'Наличные $', EUR: 'Наличные €', USDT: 'USDT' };
  const title =
    input.product === 'cash'
      ? input.side === 'buy'
        ? `${meta.label} → Рубли`
        : `Рубли → ${meta.label}`
      : input.side === 'buy'
        ? `USDT → ${curWord[meta.quote]}`
        : `${curWord[meta.quote]} → USDT`;
  return { code, side: input.side, quote: qt, giveCur, getCur, product, title, checkedAt: new Date(row.checked_at) };
}

/** Фиксация курса на 60 минут: rate_lock_id, который потом передаётся в создание заявки. */
export async function createRateLock(ctx: AppContext, userId: number, input: CalcInput) {
  const p = await priceCalc(ctx, ctx.db, input, { enforceMin: true });
  const id = randomUUID();
  const r = await ctx.db.query<{ expires_at: Date }>(
    `INSERT INTO rate_locks (id, user_id, product, rate_code, side, rate, base_amount, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '${LOCK_MINUTES} minutes') RETURNING expires_at`,
    [id, userId, p.product, p.code, p.side, p.quote.rate, p.quote.base],
  );
  return { id, expiresAt: new Date(r.rows[0].expires_at).toISOString(), lockMinutes: LOCK_MINUTES, ...publicQuote(p) };
}

export function publicQuote(p: Priced) {
  return {
    code: p.code,
    side: p.side,
    product: p.product,
    title: p.title,
    rate: new Decimal(p.quote.rate).toString(),
    give: { amount: p.quote.give, cur: p.giveCur },
    get: { amount: p.quote.get, cur: p.getCur },
    base: p.quote.base,
    stepIndex: p.quote.stepIndex,
    nextStep: p.quote.nextStep,
    checkedAt: p.checkedAt.toISOString(),
  };
}

export function requestHash(body: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as any)[k])])) : v;
  return createHash('sha256').update(JSON.stringify(canon(body))).digest('hex');
}

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

const DEAL_COLUMNS = `id, user_id, external_ref, product, title, rate_code, side, give_cur, give_amount::text AS give_amount,
  get_cur, get_amount::text AS get_amount, rate::text AS rate, network, wallet_address, details, status, source,
  lock_expires_at, created_at, updated_at`;

export interface DealRow {
  id: number;
  user_id: number;
  external_ref: string;
  product: Product;
  title: string;
  rate_code: string | null;
  side: Side | null;
  give_cur: string;
  give_amount: string | null;
  get_cur: string;
  get_amount: string | null;
  rate: string | null;
  network: Network | null;
  wallet_address: string | null;
  details: Record<string, unknown>;
  status: DealStatus;
  source: string | null;
  lock_expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export function serializeDeal(d: DealRow) {
  return {
    id: d.id,
    externalRef: d.external_ref,
    product: d.product,
    title: d.title,
    rateCode: d.rate_code,
    side: d.side,
    give: { amount: d.give_amount ? fmt2(new Decimal(d.give_amount)) : null, cur: d.give_cur },
    get: { amount: d.get_amount ? fmt2(new Decimal(d.get_amount)) : null, cur: d.get_cur },
    rate: d.rate ? new Decimal(d.rate).toString() : null,
    network: d.network,
    walletAddress: d.wallet_address,
    details: d.details,
    status: d.status,
    lockExpiresAt: d.lock_expires_at ? new Date(d.lock_expires_at).toISOString() : null,
    createdAt: new Date(d.created_at).toISOString(),
    updatedAt: new Date(d.updated_at).toISOString(),
  };
}

interface Draft {
  product: Product;
  title: string;
  rateCode: string | null;
  side: Side | null;
  giveCur: string;
  giveAmount: string | null;
  getCur: string;
  getAmount: string | null;
  rate: string | null;
  network: Network | null;
  wallet: string | null;
  details: Record<string, unknown>;
  lockId: string | null;
  lockExpiresSql: string | null; // SQL-выражение срока фиксации
}

async function buildDraft(ctx: AppContext, q: Queryable, userId: number, input: CreateDealInput): Promise<Draft> {
  switch (input.product) {
    case 'cash':
    case 'usdt': {
      let wallet: string | null = null;
      let network: Network | null = null;
      if (input.product === 'usdt') {
        network = input.network;
        // Клиент покупает USDT → нужен его адрес в выбранной сети
        if (input.side === 'sell') {
          const v = validateAddress(network, input.address ?? '');
          if (!v.ok) throw new HttpError(422, 'INVALID_ADDRESS', 'Адрес не подходит для выбранной сети', { reason: v.error, network });
          wallet = v.address;
        }
      }
      const calc: CalcInput =
        input.product === 'cash'
          ? { product: 'cash', code: input.code, side: input.side, amount: input.amount, amountField: input.amountField }
          : { product: 'usdt', cashCur: input.cashCur, side: input.side, amount: input.amount, amountField: input.amountField };
      const p = await priceCalc(ctx, q, calc, { enforceMin: true });
      let rate = p.quote.rate;
      let give = p.quote.give;
      let get = p.quote.get;
      let lockExpiresSql = `now() + interval '${LOCK_MINUTES} minutes'`;
      if (input.rateLockId) {
        const lr = await q.query<{ rate: string; base_amount: string; rate_code: string; side: string; expires_at: Date; used_at: Date | null; expired: boolean }>(
          `SELECT rate::text AS rate, base_amount::text AS base_amount, rate_code, side, expires_at, used_at, (expires_at <= now()) AS expired
             FROM rate_locks WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [input.rateLockId, userId],
        );
        const lock = lr.rows[0];
        if (!lock) throw new HttpError(404, 'LOCK_NOT_FOUND', 'Фиксация курса не найдена');
        if (lock.used_at) throw new HttpError(409, 'LOCK_USED', 'Эта фиксация уже использована');
        if (lock.expired) throw new HttpError(409, 'LOCK_EXPIRED', 'Время фиксации курса истекло');
        if (lock.rate_code !== p.code || lock.side !== p.side || !new Decimal(lock.base_amount).eq(p.quote.base)) {
          throw new HttpError(409, 'LOCK_MISMATCH', 'Сумма или направление изменились — зафиксируйте курс заново');
        }
        // Пересчёт по зафиксированному курсу (а не по текущему и не по присланному клиентом)
        const base = new Decimal(lock.base_amount);
        const amt = base.mul(lock.rate);
        rate = lock.rate;
        if (p.side === 'buy') {
          give = fmt2(base);
          get = fmt2(amt.toDecimalPlaces(2, Decimal.ROUND_DOWN));
        } else {
          give = fmt2(amt.toDecimalPlaces(2, Decimal.ROUND_UP));
          get = fmt2(base);
        }
        lockExpiresSql = `'${new Date(lock.expires_at).toISOString()}'::timestamptz`;
      }
      return {
        product: p.product,
        title: p.title,
        rateCode: p.code,
        side: p.side,
        giveCur: p.giveCur,
        giveAmount: give,
        getCur: p.getCur,
        getAmount: get,
        rate,
        network,
        wallet,
        details: { stepIndex: p.quote.stepIndex },
        lockId: input.rateLockId ?? null,
        lockExpiresSql,
      };
    }
    case 'worn': {
      const amount = parseOrThrow(input.amount);
      if (amount.lt(MIN_AMOUNT.worn)) throw new HttpError(422, 'BELOW_MINIMUM', `Минимальная сумма — ${MIN_AMOUNT.worn} ${input.cur}`);
      const code = `WORN_${input.cur}` as RateCode;
      let estimate: string | null = null;
      let rate: string | null = null;
      const row = await loadRate(q, code);
      if (input.payout === 'RUB' && row && isFresh(row, ctx.cfg.RATES_STALE_AFTER_SEC)) {
        try {
          const qt = priceQuote(row, 'buy', amount, 'give');
          estimate = qt.get;
          rate = qt.rate;
        } catch {
          /* оценку даст менеджер */
        }
      }
      const uploads = input.uploadIds ?? [];
      if (uploads.length) {
        const own = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM uploads WHERE user_id = $1 AND id = ANY($2::uuid[])`, [userId, uploads]);
        if (own.rows[0].n !== uploads.length) throw new HttpError(422, 'INVALID_UPLOADS', 'Фото не найдены');
      }
      return {
        product: 'worn',
        title: `Ветхие ${input.cur} → ${input.payout === 'RUB' ? 'Рубли' : 'Новые доллары'}`,
        rateCode: code,
        side: 'buy',
        giveCur: input.cur,
        giveAmount: fmt2(amount),
        getCur: input.payout === 'RUB' ? 'RUB' : 'USD',
        getAmount: estimate,
        rate,
        network: null,
        wallet: null,
        details: { payout: input.payout, uploadIds: uploads, comment: input.comment ?? null, estimate: estimate !== null },
        lockId: null,
        lockExpiresSql: null,
      };
    }
    case 'invoice': {
      const amount = parseOrThrow(input.amount);
      if (amount.lt(MIN_AMOUNT.invoice)) throw new HttpError(422, 'BELOW_MINIMUM', `Инвойсы — от 10 000 ${input.cur === 'USD' ? '$' : '€'}`);
      return {
        product: 'invoice',
        title: `Инвойс ${input.cur === 'USD' ? '$' : '€'} · оплата ${input.payWith === 'RUB' ? 'рублями' : 'USDT'}`,
        rateCode: null,
        side: null,
        giveCur: input.payWith,
        giveAmount: null,
        getCur: input.cur,
        getAmount: fmt2(amount),
        rate: null,
        network: null,
        wallet: null,
        details: { country: input.country, purpose: input.purpose ?? null },
        lockId: null,
        lockExpiresSql: null,
      };
    }
    case 'xfer': {
      const amount = parseOrThrow(input.amount);
      const min = input.cur === 'RUB' ? MIN_AMOUNT.xfer_rub : MIN_AMOUNT.xfer_fx;
      if (amount.lt(min)) throw new HttpError(422, 'BELOW_MINIMUM', `Минимальная сумма — ${min.toLocaleString('ru-RU')} ${input.cur}`);
      return {
        product: 'xfer',
        title: `Перестановка: Москва → ${input.destination}`,
        rateCode: null,
        side: null,
        giveCur: input.cur,
        giveAmount: fmt2(amount),
        getCur: input.cur,
        getAmount: null,
        rate: null,
        network: null,
        wallet: null,
        details: { destination: input.destination, comment: input.comment ?? null },
        lockId: null,
        lockExpiresSql: null,
      };
    }
  }
}

export interface CreateResult {
  deal: ReturnType<typeof serializeDeal>;
  replayed: boolean;
}

/**
 * Создание заявки. Идемпотентность: (user_id, Idempotency-Key) уникальны;
 * повтор с тем же телом возвращает ту же заявку, с другим телом — 409.
 */
export async function createDeal(
  ctx: AppContext,
  user: { id: number; username?: string },
  idempotencyKey: string,
  input: CreateDealInput,
  source: string | null,
  meta: { ip?: string } = {},
): Promise<CreateResult> {
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Нужен заголовок Idempotency-Key');
  const hash = requestHash(input);
  // Аудит пишем ПОСЛЕ отката транзакции, иначе запись откатится вместе с ней
  let abuse: Parameters<typeof logAbuse>[1] | null = null;

  const result = await ctx.db.tx(async (q) => {
    // Сериализуем создание заявок одного пользователя — честные лимиты и идемпотентность без гонок
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`deal:${user.id}`]);

    const existing = await q.query<DealRow & { request_hash: string }>(
      `SELECT ${DEAL_COLUMNS}, request_hash FROM deals WHERE user_id = $1 AND idempotency_key = $2`,
      [user.id, idempotencyKey],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].request_hash !== hash) {
        abuse = { userId: user.id, ip: meta.ip, kind: 'idempotency_conflict', details: { key: idempotencyKey } };
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'Этот ключ уже использован для другой заявки');
      }
      return { row: existing.rows[0], replayed: true };
    }

    const open = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM deals WHERE user_id = $1 AND status = ANY($2)`, [user.id, OPEN_STATUSES]);
    if (open.rows[0].n >= ctx.cfg.MAX_OPEN_DEALS_PER_USER) {
      abuse = { userId: user.id, ip: meta.ip, kind: 'quota_exceeded', details: { what: 'open_deals', n: open.rows[0].n } };
      throw new HttpError(429, 'TOO_MANY_OPEN_DEALS', `Можно держать не больше ${ctx.cfg.MAX_OPEN_DEALS_PER_USER} активных заявок`, { retryAfter: 600 });
    }

    const d = await buildDraft(ctx, q, user.id, input);
    const ins = await q.query<DealRow>(
      `INSERT INTO deals (user_id, product, title, rate_code, side, give_cur, give_amount, get_cur, get_amount, rate,
                          network, wallet_address, details, source, rate_lock_id, lock_expires_at, idempotency_key, request_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,${d.lockExpiresSql ?? 'NULL'},$16,$17)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING ${DEAL_COLUMNS}`,
      [user.id, d.product, d.title, d.rateCode, d.side, d.giveCur, d.giveAmount, d.getCur, d.getAmount, d.rate,
        d.network, d.wallet, JSON.stringify(d.details), source, d.lockId, idempotencyKey, hash],
    );
    const row = ins.rows[0];
    if (!row) throw new HttpError(409, 'IDEMPOTENCY_RACE', 'Повторите запрос');

    if (d.lockId) await q.query(`UPDATE rate_locks SET used_at = now() WHERE id = $1`, [d.lockId]);
    if (input.product === 'worn' && input.uploadIds?.length) {
      await q.query(`UPDATE uploads SET deal_id = $1 WHERE user_id = $2 AND id = ANY($3::uuid[])`, [row.id, user.id, input.uploadIds]);
    }
    await q.query(`INSERT INTO deal_status_history (deal_id, from_status, to_status, actor) VALUES ($1, NULL, 'pending', 'client')`, [row.id]);
    await enqueueOutbox(q, {
      type: 'deal.created',
      externalRef: row.external_ref,
      idempotencyKey: `deal.created:${row.external_ref}`,
      payload: crmDealPayload(row, user),
    });
    return { row, replayed: false };
  }).catch(async (e) => {
    if (abuse) await logAbuse(ctx.db, abuse);
    throw e;
  });

  if (!result.replayed) await notifyDealCreated(ctx, result.row);
  return { deal: serializeDeal(result.row), replayed: result.replayed };
}

/** Контракт исходящего события для CRM: строковые суммы, ISO-8601, внешний id. */
export function crmDealPayload(row: DealRow, user: { id: number; username?: string }) {
  return {
    externalRef: row.external_ref,
    dealId: row.id,
    product: row.product,
    title: row.title,
    status: row.status,
    side: row.side,
    give: { amount: row.give_amount ? fmt2(new Decimal(row.give_amount)) : null, currency: row.give_cur },
    get: { amount: row.get_amount ? fmt2(new Decimal(row.get_amount)) : null, currency: row.get_cur },
    rate: row.rate ? new Decimal(row.rate).toString() : null,
    rateCode: row.rate_code,
    network: row.network,
    walletAddress: row.wallet_address,
    details: row.details,
    source: row.source,
    client: { telegramId: String(user.id), username: user.username ?? null },
    lockExpiresAt: row.lock_expires_at ? new Date(row.lock_expires_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listDeals(ctx: AppContext, userId: number) {
  const r = await ctx.db.query<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [userId]);
  return r.rows.map(serializeDeal);
}

/** Защита от IDOR: всегда WHERE id = $1 AND user_id = $verified_tg_id */
export async function getDeal(ctx: AppContext, userId: number, dealId: number) {
  const r = await ctx.db.query<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals WHERE id = $1 AND user_id = $2`, [dealId, userId]);
  if (!r.rows[0]) throw new HttpError(404, 'DEAL_NOT_FOUND', 'Заявка не найдена');
  const h = await ctx.db.query<{ to_status: string; created_at: Date }>(
    `SELECT to_status, created_at FROM deal_status_history WHERE deal_id = $1 ORDER BY id`,
    [dealId],
  );
  return { ...serializeDeal(r.rows[0]), history: h.rows.map((x) => ({ status: x.to_status, at: new Date(x.created_at).toISOString() })) };
}

/**
 * Смена статуса. actor='client' — только отмена своей заявки в отменяемом статусе.
 * Для CRM/демо userId может ограничивать доступ (демо — только свои заявки).
 */
export async function changeStatus(
  ctx: AppContext,
  dealId: number,
  to: DealStatus,
  actor: 'client' | 'crm' | 'system' | 'demo',
  opts: { userId?: number } = {},
) {
  const row = await ctx.db.tx(async (q) => {
    const params: unknown[] = [dealId];
    let where = 'id = $1';
    if (opts.userId !== undefined) {
      params.push(opts.userId);
      where += ' AND user_id = $2';
    }
    const cur = await q.query<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals WHERE ${where} FOR UPDATE`, params);
    const d = cur.rows[0];
    if (!d) throw new HttpError(404, 'DEAL_NOT_FOUND', 'Заявка не найдена');
    if (d.status === to) return null; // идемпотентно
    if (actor === 'client' && (to !== 'canceled' || !CLIENT_CANCELABLE.includes(d.status))) {
      throw new HttpError(409, 'NOT_CANCELABLE', 'Эту заявку уже нельзя отменить');
    }
    if (!canTransition(d.status, to)) throw new HttpError(409, 'INVALID_TRANSITION', `Нельзя перевести из ${d.status} в ${to}`);
    // Подтверждение менеджером закрепляет курс на 60 минут с этого момента
    const lockSql = to === 'confirmed' ? `, lock_expires_at = now() + interval '${LOCK_MINUTES} minutes'` : '';
    const up = await q.query<DealRow>(
      `UPDATE deals SET status = $2, updated_at = now()${lockSql} WHERE id = $1 RETURNING ${DEAL_COLUMNS}`,
      [dealId, to],
    );
    await q.query(`INSERT INTO deal_status_history (deal_id, from_status, to_status, actor) VALUES ($1,$2,$3,$4)`, [dealId, d.status, to, actor]);
    if (actor === 'client' || actor === 'system') {
      await enqueueOutbox(q, {
        type: `deal.${to}`,
        externalRef: d.external_ref,
        idempotencyKey: `deal.${to}:${d.external_ref}`,
        payload: { externalRef: d.external_ref, status: to, at: new Date().toISOString() },
      });
    }
    return up.rows[0];
  });
  if (row) await notifyDealStatus(ctx, row);
  return row ? serializeDeal(row) : null;
}

/** Фоновая задача: истёкшие фиксации переводят открытую заявку в expired. */
export async function expireDeals(ctx: AppContext): Promise<number> {
  const r = await ctx.db.query<{ id: number }>(
    `SELECT id FROM deals WHERE status IN ('pending','confirmed') AND lock_expires_at IS NOT NULL AND lock_expires_at < now() LIMIT 50`,
  );
  let n = 0;
  for (const { id } of r.rows) {
    try {
      if (await changeStatus(ctx, id, 'expired', 'system')) n++;
    } catch {
      /* статус мог смениться параллельно */
    }
  }
  return n;
}
