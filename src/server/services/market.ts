import type { AppContext } from '../context.js';
import { COINS, fetchCoinGecko, simulateMarket, type FetchLike, type MarketQuote } from '../market/feed.js';

interface Row {
  symbol: string;
  name: string;
  usd: string;
  rub: string | null;
  change_24h: string | null;
  spark: number[] | string;
  source: string;
  fetched_at: string | Date;
}

async function load(ctx: AppContext): Promise<Row[]> {
  return (await ctx.db.query<Row>('SELECT * FROM market_tickers')).rows;
}

const toQuote = (r: Row): MarketQuote => ({
  symbol: r.symbol as MarketQuote['symbol'],
  name: r.name,
  usd: Number(r.usd),
  rub: r.rub === null ? null : Number(r.rub),
  change24h: r.change_24h === null ? null : Number(r.change_24h),
  spark: typeof r.spark === 'string' ? JSON.parse(r.spark) : r.spark,
});

async function save(ctx: AppContext, items: MarketQuote[], source: string) {
  for (const q of items) {
    await ctx.db.query(
      `INSERT INTO market_tickers(symbol, name, usd, rub, change_24h, spark, source, fetched_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7, now())
       ON CONFLICT (symbol) DO UPDATE SET name=EXCLUDED.name, usd=EXCLUDED.usd, rub=EXCLUDED.rub,
         change_24h=EXCLUDED.change_24h, spark=EXCLUDED.spark, source=EXCLUDED.source, fetched_at=now()`,
      [q.symbol, q.name, q.usd, q.rub, q.change24h, JSON.stringify(q.spark), source],
    );
  }
}

/** Опрос источника. Ошибка источника не ломает приложение: остаётся кэш, а без кэша — демо. */
export async function refreshMarket(ctx: AppContext, fetchImpl?: FetchLike): Promise<{ source: string; count: number; error?: string }> {
  const mode = ctx.cfg.MARKET_FEED;
  if (mode === 'off') return { source: 'off', count: 0 };
  const rows = await load(ctx);
  if (mode === 'coingecko') {
    try {
      const items = await fetchCoinGecko(fetchImpl);
      await save(ctx, items, 'coingecko');
      return { source: 'coingecko', count: items.length };
    } catch (e) {
      const error = (e as Error).message;
      // Есть живой кэш — оставляем его стареть честно (табло скроет цены по stale)
      if (rows.some((r) => r.source === 'coingecko')) return { source: 'cache', count: rows.length, error };
      const demo = simulateMarket(rows.map(toQuote));
      await save(ctx, demo, 'demo');
      return { source: 'demo', count: demo.length, error };
    }
  }
  const demo = simulateMarket(rows.map(toQuote));
  await save(ctx, demo, 'demo');
  return { source: 'demo', count: demo.length };
}

/** GET /api/market — справочные курсы. Протухшие значения не отдаём. */
export async function marketBoard(ctx: AppContext, now = Date.now()) {
  const rows = await load(ctx);
  const staleMs = ctx.cfg.MARKET_STALE_AFTER_SEC * 1000;
  let updatedAt = 0;
  let source: string | null = null;
  const items = COINS.map((c) => {
    const r = rows.find((x) => x.symbol === c.symbol);
    if (!r) return { symbol: c.symbol, name: c.name, usd: null, rub: null, change24h: null, spark: [], stale: true };
    const at = new Date(r.fetched_at).getTime();
    updatedAt = Math.max(updatedAt, at);
    source = r.source;
    const stale = now - at > staleMs;
    const q = toQuote(r);
    return stale
      ? { symbol: q.symbol, name: q.name, usd: null, rub: null, change24h: null, spark: [], stale: true }
      : { ...q, stale: false };
  });
  return {
    reference: true,
    source,
    demo: source === 'demo',
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
    staleAfterSec: ctx.cfg.MARKET_STALE_AFTER_SEC,
    items,
  };
}
