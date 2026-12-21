import { z } from 'zod';

/**
 * Справочные курсы криптовалют. Источник — публичный индикатив CoinGecko (без ключа),
 * опрашивается только сервером; клиент видит кэш из БД. Если источник недоступен и кэша нет,
 * работает демо-симулятор, и интерфейс прямо помечает данные как демо.
 */
export const COINS = [
  { symbol: 'BTC', id: 'bitcoin', name: 'Bitcoin' },
  { symbol: 'ETH', id: 'ethereum', name: 'Ethereum' },
  { symbol: 'TON', id: 'the-open-network', name: 'Toncoin' },
] as const;
export type CoinSymbol = (typeof COINS)[number]['symbol'];

export interface MarketQuote {
  symbol: CoinSymbol;
  name: string;
  usd: number;
  rub: number | null;
  change24h: number | null;
  spark: number[];
}

const pos = z.number().finite().positive();
const MarketsSchema = z
  .array(
    z.object({
      id: z.string(),
      current_price: pos,
      price_change_percentage_24h: z.number().finite().nullable().optional(),
      price_change_percentage_24h_in_currency: z.number().finite().nullable().optional(),
      sparkline_in_7d: z.object({ price: z.array(z.number().finite()) }).nullable().optional(),
    }),
  )
  .max(50);
const SimpleSchema = z.record(z.string(), z.object({ rub: pos.optional() }));

const BASE = 'https://api.coingecko.com/api/v3';

/** Последние 24 часовые точки, прореженные до n значений — для мини-графика. */
export function sparkLast24h(points: number[], n = 24): number[] {
  const tail = points.filter((p) => Number.isFinite(p) && p > 0).slice(-24);
  if (tail.length <= n) return tail.map(round);
  const step = (tail.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => round(tail[Math.round(i * step)]));
}
const round = (v: number) => Number(v.toPrecision(8));

export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function getJson(fetchImpl: FetchLike, url: string, timeoutMs: number): Promise<unknown> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { signal: ac.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

export async function fetchCoinGecko(fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 8000): Promise<MarketQuote[]> {
  const ids = COINS.map((c) => c.id).join(',');
  const [marketsRaw, simpleRaw] = await Promise.all([
    getJson(fetchImpl, `${BASE}/coins/markets?vs_currency=usd&ids=${ids}&sparkline=true&price_change_percentage=24h`, timeoutMs),
    getJson(fetchImpl, `${BASE}/simple/price?ids=${ids}&vs_currencies=rub`, timeoutMs).catch(() => ({})),
  ]);
  const markets = MarketsSchema.parse(marketsRaw);
  const simple = SimpleSchema.safeParse(simpleRaw);
  const out: MarketQuote[] = [];
  for (const c of COINS) {
    const m = markets.find((x) => x.id === c.id);
    if (!m) continue;
    const ch = m.price_change_percentage_24h_in_currency ?? m.price_change_percentage_24h ?? null;
    out.push({
      symbol: c.symbol,
      name: c.name,
      usd: m.current_price,
      rub: simple.success ? (simple.data[c.id]?.rub ?? null) : null,
      change24h: ch === null ? null : Math.round(ch * 100) / 100,
      spark: sparkLast24h(m.sparkline_in_7d?.price ?? []),
    });
  }
  if (out.length === 0) throw new Error('пустой ответ источника');
  return out;
}

/** Демо-симулятор: случайное блуждание от прошлых значений (или от условных стартовых). */
const DEMO_START: Record<CoinSymbol, number> = { BTC: 90_000, ETH: 3_000, TON: 3 };
export function simulateMarket(prev: MarketQuote[], usdRub = 85, rnd: () => number = Math.random): MarketQuote[] {
  return COINS.map((c) => {
    const p = prev.find((x) => x.symbol === c.symbol);
    const base = p?.usd ?? DEMO_START[c.symbol];
    const spark = p?.spark.length ? [...p.spark] : Array.from({ length: 24 }, (_, i) => base * (1 + Math.sin(i / 3) * 0.01));
    const next = round(base * (1 + (rnd() - 0.5) * 0.004));
    spark.push(next);
    while (spark.length > 24) spark.shift();
    const first = spark[0];
    return {
      symbol: c.symbol,
      name: c.name,
      usd: next,
      rub: round(next * usdRub),
      change24h: Math.round(((next - first) / first) * 10000) / 100,
      spark: spark.map(round),
    };
  });
}
