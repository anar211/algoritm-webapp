import { useQuery } from '@tanstack/react-query';
import { api, type Alert, type AppConfig, type ChatMsg, type Deal, type MarketBoard, type RatesBoard } from './api';

export const useRates = () =>
  useQuery({ queryKey: ['rates'], queryFn: () => api<RatesBoard>('/api/rates'), refetchInterval: 15_000, refetchIntervalInBackground: false });

export const useMarket = () =>
  useQuery({ queryKey: ['market'], queryFn: () => api<MarketBoard>('/api/market'), refetchInterval: 60_000, refetchIntervalInBackground: false, retry: 1 });

export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api<AppConfig>('/api/config'), staleTime: 60_000 });

export const useDeals = () =>
  useQuery({ queryKey: ['deals'], queryFn: () => api<{ items: Deal[] }>('/api/deals').then((r) => r.items), refetchInterval: 20_000, retry: 1 });

export const useDeal = (id: number) =>
  useQuery({ queryKey: ['deal', id], queryFn: () => api<Deal>(`/api/deals/${id}`), refetchInterval: 6_000, retry: 1 });

export const useChat = () =>
  useQuery({ queryKey: ['chat'], queryFn: () => api<{ items: ChatMsg[] }>('/api/chat').then((r) => r.items), refetchInterval: 4_000, retry: 1 });

export const useAlerts = () =>
  useQuery({ queryKey: ['alerts'], queryFn: () => api<{ items: Alert[]; limit: number }>('/api/alerts'), retry: 1 });

/** Клиентская защита от протухания: даже закэшированное табло не показывает «живую» цену, если она старая. */
export function isStale(board: RatesBoard | undefined, now = Date.now()): boolean {
  if (!board?.lastCheckedAt) return true;
  return !board.fresh || now - new Date(board.lastCheckedAt).getTime() > board.staleAfterSec * 1000;
}
