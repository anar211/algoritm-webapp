import { create } from 'zustand';
import { haptic } from './tg';

export type Tab = 'home' | 'deals' | 'chat' | 'office';
export type Route =
  | { name: 'tab'; tab: Tab }
  | { name: 'cash'; code?: string }
  | { name: 'usdt'; cashCur?: 'RUB' | 'USD' | 'EUR' }
  | { name: 'worn' }
  | { name: 'invoice' }
  | { name: 'xfer' }
  | { name: 'services' }
  | { name: 'deal'; id: number }
  | { name: 'chat'; dealId?: number }
  | { name: 'alerts' };

interface NavState {
  stack: Route[];
  dir: 1 | -1;
  push(r: Route): void;
  back(): void;
  replace(r: Route): void;
  tab(t: Tab): void;
  reset(stack: Route[]): void;
}

export const useNav = create<NavState>((set, get) => ({
  stack: [{ name: 'tab', tab: 'home' }],
  dir: 1,
  push: (r) => {
    haptic.impact('light');
    set({ stack: [...get().stack, r], dir: 1 });
  },
  back: () => {
    const s = get().stack;
    if (s.length > 1) set({ stack: s.slice(0, -1), dir: -1 });
  },
  replace: (r) => set({ stack: [...get().stack.slice(0, -1), r], dir: 1 }),
  tab: (t) => {
    haptic.select();
    set({ stack: [{ name: 'tab', tab: t }], dir: 1 });
  },
  reset: (stack) => set({ stack, dir: 1 }),
}));

export const currentRoute = () => {
  const s = useNav.getState().stack;
  return s[s.length - 1];
};

/** Метка источника из deep-link, отправляется при создании заявки как подсказка (сервер берёт из initData). */
export const useSource = create<{ source: string | null; set(s: string | null): void }>((set) => ({ source: null, set: (s) => set({ source: s }) }));
