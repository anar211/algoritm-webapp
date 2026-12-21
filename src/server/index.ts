import { loadConfig, secretProblems } from './config.js';
import { createPgDb } from './db/db.js';
import { migrate } from './db/migrate.js';
import { createApp } from './app.js';
import { createBotApi, nullBotApi } from './bot/telegram.js';
import { setupBot } from './bot/handlers.js';
import { DryRunCrmAdapter, HttpCrmAdapter, processOutbox } from './crm/adapter.js';
import { SimulatedRatesProvider } from './rates/provider.js';
import { ingestRates } from './services/rates.js';
import { expireDeals } from './services/deals.js';
import { refreshMarket } from './services/market.js';
import type { AppContext } from './context.js';

async function main() {
  const cfg = loadConfig();
  if (!cfg.DATABASE_URL) throw new Error('DATABASE_URL не задан');

  const problems = secretProblems(cfg);
  if (problems.length) console.warn(`[security] ${problems.length} проблем(ы) с секретами: ${problems.join('; ')}`);
  if (cfg.isProd && !cfg.TELEGRAM_BOT_TOKEN) console.error('[security] TELEGRAM_BOT_TOKEN не задан — приватные ручки отвечают 503 (fail-closed)');
  if (cfg.insecureDev) console.warn('[security] ALLOW_INSECURE_DEV включён — только для локальной разработки');

  const db = createPgDb(cfg.DATABASE_URL);
  await migrate(db);

  const ctx: AppContext = {
    cfg,
    db,
    bot: cfg.TELEGRAM_BOT_TOKEN ? createBotApi(cfg.TELEGRAM_BOT_TOKEN) : nullBotApi,
    crm: cfg.CRM_API_URL ? new HttpCrmAdapter(cfg.CRM_API_URL, cfg.CRM_API_TOKEN) : new DryRunCrmAdapter(),
  };
  console.log(`[crm] mode: ${ctx.crm.mode}`);

  const app = createApp(ctx);
  const server = app.listen(cfg.PORT, () => console.log(`[http] listening on :${cfg.PORT} (v${cfg.version})`));

  setupBot(ctx).catch((e) => console.error('[bot] setup failed:', (e as Error).message));

  // ── Фоновые воркеры ────────────────────────────────────────────────
  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await fn();
      } catch (e) {
        console.error(`[worker:${name}]`, (e as Error).message);
      } finally {
        running = false;
      }
    };
    void tick();
    timers.push(setInterval(tick, ms));
  };

  if (cfg.RATES_PROVIDER === 'simulator') {
    const provider = new SimulatedRatesProvider();
    every(cfg.RATES_SIMULATOR_INTERVAL_SEC * 1000, 'rates', async () => {
      const { sentAt, rates } = await provider.fetch();
      await ingestRates(ctx, rates, provider.name, sentAt);
    });
  }
  if (cfg.MARKET_FEED !== 'off') {
    every(Math.max(60, cfg.MARKET_REFRESH_SEC) * 1000, 'market', async () => {
      const r = await refreshMarket(ctx);
      if (r.error) console.warn(`[market] источник недоступен (${r.error}), сейчас: ${r.source}`);
    });
  }
  every(5_000, 'outbox', () => processOutbox(db, ctx.crm));
  every(30_000, 'expire', () => expireDeals(ctx));

  const shutdown = async (sig: string) => {
    console.log(`[app] ${sig}, shutting down`);
    timers.forEach(clearInterval);
    server.close();
    await db.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  console.error('[app] fatal', e);
  process.exit(1);
});
