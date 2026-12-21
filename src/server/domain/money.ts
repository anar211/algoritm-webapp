import { Decimal } from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export { Decimal };

export const MAX_AMOUNT = new Decimal('1000000000'); // жёсткий потолок любой суммы

/** Строгий разбор денежной суммы из строки/числа: без NaN, Infinity, экспонент и отрицательных. */
export function parseAmount(input: unknown, maxDecimals = 2): Decimal {
  let s: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new MoneyError('NOT_FINITE');
    s = String(input);
  } else if (typeof input === 'string') {
    s = input.trim().replace(/\s+/g, '').replace(',', '.');
  } else {
    throw new MoneyError('NOT_A_NUMBER');
  }
  if (!/^\d{1,13}(\.\d+)?$/.test(s)) throw new MoneyError('NOT_A_NUMBER');
  const d = new Decimal(s);
  if (d.decimalPlaces() > maxDecimals) throw new MoneyError('TOO_PRECISE');
  if (d.lte(0)) throw new MoneyError('NOT_POSITIVE');
  if (d.gt(MAX_AMOUNT)) throw new MoneyError('TOO_LARGE');
  return d;
}

export class MoneyError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

/** Сумма к выплате клиенту округляется вниз, к оплате клиентом — вверх (до копейки/цента). */
export const payout = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_DOWN);
export const charge = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_UP);
export const fmt2 = (d: Decimal) => d.toFixed(2);
