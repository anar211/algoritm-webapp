import type { AppContext } from '../context.js';
import { RATE_META, type RateCode } from '../domain/catalog.js';
import { Decimal } from '../domain/money.js';
import { fxPercent, isSpreadInverted, type Step } from '../domain/pricing.js';
import { isFresh, loadRates, upsertRates, type RateInput, type RateRow } from '../rates/repository.js';
import { checkAlerts } from './alerts.js';
import { LOCK_MINUTES } from './deals.js';

const n = (v: string | number | null) => (v === null ? null : Number(new Decimal(v).toString()));
const steps = (s: Step[]) => s.map((x) => ({ up_to: x.up_to === null ? null : Number(x.up_to), rate: Number(x.rate), ...(x.label ? { label: x.label } : {}) }));

/** Приём котировок (push или pull) + проверка триггеров алертов. */
export async function ingestRates(ctx: AppContext, items: RateInput[], source: string, sentAt: Date | null) {
  const res = await upsertRates(ctx.db, items, source, sentAt);
  if (res.rejected.length) console.warn('[rates] rejected', res.rejected);
  const triggered = res.changed.length ? await checkAlerts(ctx, res.changed) : 0;
  return { ...res, alertsTriggered: triggered };
}

function rowState(ctx: AppContext, r: RateRow, now: number) {
  const fresh = isFresh(r, ctx.cfg.RATES_STALE_AFTER_SEC, now);
  let inverted = false;
  try {
    inverted = r.kind !== 'ladder' && isSpreadInverted(r);
  } catch {
    inverted = true;
  }
  // Протухший курс или перевёрнутый спред — не показываем ложную «живую» цену
  const show = fresh && !inverted;
  return { fresh, inverted, show };
}

/** GET /api/rates — табло курсов. */
export async function ratesBoard(ctx: AppContext) {
  const rows = await loadRates(ctx.db);
  const now = Date.now();
  const rates: Record<string, unknown> = {};
  const tiers: Record<string, unknown> = {};
  const usdt: Record<string, unknown> = {};
  const ladders: Record<string, unknown> = {};
  let updatedAt = 0;
  let lastCheckedAt = 0;
  let allFresh = rows.length > 0;
  for (const r of rows) {
    const st = rowState(ctx, r, now);
    const checked = new Date(r.checked_at).getTime();
    const updated = new Date(r.updated_at).getTime();
    lastCheckedAt = Math.max(lastCheckedAt, checked);
    if (r.kind !== 'ladder') {
      updatedAt = Math.max(updatedAt, updated);
      if (!st.fresh) allFresh = false;
    }
    const base = {
      label: r.label,
      cur: r.cur,
      fresh: st.fresh,
      stale: !st.fresh,
      inverted: st.inverted,
      checkedAt: new Date(r.checked_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
    };
    const buy = st.show ? n(r.buy) : null;
    const sell = st.show ? n(r.sell) : null;
    if (r.kind === 'cash') {
      rates[r.code] = { ...base, buy, sell };
      tiers[r.code] = st.show ? { buy: { steps: steps(r.buy_steps) }, sell: { steps: steps(r.sell_steps) } } : null;
    } else if (r.kind === 'usdt' || r.kind === 'usdt_fx') {
      usdt[r.code] = {
        ...base,
        quote: RATE_META[r.code as RateCode].quote,
        buy,
        sell,
        ...(r.kind === 'usdt_fx' && st.show ? { buyPct: fxPercent(r.buy!), sellPct: fxPercent(r.sell!) } : {}),
        tiers: st.show ? { buy: { steps: steps(r.buy_steps) }, sell: { steps: steps(r.sell_steps) } } : null,
      };
    } else {
      ladders[r.cur] = { fresh: st.fresh, checkedAt: base.checkedAt, label: r.label, steps: st.show ? steps(r.buy_steps) : [] };
    }
  }
  return {
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
    lastCheckedAt: lastCheckedAt ? new Date(lastCheckedAt).toISOString() : null,
    fresh: allFresh,
    staleAfterSec: ctx.cfg.RATES_STALE_AFTER_SEC,
    lockMinutes: LOCK_MINUTES,
    disclaimer: 'Курсы не являются публичной офертой',
    rates,
    tiers,
    usdt,
    ladders,
  };
}

/** GET /api/usdt/quote — контракт для USDT ⇄ ₽ из ТЗ. */
export async function usdtQuote(ctx: AppContext) {
  const rows = await loadRates(ctx.db);
  const r = rows.find((x) => x.code === 'USDT_RUB');
  if (!r) return { clientSells: null, clientBuys: null };
  const st = rowState(ctx, r, Date.now());
  const side = (code: string, rate: string | null, s: Step[]) => ({
    code,
    rate: st.show ? n(rate) : null,
    rateDecimals: 4,
    rateUnit: 'RUB_PER_UNIT',
    lockMinutes: LOCK_MINUTES,
    lockState: 'promised',
    stale: !st.fresh,
    fresh: st.fresh,
    checkedAt: new Date(r.checked_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    steps: st.show ? steps(s) : [],
  });
  return {
    clientSells: side('usdt.buy', r.buy, r.buy_steps),
    clientBuys: side('usdt.sell', r.sell, r.sell_steps),
  };
}

export async function ratesHealth(ctx: AppContext) {
  const rows = await loadRates(ctx.db);
  const core = rows.filter((r) => r.kind !== 'ladder');
  const last = core.reduce((m, r) => Math.max(m, new Date(r.checked_at).getTime()), 0);
  return {
    fresh: core.length > 0 && core.every((r) => isFresh(r, ctx.cfg.RATES_STALE_AFTER_SEC)),
    lastCheckedAt: last ? new Date(last).toISOString() : null,
  };
}
