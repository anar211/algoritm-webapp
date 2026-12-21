import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server/app.js';
import { createTestContext } from './helpers.js';
import { marketBoard, refreshMarket } from '../src/server/services/market.js';
import { sparkLast24h, type FetchLike } from '../src/server/market/feed.js';

const okFetch: FetchLike = async (url) => ({
  ok: true,
  status: 200,
  json: async () =>
    url.includes('/coins/markets')
      ? [
          { id: 'bitcoin', current_price: 91000.5, price_change_percentage_24h: 1.234, sparkline_in_7d: { price: Array.from({ length: 168 }, (_, i) => 90000 + i) } },
          { id: 'ethereum', current_price: 3100, price_change_percentage_24h: -2.5, sparkline_in_7d: { price: [3000, 3050, 3100] } },
          { id: 'the-open-network', current_price: 3.2, price_change_percentage_24h: null, sparkline_in_7d: null },
        ]
      : { bitcoin: { rub: 7_800_000 }, ethereum: { rub: 265_000 }, 'the-open-network': { rub: 275 } },
});
const failFetch: FetchLike = async () => ({ ok: false, status: 429, json: async () => ({}) });
const badFetch: FetchLike = async () => ({ ok: true, status: 200, json: async () => [{ id: 'bitcoin', current_price: -5 }] });

describe('Справочные курсы крипты', () => {
  it('мини-график берёт последние 24 часа', () => {
    const s = sparkLast24h(Array.from({ length: 168 }, (_, i) => i + 1));
    expect(s).toHaveLength(24);
    expect(s[0]).toBe(145);
    expect(s[23]).toBe(168);
  });

  it('живой источник: значения в $ и ₽, изменение за 24 ч, отдаются через /api/market', async () => {
    const ctx = await createTestContext();
    const r = await refreshMarket(ctx, okFetch);
    expect(r).toMatchObject({ source: 'coingecko', count: 3 });
    const res = await request(createApp(ctx)).get('/api/market');
    expect(res.status).toBe(200);
    expect(res.body.reference).toBe(true);
    expect(res.body.demo).toBe(false);
    const btc = res.body.items.find((x: any) => x.symbol === 'BTC');
    expect(btc).toMatchObject({ usd: 91000.5, rub: 7800000, change24h: 1.23, stale: false });
    expect(btc.spark).toHaveLength(24);
    expect(res.body.items.find((x: any) => x.symbol === 'TON').change24h).toBeNull();
  });

  it('без источника и без кэша — демо-данные с явной пометкой', async () => {
    const ctx = await createTestContext();
    const r = await refreshMarket(ctx, failFetch);
    expect(r.source).toBe('demo');
    const b = await marketBoard(ctx);
    expect(b.demo).toBe(true);
    expect(b.items.every((x) => typeof x.usd === 'number')).toBe(true);
  });

  it('сбой источника не затирает живой кэш, а невалидный ответ отклоняется', async () => {
    const ctx = await createTestContext();
    await refreshMarket(ctx, okFetch);
    expect((await refreshMarket(ctx, failFetch)).source).toBe('cache');
    expect((await refreshMarket(ctx, badFetch)).source).toBe('cache');
    const b = await marketBoard(ctx);
    expect(b.source).toBe('coingecko');
    expect(b.items.find((x) => x.symbol === 'BTC')!.usd).toBe(91000.5);
  });

  it('протухшие значения не показываются', async () => {
    const ctx = await createTestContext();
    await refreshMarket(ctx, okFetch);
    const later = Date.now() + (ctx.cfg.MARKET_STALE_AFTER_SEC + 5) * 1000;
    const b = await marketBoard(ctx, later);
    expect(b.items.every((x) => x.stale && x.usd === null)).toBe(true);
  });
});
