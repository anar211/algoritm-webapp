import { initData } from './tg';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data: Record<string, unknown> = {}) {
    super(message);
  }
}

export function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const FRIENDLY: Record<string, string> = {
  UNAUTHORIZED: 'Откройте приложение из Telegram, чтобы оформить заявку',
  INIT_DATA_EXPIRED: 'Сессия устарела — закройте и откройте приложение заново',
  AUTH_UNAVAILABLE: 'Авторизация временно недоступна',
  RATE_LIMITED: 'Слишком много запросов — попробуйте через минуту',
};

export async function api<T>(path: string, opts: { method?: string; body?: unknown; idem?: string; raw?: Blob } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const init = initData();
  if (init) headers['X-Telegram-Init-Data'] = init;
  if (opts.idem) headers['Idempotency-Key'] = opts.idem;
  let body: BodyInit | undefined;
  if (opts.raw) {
    body = opts.raw;
    headers['Content-Type'] = opts.raw.type;
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Нет соединения. Проверьте интернет и попробуйте ещё раз');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = String(data.error ?? 'ERROR');
    throw new ApiError(res.status, code, FRIENDLY[code] ?? data.message ?? 'Что-то пошло не так', data);
  }
  return data as T;
}

// ── Типы контрактов ───────────────────────────────────────────────────
export interface Step { up_to: number | null; rate: number; label?: string }
export interface CashRate { label: string; cur: string; buy: number | null; sell: number | null; fresh: boolean; stale: boolean; inverted: boolean; checkedAt: string; updatedAt: string }
export interface UsdtRate extends CashRate { quote: string; buyPct?: string; sellPct?: string; tiers: { buy: { steps: Step[] }; sell: { steps: Step[] } } | null }
export interface RatesBoard {
  updatedAt: string | null;
  lastCheckedAt: string | null;
  fresh: boolean;
  staleAfterSec: number;
  lockMinutes: number;
  rates: Record<string, CashRate>;
  tiers: Record<string, { buy: { steps: Step[] }; sell: { steps: Step[] } } | null>;
  usdt: Record<string, UsdtRate>;
  ladders: Record<string, { fresh: boolean; checkedAt: string; label: string; steps: Step[] }>;
}
export interface MarketItem { symbol: 'BTC' | 'ETH' | 'TON'; name: string; usd: number | null; rub: number | null; change24h: number | null; spark: number[]; stale: boolean }
export interface MarketBoard { reference: true; source: string | null; demo: boolean; updatedAt: string | null; staleAfterSec: number; items: MarketItem[] }
export interface Money { amount: string | null; cur: string }
export interface QuoteRes {
  code: string; side: 'buy' | 'sell'; product: string; title: string; rate: string;
  give: Money; get: Money; base: string; stepIndex: number;
  nextStep: { from: string; rate: string; missing: string } | null; checkedAt: string;
}
export interface LockRes extends QuoteRes { id: string; expiresAt: string; lockMinutes: number }
export type DealStatus = 'pending' | 'confirmed' | 'in_cashdesk' | 'completed' | 'canceled' | 'expired';
export interface Deal {
  id: number; externalRef: string; product: string; title: string; rateCode: string | null; side: 'buy' | 'sell' | null;
  give: Money; get: Money; rate: string | null; network: string | null; walletAddress: string | null;
  details: Record<string, unknown>; status: DealStatus; lockExpiresAt: string | null; createdAt: string; updatedAt: string;
  history?: { status: DealStatus; at: string }[];
}
export interface ChatMsg { id: number; dealId: number | null; author: 'client' | 'manager' | 'system'; kind: 'text' | 'deal_context'; body: string; createdAt: string }
export interface Alert { id: number; code: string; label: string; side: 'buy' | 'sell'; direction: 'above' | 'below'; target: string; active: boolean; createdAt: string; triggeredAt: string | null; triggeredRate: string | null }
export interface AppConfig {
  office: { metro: string; status: { open: boolean; text: string } };
  minimums: Record<string, number>;
  wholesaleFrom: number;
  xferDestinations: { ru: string[]; world: string[] };
  demoMode: boolean;
  botUsername: string | null;
  insecureDev: boolean;
}
