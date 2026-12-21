import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const int = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v && /^\d+$/.test(v) ? Number(v) : def));

const opt = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const EnvSchema = z.object({
  NODE_ENV: z.string().optional().default('development'),
  PORT: int(8080),
  PUBLIC_URL: opt,
  DATABASE_URL: opt,
  TELEGRAM_BOT_TOKEN: opt,
  BOT_WEBHOOK_SECRET: opt,
  BOT_USERNAME: opt,
  RATES_SYNC_SECRET: opt,
  CRM_WEBHOOK_SECRET: opt,
  UPLOADS_SIGNING_SECRET: opt,
  SESSION_SECRET: opt,
  RATES_PROVIDER: z.enum(['simulator', 'push']).optional().default('simulator'),
  RATES_SIMULATOR_INTERVAL_SEC: int(20),
  RATES_STALE_AFTER_SEC: int(180),
  MARKET_FEED: z.enum(['coingecko', 'demo', 'off']).optional().default('coingecko'),
  MARKET_REFRESH_SEC: int(120),
  MARKET_STALE_AFTER_SEC: int(900),
  CRM_API_URL: opt,
  CRM_API_TOKEN: opt,
  INITDATA_MAX_AGE_SEC: int(86400),
  INITDATA_FUTURE_SKEW_SEC: int(300),
  MAX_OPEN_DEALS_PER_USER: int(5),
  MAX_ACTIVE_ALERTS_PER_USER: int(30),
  DEMO_MODE: bool,
  ALLOW_INSECURE_DEV: bool,
  APP_VERSION: opt,
  RAILWAY_GIT_COMMIT_SHA: opt,
  RAILWAY_PUBLIC_DOMAIN: opt,
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = EnvSchema.parse(env);
  const isProd = e.NODE_ENV === 'production';
  // В production небезопасный dev-режим запрещён всегда.
  const insecureDev = !isProd && e.ALLOW_INSECURE_DEV;
  return {
    ...e,
    isProd,
    insecureDev,
    version: e.APP_VERSION ?? e.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev',
    // На Railway домен подставляется автоматически, PUBLIC_URL можно не задавать
    publicUrl: (e.PUBLIC_URL ?? (e.RAILWAY_PUBLIC_DOMAIN ? `https://${e.RAILWAY_PUBLIC_DOMAIN}` : undefined))?.replace(/\/+$/, ''),
  };
}

/** Секреты, которые должны быть разными и не совпадать с токеном бота. */
export function secretProblems(c: Config): string[] {
  const problems: string[] = [];
  const named: [string, string | undefined][] = [
    ['BOT_WEBHOOK_SECRET', c.BOT_WEBHOOK_SECRET],
    ['RATES_SYNC_SECRET', c.RATES_SYNC_SECRET],
    ['CRM_WEBHOOK_SECRET', c.CRM_WEBHOOK_SECRET],
    ['UPLOADS_SIGNING_SECRET', c.UPLOADS_SIGNING_SECRET],
  ];
  const seen = new Map<string, string>();
  for (const [name, val] of named) {
    if (!val) {
      problems.push(`${name} не задан`);
      continue;
    }
    if (val.length < 24) problems.push(`${name} слишком короткий (нужно ≥ 24 символов)`);
    if (c.TELEGRAM_BOT_TOKEN && val === c.TELEGRAM_BOT_TOKEN)
      problems.push(`${name} совпадает с TELEGRAM_BOT_TOKEN`);
    const dup = seen.get(val);
    if (dup) problems.push(`${name} совпадает с ${dup}`);
    seen.set(val, name);
  }
  if (c.SESSION_SECRET && seen.has(c.SESSION_SECRET)) problems.push('SESSION_SECRET совпадает с другим секретом');
  if (!c.TELEGRAM_BOT_TOKEN) problems.push('TELEGRAM_BOT_TOKEN не задан');
  return problems;
}
