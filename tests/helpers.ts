import { PGlite } from '@electric-sql/pglite';
import type { Db, Queryable } from '../src/server/db/db.js';
import { migrate } from '../src/server/db/migrate.js';
import { loadConfig } from '../src/server/config.js';
import type { AppContext } from '../src/server/context.js';
import { DryRunCrmAdapter } from '../src/server/crm/adapter.js';
import type { BotApi } from '../src/server/bot/telegram.js';
import { SimulatedRatesProvider } from '../src/server/rates/provider.js';
import { ingestRates } from '../src/server/services/rates.js';

export const BOT_TOKEN = '123456789:TEST-token-for-unit-tests-only_xx';

/** Настоящий PostgreSQL (WASM) в памяти: те же SQL, что и в проде, без внешней БД. */
export function createPgliteDb(): Db {
  const pg = new PGlite();
  const run = (q: { query: PGlite['query']; exec: PGlite['exec'] }) => async (text: string, params?: unknown[]) => {
    if (!params || params.length === 0) {
      const res = await q.exec(text);
      const last = res[res.length - 1];
      return { rows: (last?.rows ?? []) as any[], rowCount: last?.affectedRows ?? last?.rows?.length ?? 0 };
    }
    const r = await q.query(text, params as any[]);
    return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length };
  };
  return {
    query: run(pg) as Queryable['query'],
    tx: (fn) => pg.transaction((t) => fn({ query: run(t as any) as Queryable['query'] })),
    close: () => pg.close(),
  };
}

export function sentMessages(bot: BotApi & { calls: { method: string; payload: any }[] }) {
  return bot.calls.filter((c) => c.method === 'sendMessage');
}

export async function createTestContext(env: Record<string, string> = {}) {
  const db = createPgliteDb();
  await migrate(db, undefined, () => undefined);
  const calls: { method: string; payload: any }[] = [];
  const bot = { calls, async call(method: string, payload: any) { calls.push({ method, payload }); return true as any; } };
  const cfg = loadConfig({
    NODE_ENV: 'production',
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    PUBLIC_URL: 'https://algoritm.example.app',
    BOT_WEBHOOK_SECRET: 'webhook-secret-0123456789abcdef',
    RATES_SYNC_SECRET: 'rates-secret-0123456789abcdefgh',
    CRM_WEBHOOK_SECRET: 'crm-secret-0123456789abcdefghijk',
    UPLOADS_SIGNING_SECRET: 'uploads-secret-0123456789abcdef',
    SESSION_SECRET: 'session-secret-0123456789abcdefg',
    DEMO_MODE: 'true',
    ...env,
  } as any);
  const ctx: AppContext & { bot: typeof bot } = { cfg, db, bot, crm: new DryRunCrmAdapter() };
  return ctx;
}

export async function seedRates(ctx: AppContext) {
  const p = new SimulatedRatesProvider(() => 0.5, 0);
  const { sentAt, rates } = await p.fetch();
  await ingestRates(ctx, rates, 'test', sentAt);
}
