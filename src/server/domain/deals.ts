export const DEAL_STATUSES = ['pending', 'confirmed', 'in_cashdesk', 'completed', 'canceled', 'expired'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const OPEN_STATUSES: DealStatus[] = ['pending', 'confirmed', 'in_cashdesk'];
/** Клиент может отменить заявку только до прихода в кассу. */
export const CLIENT_CANCELABLE: DealStatus[] = ['pending', 'confirmed'];

export const STATUS_LABEL: Record<DealStatus, string> = {
  pending: 'Новая заявка',
  confirmed: 'Курс подтверждён',
  in_cashdesk: 'В кассе',
  completed: 'Завершена',
  canceled: 'Отменена',
  expired: 'Истекла',
};

/** Разрешённые переходы (CRM/симулятор). Финальные статусы не меняются. */
const TRANSITIONS: Record<DealStatus, DealStatus[]> = {
  pending: ['confirmed', 'in_cashdesk', 'completed', 'canceled', 'expired'],
  confirmed: ['in_cashdesk', 'completed', 'canceled', 'expired'],
  in_cashdesk: ['completed', 'canceled'],
  completed: [],
  canceled: [],
  expired: [],
};

export function canTransition(from: DealStatus, to: DealStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** Следующий шаг для демо-симулятора. */
export function nextDemoStatus(s: DealStatus): DealStatus | null {
  return s === 'pending' ? 'confirmed' : s === 'confirmed' ? 'in_cashdesk' : s === 'in_cashdesk' ? 'completed' : null;
}

export const CUR_SIGN: Record<string, string> = { RUB: '₽', USD: '$', EUR: '€', USDT: '₮', GBP: '£', CHF: '₣' };

export function fmtMoney(amount: string | number | null | undefined, cur: string): string {
  if (amount === null || amount === undefined) return `— ${CUR_SIGN[cur] ?? cur}`;
  const n = Number(amount);
  const s = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  return `${s} ${CUR_SIGN[cur] ?? cur}`;
}
