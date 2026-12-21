import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface VerifiedInitData {
  user: TelegramUser;
  authDate: number; // unix seconds
  startParam?: string;
  queryId?: string;
}

export type InitDataError =
  | 'MISSING'
  | 'MALFORMED'
  | 'NO_HASH'
  | 'BAD_SIGNATURE'
  | 'NO_AUTH_DATE'
  | 'EXPIRED'
  | 'FROM_FUTURE'
  | 'NO_USER';

export class InitDataValidationError extends Error {
  constructor(public readonly code: InitDataError) {
    super(`initData invalid: ${code}`);
  }
}

export interface VerifyOptions {
  botToken: string;
  maxAgeSec: number; // окно свежести auth_date (защита от replay)
  futureSkewSec?: number; // допуск рассинхрона часов в будущее
  now?: number; // unix seconds, для тестов
}

/** secret_key = HMAC_SHA256(key="WebAppData", msg=bot_token) */
export function webAppSecretKey(botToken: string): Buffer {
  return createHmac('sha256', 'WebAppData').update(botToken).digest();
}

/** data_check_string: все поля кроме hash, отсортированы по ключу, `key=value` через \n */
export function dataCheckString(params: URLSearchParams): string {
  const pairs: string[] = [];
  for (const [k, v] of params.entries()) if (k !== 'hash') pairs.push(`${k}=${v}`);
  return pairs.sort().join('\n');
}

/**
 * Официальный алгоритм проверки Telegram Mini App initData.
 * Хэш сравнивается constant-time. Идентичность берётся ТОЛЬКО отсюда.
 */
export function verifyInitData(raw: string | undefined | null, opts: VerifyOptions): VerifiedInitData {
  if (!raw || typeof raw !== 'string') throw new InitDataValidationError('MISSING');
  if (raw.length > 8192) throw new InitDataValidationError('MALFORMED');

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    throw new InitDataValidationError('MALFORMED');
  }
  // Повторяющиеся ключи — признак подделки
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) throw new InitDataValidationError('MALFORMED');

  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) throw new InitDataValidationError('NO_HASH');

  const expected = createHmac('sha256', webAppSecretKey(opts.botToken)).update(dataCheckString(params)).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new InitDataValidationError('BAD_SIGNATURE');
  }

  const authDateRaw = params.get('auth_date');
  if (!authDateRaw || !/^\d{1,12}$/.test(authDateRaw)) throw new InitDataValidationError('NO_AUTH_DATE');
  const authDate = Number(authDateRaw);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (authDate - now > (opts.futureSkewSec ?? 300)) throw new InitDataValidationError('FROM_FUTURE');
  if (now - authDate > opts.maxAgeSec) throw new InitDataValidationError('EXPIRED');

  const userRaw = params.get('user');
  if (!userRaw) throw new InitDataValidationError('NO_USER');
  let user: TelegramUser;
  try {
    user = JSON.parse(userRaw);
  } catch {
    throw new InitDataValidationError('NO_USER');
  }
  if (!user || typeof user.id !== 'number' || !Number.isSafeInteger(user.id) || user.id <= 0) {
    throw new InitDataValidationError('NO_USER');
  }

  return {
    user: {
      id: user.id,
      first_name: typeof user.first_name === 'string' ? user.first_name.slice(0, 128) : undefined,
      last_name: typeof user.last_name === 'string' ? user.last_name.slice(0, 128) : undefined,
      username: typeof user.username === 'string' ? user.username.slice(0, 64) : undefined,
      language_code: typeof user.language_code === 'string' ? user.language_code.slice(0, 16) : undefined,
    },
    authDate,
    startParam: params.get('start_param') ?? undefined,
    queryId: params.get('query_id') ?? undefined,
  };
}

/** Для тестов и локальной разработки: подписать initData так же, как это делает Telegram. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  const hash = createHmac('sha256', webAppSecretKey(botToken)).update(dataCheckString(params)).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

/** Constant-time сравнение секретов произвольной длины. */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = createHmac('sha256', 'cmp').update(a).digest();
  const hb = createHmac('sha256', 'cmp').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
