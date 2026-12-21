/** Справочник направлений, кодов курсов и порогов. Единый источник правды для сервера. */

export const CASH_CODES = ['USD_NEW', 'USD_OLD', 'EUR', 'EUR_500'] as const;
export const USDT_CODES = ['USDT_RUB', 'USDT_USD', 'USDT_EUR'] as const;
export const WORN_CODES = ['WORN_USD', 'WORN_EUR', 'WORN_GBP', 'WORN_CHF'] as const;
export const ALL_CODES = [...CASH_CODES, ...USDT_CODES, ...WORN_CODES] as const;
export type RateCode = (typeof ALL_CODES)[number];

export interface RateMeta {
  code: RateCode;
  kind: 'cash' | 'usdt' | 'usdt_fx' | 'ladder';
  unit: string; // что «сдаёт/покупает» клиент: USD, EUR, USDT, GBP…
  quote: string; // в чём выражен курс: RUB, USD, EUR
  label: string;
  decimals: number;
}

export const RATE_META: Record<RateCode, RateMeta> = {
  USD_NEW: { code: 'USD_NEW', kind: 'cash', unit: 'USD', quote: 'RUB', label: 'Доллар (новый)', decimals: 2 },
  USD_OLD: { code: 'USD_OLD', kind: 'cash', unit: 'USD', quote: 'RUB', label: 'Доллар (старый)', decimals: 2 },
  EUR: { code: 'EUR', kind: 'cash', unit: 'EUR', quote: 'RUB', label: 'Евро', decimals: 2 },
  EUR_500: { code: 'EUR_500', kind: 'cash', unit: 'EUR', quote: 'RUB', label: 'Евро 500', decimals: 2 },
  USDT_RUB: { code: 'USDT_RUB', kind: 'usdt', unit: 'USDT', quote: 'RUB', label: 'USDT ⇄ ₽', decimals: 4 },
  USDT_USD: { code: 'USDT_USD', kind: 'usdt_fx', unit: 'USDT', quote: 'USD', label: 'USDT ⇄ $', decimals: 4 },
  USDT_EUR: { code: 'USDT_EUR', kind: 'usdt_fx', unit: 'USDT', quote: 'EUR', label: 'USDT ⇄ €', decimals: 4 },
  WORN_USD: { code: 'WORN_USD', kind: 'ladder', unit: 'USD', quote: 'RUB', label: 'Ветхие доллары', decimals: 2 },
  WORN_EUR: { code: 'WORN_EUR', kind: 'ladder', unit: 'EUR', quote: 'RUB', label: 'Ветхие евро', decimals: 2 },
  WORN_GBP: { code: 'WORN_GBP', kind: 'ladder', unit: 'GBP', quote: 'RUB', label: 'Ветхие фунты', decimals: 2 },
  WORN_CHF: { code: 'WORN_CHF', kind: 'ladder', unit: 'CHF', quote: 'RUB', label: 'Ветхие франки', decimals: 2 },
};

export const isRateCode = (v: unknown): v is RateCode => typeof v === 'string' && (ALL_CODES as readonly string[]).includes(v);

/** Порог оптовой ступени (в единицах валюты/USDT). */
export const WHOLESALE_FROM = 10_000;

/** Минимумы направлений (в базовой единице). */
export const MIN_AMOUNT = {
  cash: 100,
  usdt: 3_000,
  worn: 50,
  invoice: 10_000,
  xfer_fx: 1_000,
  xfer_rub: 100_000,
} as const;

export const PRODUCTS = ['cash', 'usdt_cash', 'usdt_fx', 'worn', 'invoice', 'xfer'] as const;
export type Product = (typeof PRODUCTS)[number];

/** Deep-link продукты бота (/start <product>, startapp=<product>__src_<source>) */
export const DEEPLINK_PRODUCTS = ['cash', 'usdt', 'worn', 'invoice', 'xfer', 'manager'] as const;
export type DeepLinkProduct = (typeof DEEPLINK_PRODUCTS)[number];

export function parseStartParam(raw: string | undefined | null): { product: DeepLinkProduct | null; source: string | null } {
  if (!raw || typeof raw !== 'string' || raw.length > 64) return { product: null, source: null };
  const m = /^([a-z]+)(?:__src_([a-z0-9_-]{1,32}))?$/i.exec(raw.trim());
  if (!m) return { product: null, source: null };
  const p = m[1].toLowerCase();
  const product = (DEEPLINK_PRODUCTS as readonly string[]).includes(p) ? (p as DeepLinkProduct) : null;
  return { product, source: m[2] ? m[2].toLowerCase() : null };
}

export const XFER_DESTINATIONS = {
  ru: ['Санкт-Петербург', 'Казань', 'Екатеринбург', 'Новосибирск', 'Краснодар', 'Сочи', 'Калининград'],
  world: ['ОАЭ', 'Турция', 'Грузия', 'Армения', 'Казахстан', 'Кыргызстан', 'Узбекистан', 'Таиланд', 'Китай', 'Сербия'],
} as const;
export const ALL_XFER_DESTINATIONS: string[] = [...XFER_DESTINATIONS.ru, ...XFER_DESTINATIONS.world];

export const OFFICE = {
  metro: 'Вавиловская',
  city: 'Москва',
  opensHour: 9,
  closesHour: 23,
  tz: 'Europe/Moscow',
};

/** Статус кассы по времени Москвы (UTC+3 круглый год). */
export function officeStatus(now = new Date()): { open: boolean; text: string } {
  const mskMinutes = (now.getUTCHours() * 60 + now.getUTCMinutes() + 180) % 1440;
  const open = mskMinutes >= OFFICE.opensHour * 60 && mskMinutes < OFFICE.closesHour * 60;
  return open
    ? { open, text: `Сейчас открыто, до ${OFFICE.closesHour}:00` }
    : { open, text: `Откроемся в ${OFFICE.opensHour}:00` };
}
