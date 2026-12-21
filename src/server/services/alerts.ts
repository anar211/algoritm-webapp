import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import { CASH_CODES, RATE_META, type RateCode } from '../domain/catalog.js';
import { Decimal } from '../domain/money.js';
import { isFresh, loadRate } from '../rates/repository.js';
import { notifyAlert } from './notify.js';

/** Алерты — только для курсов в рублях (наличные и USDT ⇄ ₽). */
export const ALERT_CODES = [...CASH_CODES, 'USDT_RUB'] as const;

export const CreateAlertSchema = z.object({
  code: z.enum(ALERT_CODES),
  side: z.enum(['buy', 'sell']),
  target: z.union([z.string().regex(/^\d{1,6}([.,]\d{1,4})?$/), z.number().positive().finite()]),
});

interface AlertRow {
  id: number;
  rate_code: RateCode;
  side: 'buy' | 'sell';
  direction: 'above' | 'below';
  target: string;
  active: boolean;
  created_at: Date;
  triggered_at: Date | null;
  triggered_rate: string | null;
}

const serialize = (a: AlertRow) => ({
  id: a.id,
  code: a.rate_code,
  label: RATE_META[a.rate_code]?.label ?? a.rate_code,
  side: a.side,
  direction: a.direction,
  target: new Decimal(a.target).toString(),
  active: a.active,
  createdAt: new Date(a.created_at).toISOString(),
  triggeredAt: a.triggered_at ? new Date(a.triggered_at).toISOString() : null,
  triggeredRate: a.triggered_rate ? new Decimal(a.triggered_rate).toString() : null,
});

const COLS = `id, rate_code, side, direction, target::text AS target, active, created_at, triggered_at, triggered_rate::text AS triggered_rate`;

export async function listAlerts(ctx: AppContext, userId: number) {
  const r = await ctx.db.query<AlertRow>(`SELECT ${COLS} FROM rate_alerts WHERE user_id = $1 ORDER BY active DESC, created_at DESC LIMIT 100`, [userId]);
  return r.rows.map(serialize);
}

export async function createAlert(ctx: AppContext, userId: number, input: z.infer<typeof CreateAlertSchema>) {
  const target = new Decimal(String(input.target).replace(',', '.'));
  if (!target.isFinite() || target.lte(0) || target.gt(1_000_000)) throw new HttpError(422, 'INVALID_TARGET', 'Некорректный курс');
  const row = await loadRate(ctx.db, input.code);
  if (!row || !isFresh(row, ctx.cfg.RATES_STALE_AFTER_SEC)) throw new HttpError(409, 'RATES_STALE', 'Курс обновляется, попробуйте позже');
  const current = new Decimal((input.side === 'buy' ? row.buy : row.sell) ?? '0');
  if (current.eq(target)) throw new HttpError(422, 'TARGET_EQUALS_CURRENT', 'Курс уже на этом уровне');
  const direction = target.gt(current) ? 'above' : 'below';
  return ctx.db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`alert:${userId}`]);
    const n = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM rate_alerts WHERE user_id = $1 AND active`, [userId]);
    if (n.rows[0].n >= ctx.cfg.MAX_ACTIVE_ALERTS_PER_USER) {
      throw new HttpError(429, 'TOO_MANY_ALERTS', `Можно держать не больше ${ctx.cfg.MAX_ACTIVE_ALERTS_PER_USER} активных уведомлений`, { retryAfter: 3600 });
    }
    const r = await q.query<AlertRow>(
      `INSERT INTO rate_alerts (user_id, rate_code, side, direction, target) VALUES ($1,$2,$3,$4,$5) RETURNING ${COLS}`,
      [userId, input.code, input.side, direction, target.toString()],
    );
    return serialize(r.rows[0]);
  });
}

export async function deleteAlert(ctx: AppContext, userId: number, id: number) {
  const r = await ctx.db.query(`DELETE FROM rate_alerts WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!r.rowCount) throw new HttpError(404, 'ALERT_NOT_FOUND', 'Уведомление не найдено');
}

/** После обновления курсов: атомарно «срабатываем» алерты (UPDATE … RETURNING) и шлём уведомления. */
export async function checkAlerts(ctx: AppContext, codes: string[]): Promise<number> {
  const relevant = codes.filter((c) => (ALERT_CODES as readonly string[]).includes(c));
  if (!relevant.length) return 0;
  const r = await ctx.db.query<{ id: number; user_id: number; rate_code: RateCode; side: 'buy' | 'sell'; target: string; current: string }>(
    `UPDATE rate_alerts a SET active = false, triggered_at = now(),
            triggered_rate = CASE WHEN a.side = 'buy' THEN r.buy ELSE r.sell END
       FROM rates r
      WHERE a.active AND r.code = a.rate_code AND a.rate_code = ANY($1)
        AND ((a.direction = 'above' AND (CASE WHEN a.side='buy' THEN r.buy ELSE r.sell END) >= a.target)
          OR (a.direction = 'below' AND (CASE WHEN a.side='buy' THEN r.buy ELSE r.sell END) <= a.target))
      RETURNING a.id, a.user_id, a.rate_code, a.side, a.target::text AS target, a.triggered_rate::text AS current`,
    [relevant],
  );
  for (const a of r.rows) {
    await notifyAlert(
      ctx,
      a.user_id,
      RATE_META[a.rate_code].label,
      a.side === 'buy' ? 'Сдаёте' : 'Покупаете',
      new Decimal(a.current).toString(),
      new Decimal(a.target).toString(),
    );
  }
  return r.rows.length;
}
