import type { Config } from './config.js';
import type { Db } from './db/db.js';
import type { BotApi } from './bot/telegram.js';
import type { CrmSyncAdapter } from './crm/adapter.js';

export interface AppContext {
  cfg: Config;
  db: Db;
  bot: BotApi;
  crm: CrmSyncAdapter;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message ?? code);
  }
}
