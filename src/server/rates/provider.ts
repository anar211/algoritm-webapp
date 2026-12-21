import { Decimal } from '../domain/money.js';
import type { RateCode } from '../domain/catalog.js';
import type { RateInput } from './repository.js';
import type { Step } from '../domain/pricing.js';

/**
 * RatesProvider — источник котировок для pull-режима.
 * Реальный поставщик реализует тот же интерфейс (HTTP/WebSocket/очередь),
 * а push-режим идёт через POST /api/internal/rates.
 */
export interface RatesProvider {
  readonly name: string;
  /** Прочитать текущие котировки. sentAt — время отправки источником (heartbeat). */
  fetch(): Promise<{ sentAt: Date; rates: RateInput[] }>;
}

interface Base {
  mid: number;
  halfSpread: number; // доля от mid
  wholesaleBonus: number; // улучшение курса от 10 000, доля
  decimals: number;
}

const BASES: Partial<Record<RateCode, Base>> = {
  USD_NEW: { mid: 85.48, halfSpread: 0.0026, wholesaleBonus: 0.0035, decimals: 2 },
  USD_OLD: { mid: 84.85, halfSpread: 0.003, wholesaleBonus: 0.0035, decimals: 2 },
  EUR: { mid: 91.98, halfSpread: 0.003, wholesaleBonus: 0.003, decimals: 2 },
  EUR_500: { mid: 91.42, halfSpread: 0.0035, wholesaleBonus: 0.003, decimals: 2 },
  USDT_RUB: { mid: 87.56, halfSpread: 0.0038, wholesaleBonus: 0.0005, decimals: 4 },
};

// USDT ⇄ наличные $/€: курс в $ (€) за 1 USDT, без пересчёта в рубли
const FX: Partial<Record<RateCode, { buy: number; sell: number }>> = {
  USDT_USD: { buy: 0.985, sell: 1.012 },
  USDT_EUR: { buy: 0.905, sell: 0.934 },
};

const LADDERS: Partial<Record<RateCode, number>> = { WORN_USD: 85.4, WORN_EUR: 91.9, WORN_GBP: 107.5, WORN_CHF: 96.2 };

/**
 * Реалистичный симулятор: случайное блуждание mid, спред, оптовые ступени, «тихий рынок»
 * (часть тиков цена не меняется — checked_at растёт, updated_at стоит).
 */
export class SimulatedRatesProvider implements RatesProvider {
  readonly name = 'simulator';
  private drift: Record<string, number> = {};

  constructor(private readonly rnd: () => number = Math.random, private readonly quietShare = 0.5) {}

  async fetch(): Promise<{ sentAt: Date; rates: RateInput[] }> {
    const moved = this.rnd() > this.quietShare;
    if (moved) {
      for (const code of Object.keys(BASES)) {
        const d = (this.drift[code] ?? 0) + (this.rnd() - 0.5) * 0.0016;
        this.drift[code] = Math.max(-0.015, Math.min(0.015, d)); // не уплываем далеко
      }
    }
    const out: RateInput[] = [];
    for (const [code, b] of Object.entries(BASES) as [RateCode, Base][]) {
      const mid = b.mid * (1 + (this.drift[code] ?? 0));
      const buy = mid * (1 - b.halfSpread);
      const sell = mid * (1 + b.halfSpread);
      const r = (x: number) => new Decimal(x).toDecimalPlaces(b.decimals).toString();
      const wb = (x: number) => r(x * (1 + b.wholesaleBonus));
      const ws = (x: number) => r(x * (1 - b.wholesaleBonus));
      const lbl = code === 'USDT_RUB' ? ['базовый курс', 'от 10 000 — лучше на 0,05%'] : ['до 10 000', 'от 10 000'];
      const buySteps: Step[] = [
        { up_to: 9999.99, rate: r(buy), label: lbl[0] },
        { up_to: null, rate: wb(buy), label: lbl[1] },
      ];
      const sellSteps: Step[] = [
        { up_to: 9999.99, rate: r(sell), label: lbl[0] },
        { up_to: null, rate: ws(sell), label: lbl[1] },
      ];
      out.push({ code, buy: r(buy), sell: r(sell), buySteps, sellSteps });
    }
    for (const [code, fx] of Object.entries(FX) as [RateCode, { buy: number; sell: number }][]) {
      const j = moved ? (this.rnd() - 0.5) * 0.002 : 0;
      const buy = new Decimal(fx.buy + j).toDecimalPlaces(4).toString();
      const sell = new Decimal(fx.sell + j).toDecimalPlaces(4).toString();
      out.push({ code, buy, sell });
    }
    for (const [code, base] of Object.entries(LADDERS) as [RateCode, number][]) {
      const m = 1 + (this.drift.USD_NEW ?? 0);
      const s = (k: number) => new Decimal(base * m * k).toDecimalPlaces(2).toString();
      out.push({
        code,
        buy: s(0.845),
        sell: null,
        buySteps: [
          { up_to: 300, rate: s(0.845), label: 'до 300' },
          { up_to: 1000, rate: s(0.88), label: '300–1 000' },
          { up_to: 10000, rate: s(0.915), label: '1 000–10 000' },
          { up_to: null, rate: s(0.927), label: 'от 10 000' },
        ],
        sellSteps: [],
      });
    }
    return { sentAt: new Date(Date.now() - Math.floor(this.rnd() * 1500)), rates: out };
  }
}
