import { Decimal, charge, payout, fmt2 } from './money.js';

/**
 * Модель курса со стороны клиента:
 *  side = 'buy'  → «Сдаёте»: клиент отдаёт unit (USD/EUR/USDT), получает quote (₽/$/€). Курс — наш курс покупки.
 *  side = 'sell' → «Покупаете»: клиент отдаёт quote, получает unit. Курс — наш курс продажи.
 * Ступени всегда считаются по сумме в unit (у.е./USDT): «от 10 000».
 */
export type Side = 'buy' | 'sell';

export interface Step {
  up_to: number | string | null; // включительно; null — без верхней границы
  rate: number | string;
  label?: string;
}

export interface RateRowLike {
  code: string;
  buy: string | null;
  sell: string | null;
  buy_steps: Step[];
  sell_steps: Step[];
}

export interface Quote {
  side: Side;
  rate: string; // применённый курс
  stepIndex: number;
  base: string; // сумма в unit (по ней выбрана ступень)
  give: string;
  get: string;
  nextStep: { from: string; rate: string; missing: string } | null; // подсказка «до порога»
}

export class PricingError extends Error {
  constructor(public readonly code: 'NO_RATE' | 'INVERTED_SPREAD' | 'BAD_STEPS') {
    super(code);
  }
}

export function normalizeSteps(steps: Step[] | null | undefined, fallbackRate: string | null): { upTo: Decimal | null; rate: Decimal }[] {
  const list = (steps && steps.length ? steps : fallbackRate ? [{ up_to: null, rate: fallbackRate }] : []).map((s) => ({
    upTo: s.up_to === null || s.up_to === undefined ? null : new Decimal(s.up_to),
    rate: new Decimal(s.rate),
  }));
  if (!list.length) throw new PricingError('NO_RATE');
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.rate.isFinite() || s.rate.lte(0)) throw new PricingError('BAD_STEPS');
    if (s.upTo === null && i !== list.length - 1) throw new PricingError('BAD_STEPS');
    if (i > 0 && s.upTo !== null && list[i - 1].upTo !== null && s.upTo.lte(list[i - 1].upTo!)) throw new PricingError('BAD_STEPS');
  }
  if (list[list.length - 1].upTo !== null) list.push({ upTo: null, rate: list[list.length - 1].rate });
  return list;
}

export function pickStepIndex(steps: { upTo: Decimal | null }[], base: Decimal): number {
  for (let i = 0; i < steps.length; i++) {
    const up = steps[i].upTo;
    if (up === null || base.lte(up)) return i;
  }
  return steps.length - 1;
}

/**
 * Перевёрнутый спред: базовый курс покупки («Сдаёте») не может быть выше базового курса продажи («Покупаете»).
 * Сравниваем базовые ступени (как в контракте ТЗ: оптовые ступени могут сближаться и пересекаться —
 * это решение поставщика курсов, а не ошибка данных).
 */
export function isSpreadInverted(row: RateRowLike): boolean {
  if (row.buy === null || row.sell === null) return false;
  const b = new Decimal(row.buy);
  const s = new Decimal(row.sell);
  if (!b.isFinite() || !s.isFinite()) return true;
  return b.gt(s);
}

/**
 * Авторитетный расчёт на сервере.
 * amountField: 'give' — клиент ввёл, сколько отдаёт; 'get' — сколько хочет получить.
 */
export function quote(row: RateRowLike, side: Side, amount: Decimal, amountField: 'give' | 'get'): Quote {
  const rawRate = side === 'buy' ? row.buy : row.sell;
  if (rawRate === null) throw new PricingError('NO_RATE');
  if (isSpreadInverted(row)) throw new PricingError('INVERTED_SPREAD');
  const steps = normalizeSteps(side === 'buy' ? row.buy_steps : row.sell_steps, rawRate);

  // unit-сторона: при 'buy' клиент отдаёт unit, при 'sell' — получает unit
  const amountIsUnit = (side === 'buy' && amountField === 'give') || (side === 'sell' && amountField === 'get');

  let base: Decimal;
  let idx: number;
  if (amountIsUnit) {
    base = amount;
    idx = pickStepIndex(steps, base);
  } else {
    // Обратный пересчёт из суммы в quote-валюте: ищем ступень, в которую попадает получившийся base
    idx = -1;
    base = amount;
    for (let i = 0; i < steps.length; i++) {
      const b = side === 'buy' ? charge(amount.div(steps[i].rate)) : payout(amount.div(steps[i].rate));
      const lo = i === 0 ? new Decimal(0) : steps[i - 1].upTo!;
      const hi = steps[i].upTo;
      if (b.gt(lo) && (hi === null || b.lte(hi))) {
        idx = i;
        base = b;
        break;
      }
      if (i === 0) base = b; // если попали «в щель» между ступенями — считаем от базовой ступени вперёд
    }
    if (idx === -1) idx = pickStepIndex(steps, base);
  }

  const rate = steps[idx].rate;
  const quoteAmount = base.mul(rate);
  // buy: клиент получает quote → выплата вниз; sell: клиент платит quote → вверх
  const give = side === 'buy' ? base : charge(quoteAmount);
  const get = side === 'buy' ? payout(quoteAmount) : base;

  let nextStep: Quote['nextStep'] = null;
  if (idx < steps.length - 1 && steps[idx].upTo !== null) {
    const from = steps[idx].upTo!.plus('0.01').toDecimalPlaces(0, Decimal.ROUND_UP);
    nextStep = { from: from.toFixed(0), rate: steps[idx + 1].rate.toString(), missing: fmt2(from.minus(base)) };
  }

  return {
    side,
    rate: rate.toString(),
    stepIndex: idx,
    base: fmt2(base),
    give: fmt2(give),
    get: fmt2(get),
    nextStep,
  };
}

/** Разница USDT ⇄ наличные $/€ в процентах: 0.985 → «−1,50%», 1.02 → «+2,00%». */
export function fxPercent(rate: string | number): string {
  const p = new Decimal(rate).minus(1).mul(100).toDecimalPlaces(2);
  return (p.gte(0) ? '+' : '−') + p.abs().toFixed(2).replace('.', ',') + '%';
}
