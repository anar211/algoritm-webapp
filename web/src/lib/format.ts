export const SIGN: Record<string, string> = { RUB: '₽', USD: '$', EUR: '€', USDT: '₮', GBP: '£', CHF: '₣' };

const nf = (min: number, max: number) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: min, maximumFractionDigits: max });

export function money(amount: string | number | null | undefined, cur?: string, opts: { decimals?: 'auto' | 2 | 0 } = {}): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const n = Number(amount);
  if (!Number.isFinite(n)) return '—';
  const d = opts.decimals ?? 'auto';
  const s = d === 'auto' ? (Number.isInteger(n) ? nf(0, 0).format(n) : nf(2, 2).format(n)) : nf(d, d).format(n);
  return cur ? `${s}\u00a0${SIGN[cur] ?? cur}` : s;
}

export function rate(v: number | string | null | undefined, decimals = 2): string {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  return Number.isFinite(n) ? nf(decimals, decimals).format(n) : '—';
}

/** Ввод суммы: «10 000,5» → «10000.5»; оставляем только цифры и один разделитель, до 2 знаков. */
export function sanitizeAmount(raw: string): string {
  let s = raw.replace(/\s/g, '').replace(/[^\d.,]/g, '').replace(',', '.');
  const i = s.indexOf('.');
  if (i >= 0) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '').slice(0, 2);
  s = s.replace(/^0+(?=\d)/, '');
  return s.slice(0, 13);
}

export function groupDigits(s: string): string {
  if (!s) return '';
  const [i, f] = s.split('.');
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
  return f !== undefined ? `${g},${f}` : g;
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 10) return 'только что';
  if (s < 60) return `${s} сек назад`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} мин назад`;
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }) + ' МСК';
}

export function timeMsk(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
}

export function mmss(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

export const STATUS_LABEL: Record<string, string> = {
  pending: 'Новая заявка',
  confirmed: 'Курс подтверждён',
  in_cashdesk: 'В кассе',
  completed: 'Завершена',
  canceled: 'Отменена',
  expired: 'Истекла',
};
export const STATUS_TONE: Record<string, 'violet' | 'ok' | 'warn' | 'muted' | 'danger'> = {
  pending: 'violet',
  confirmed: 'ok',
  in_cashdesk: 'warn',
  completed: 'ok',
  canceled: 'muted',
  expired: 'danger',
};

/** Статус кассы по Москве — считаем на клиенте, чтобы шапка жила без запросов. */
export function officeNow(d = new Date()) {
  const m = (d.getUTCHours() * 60 + d.getUTCMinutes() + 180) % 1440;
  const open = m >= 9 * 60 && m < 23 * 60;
  return { open, text: open ? 'Сейчас открыто, до 23:00' : 'Откроемся в 9:00' };
}
