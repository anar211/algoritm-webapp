import { z } from 'zod';
import type { Queryable } from '../db/db.js';
import { ALL_CODES, RATE_META, type RateCode } from '../domain/catalog.js';
import { isSpreadInverted, type Step } from '../domain/pricing.js';

export interface RateRow {
  code: RateCode;
  kind: string;
  cur: string;
  label: string;
  buy: string | null;
  sell: string | null;
  buy_steps: Step[];
  sell_steps: Step[];
  decimals: number;
  source: string;
  sent_at: Date | null;
  checked_at: Date;
  updated_at: Date;
}

const num = z.union([z.number(), z.string().regex(/^\d{1,9}(\.\d{1,8})?$/)]).transform((v) => String(v));
const StepSchema = z.object({
  up_to: z.union([z.number().positive(), z.string().regex(/^\d{1,12}(\.\d{1,2})?$/), z.null()]),
  rate: num,
  label: z.string().max(80).optional(),
});

/** Контракт push-эндпоинта POST /api/internal/rates (X-Rates-Secret). */
export const RatesPushSchema = z.object({
  source: z.string().min(1).max(64),
  sentAt: z.iso.datetime().optional(),
  rates: z
    .array(
      z.object({
        code: z.enum(ALL_CODES),
        buy: num.nullable(),
        sell: num.nullable(),
        buySteps: z.array(StepSchema).max(10).optional(),
        sellSteps: z.array(StepSchema).max(10).optional(),
      }),
    )
    .min(1)
    .max(50),
});
export type RatesPush = z.infer<typeof RatesPushSchema>;

export interface RateInput {
  code: RateCode;
  buy: string | null;
  sell: string | null;
  buySteps?: Step[];
  sellSteps?: Step[];
}

export interface UpsertResult {
  changed: RateCode[];
  rejected: { code: RateCode; reason: string }[];
}

/**
 * Записывает пачку котировок. checked_at обновляется всегда (котировка прочитана),
 * updated_at — только если число изменилось. Перевёрнутый спред отклоняется.
 */
export async function upsertRates(q: Queryable, items: RateInput[], source: string, sentAt: Date | null, now = new Date()): Promise<UpsertResult> {
  const res: UpsertResult = { changed: [], rejected: [] };
  for (const it of items) {
    const meta = RATE_META[it.code];
    const buySteps = it.buySteps ?? (it.buy ? [{ up_to: null, rate: it.buy }] : []);
    const sellSteps = it.sellSteps ?? (it.sell ? [{ up_to: null, rate: it.sell }] : []);
    const candidate = { code: it.code, buy: it.buy, sell: it.sell, buy_steps: buySteps, sell_steps: sellSteps };
    try {
      if (meta.kind !== 'ladder' && isSpreadInverted(candidate)) {
        res.rejected.push({ code: it.code, reason: 'INVERTED_SPREAD' });
        continue;
      }
    } catch (e) {
      res.rejected.push({ code: it.code, reason: (e as Error).message });
      continue;
    }
    const r = await q.query<{ changed: boolean }>(
      `INSERT INTO rates (code, kind, cur, label, buy, sell, buy_steps, sell_steps, decimals, source, sent_at, checked_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$12)
       ON CONFLICT (code) DO UPDATE SET
         buy = EXCLUDED.buy, sell = EXCLUDED.sell,
         buy_steps = EXCLUDED.buy_steps, sell_steps = EXCLUDED.sell_steps,
         source = EXCLUDED.source, sent_at = EXCLUDED.sent_at, checked_at = EXCLUDED.checked_at,
         updated_at = CASE
           WHEN rates.buy IS DISTINCT FROM EXCLUDED.buy OR rates.sell IS DISTINCT FROM EXCLUDED.sell
             OR rates.buy_steps IS DISTINCT FROM EXCLUDED.buy_steps OR rates.sell_steps IS DISTINCT FROM EXCLUDED.sell_steps
           THEN EXCLUDED.checked_at ELSE rates.updated_at END
       RETURNING (updated_at = checked_at) AS changed`,
      [it.code, meta.kind, meta.unit, meta.label, it.buy, it.sell, JSON.stringify(buySteps), JSON.stringify(sellSteps), meta.decimals, source, sentAt, now],
    );
    if (r.rows[0]?.changed) res.changed.push(it.code);
  }
  return res;
}

export async function loadRates(q: Queryable): Promise<RateRow[]> {
  const r = await q.query<RateRow>(
    `SELECT code, kind, cur, label, buy::text AS buy, sell::text AS sell, buy_steps, sell_steps, decimals, source, sent_at, checked_at, updated_at
       FROM rates ORDER BY code`,
  );
  return r.rows.map((row) => ({ ...row, buy_steps: row.buy_steps ?? [], sell_steps: row.sell_steps ?? [] }));
}

export async function loadRate(q: Queryable, code: RateCode): Promise<RateRow | null> {
  const r = await q.query<RateRow>(
    `SELECT code, kind, cur, label, buy::text AS buy, sell::text AS sell, buy_steps, sell_steps, decimals, source, sent_at, checked_at, updated_at
       FROM rates WHERE code = $1`,
    [code],
  );
  return r.rows[0] ?? null;
}

export function isFresh(row: Pick<RateRow, 'checked_at'>, staleAfterSec: number, now = Date.now()): boolean {
  return now - new Date(row.checked_at).getTime() <= staleAfterSec * 1000;
}
