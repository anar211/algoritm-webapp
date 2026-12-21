import { describe, expect, it } from 'vitest';
import { quote, isSpreadInverted, fxPercent, PricingError } from '../src/server/domain/pricing.js';
import { parseAmount, MoneyError } from '../src/server/domain/money.js';
import { Decimal } from '../src/server/domain/money.js';

// Пример из ТЗ: USD_NEW, ступень от 10 000
const USD = {
  code: 'USD_NEW',
  buy: '85.25',
  sell: '85.70',
  buy_steps: [{ up_to: 9999.99, rate: 85.25 }, { up_to: null, rate: 85.55 }],
  sell_steps: [{ up_to: 9999.99, rate: 85.7 }, { up_to: null, rate: 85.45 }],
};

describe('Расчёт курса', () => {
  it('«Сдаёте» (клиент продаёт $): до 10 000 — базовый курс покупки', () => {
    const q = quote(USD, 'buy', new Decimal('9999'), 'give');
    expect(q.rate).toBe('85.25');
    expect(q.give).toBe('9999.00');
    expect(q.get).toBe('852414.75');
    expect(q.nextStep).toEqual({ from: '10000', rate: '85.55', missing: '1.00' });
  });

  it('«Сдаёте»: от 10 000 — оптовая ступень (курс выше для клиента)', () => {
    const q = quote(USD, 'buy', new Decimal('10000'), 'give');
    expect(q.rate).toBe('85.55');
    expect(q.get).toBe('855500.00');
    expect(q.nextStep).toBeNull();
  });

  it('«Покупаете» (клиент покупает $): опт от 10 000 — курс продажи ниже', () => {
    expect(quote(USD, 'sell', new Decimal('500'), 'get').give).toBe('42850.00');
    const q = quote(USD, 'sell', new Decimal('10000'), 'get');
    expect(q.rate).toBe('85.45');
    expect(q.give).toBe('854500.00');
  });

  it('направление не перепутано: «Сдаёте» использует buy, «Покупаете» — sell', () => {
    expect(quote(USD, 'buy', new Decimal('100'), 'give').rate).toBe('85.25');
    expect(quote(USD, 'sell', new Decimal('100'), 'get').rate).toBe('85.7');
  });

  it('обратный расчёт: клиент вводит рубли, ступень выбирается по сумме в валюте', () => {
    const q = quote(USD, 'sell', new Decimal('857000'), 'give'); // 857000 / 85.45 = 10029.26 → опт
    expect(q.stepIndex).toBe(1);
    expect(q.get).toBe('10029.25');
    const small = quote(USD, 'sell', new Decimal('85700'), 'give');
    expect(small.stepIndex).toBe(0);
    expect(small.get).toBe('1000.00');
  });

  it('округление: выплата клиенту вниз, оплата клиентом вверх', () => {
    const r = { ...USD, buy_steps: [{ up_to: null, rate: '85.333' }], sell_steps: [{ up_to: null, rate: '85.777' }] };
    expect(quote(r, 'buy', new Decimal('1.01'), 'give').get).toBe('86.18'); // 86.18633 → 86.18
    expect(quote(r, 'sell', new Decimal('1.01'), 'get').give).toBe('86.64'); // 86.63477 → 86.64
  });

  it('перевёрнутый спред блокирует расчёт', () => {
    const bad = { ...USD, buy: '86', sell: '85', buy_steps: [], sell_steps: [] };
    expect(isSpreadInverted(bad)).toBe(true);
    expect(() => quote(bad, 'buy', new Decimal('100'), 'give')).toThrow(PricingError);
  });

  it('USDT ⇄ $: разница в процентах', () => {
    expect(fxPercent('0.985')).toBe('−1,50%');
    expect(fxPercent('1.02')).toBe('+2,00%');
  });
});

describe('Защита от некорректных сумм', () => {
  const bad = ['0', '-5', 'NaN', 'Infinity', '1e9', '', 'abc', '10.123', '99999999999999', NaN, Infinity, -1, null, undefined, {}];
  for (const v of bad) {
    it(`отклоняет ${JSON.stringify(v) ?? String(v)}`, () => {
      expect(() => parseAmount(v as any)).toThrow(MoneyError);
    });
  }
  it('принимает «10 000,50» и 1500', () => {
    expect(parseAmount('10 000,50').toFixed(2)).toBe('10000.50');
    expect(parseAmount(1500).toFixed(2)).toBe('1500.00');
  });
  it('потолок MAX_AMOUNT', () => {
    expect(() => parseAmount('1000000001')).toThrow(MoneyError);
  });
});
