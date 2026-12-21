/* Тонкая обёртка над Telegram WebApp SDK с graceful fallback для обычного браузера. */

type Haptic = 'light' | 'medium' | 'heavy' | 'rigid' | 'soft';
type Notify = 'success' | 'warning' | 'error';

interface TgButton {
  setText(t: string): void;
  setParams(p: Record<string, unknown>): void;
  show(): void;
  hide(): void;
  enable(): void;
  disable(): void;
  showProgress(leaveActive?: boolean): void;
  hideProgress(): void;
  onClick(cb: () => void): void;
  offClick(cb: () => void): void;
  isVisible: boolean;
}

interface TgWebApp {
  initData: string;
  initDataUnsafe: { start_param?: string; user?: { first_name?: string } };
  version: string;
  platform: string;
  colorScheme: 'light' | 'dark';
  themeParams: Record<string, string | undefined>;
  viewportStableHeight: number;
  ready(): void;
  expand(): void;
  isVersionAtLeast(v: string): boolean;
  setHeaderColor(c: string): void;
  setBackgroundColor(c: string): void;
  setBottomBarColor?(c: string): void;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  enableClosingConfirmation?(): void;
  disableClosingConfirmation?(): void;
  onEvent(e: string, cb: () => void): void;
  offEvent(e: string, cb: () => void): void;
  openLink(url: string): void;
  showConfirm?(msg: string, cb: (ok: boolean) => void): void;
  MainButton: TgButton;
  BackButton: { show(): void; hide(): void; onClick(cb: () => void): void; offClick(cb: () => void): void };
  HapticFeedback: { impactOccurred(s: Haptic): void; notificationOccurred(t: Notify): void; selectionChanged(): void };
  CloudStorage?: {
    getItem(k: string, cb: (err: unknown, v?: string) => void): void;
    setItem(k: string, v: string, cb?: (err: unknown, ok?: boolean) => void): void;
  };
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TgWebApp };
  }
}

const wa: TgWebApp | undefined = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;

/** Внутри Telegram, только если SDK загрузился И есть подписанный initData. */
export const inTelegram = Boolean(wa && wa.initData);
export const tg = inTelegram ? wa! : undefined;

const atLeast = (v: string) => Boolean(tg?.isVersionAtLeast?.(v));

export function initData(): string {
  return tg?.initData ?? '';
}

export function startParam(): string | null {
  const fromTg = tg?.initDataUnsafe?.start_param; // только для навигации; на сервере — из подписанного initData
  const q = new URLSearchParams(location.search);
  if (fromTg) return fromTg;
  const p = q.get('p') ?? q.get('startapp') ?? q.get('tgWebAppStartParam');
  if (!p) return null;
  const src = q.get('src');
  return src && !p.includes('__src_') ? `${p}__src_${src}` : p;
}

export const haptic = {
  impact: (s: Haptic = 'light') => {
    try {
      if (atLeast('6.1')) tg!.HapticFeedback.impactOccurred(s);
    } catch {
      /* noop */
    }
  },
  notify: (t: Notify) => {
    try {
      if (atLeast('6.1')) tg!.HapticFeedback.notificationOccurred(t);
    } catch {
      /* noop */
    }
  },
  select: () => {
    try {
      if (atLeast('6.1')) tg!.HapticFeedback.selectionChanged();
    } catch {
      /* noop */
    }
  },
};

/** Тема: Telegram themeParams → CSS-переменные поверхностей; бренд-акценты остаются фирменными. */
export function applyTheme() {
  const root = document.documentElement;
  const scheme = tg?.colorScheme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = scheme;
  const p = tg?.themeParams ?? {};
  const set = (k: string, v?: string) => (v ? root.style.setProperty(k, v) : root.style.removeProperty(k));
  // Поверхности берём у клиента только если они заданы; иначе — бренд-токены темы
  set('--tg-bg', p.secondary_bg_color ?? p.bg_color);
  set('--tg-card', p.section_bg_color ?? p.bg_color);
  set('--tg-text', p.text_color);
  set('--tg-hint', p.hint_color);
  try {
    if (tg && atLeast('6.1')) {
      // Telegram принимает только #RRGGBB: берём цвет темы клиента или фирменный, CSS-переменные не передаём
      const cand = scheme === 'dark' ? (p.secondary_bg_color ?? p.bg_color ?? '#0E0927') : '#F3F0FF';
      const bg = /^#[0-9a-f]{6}$/i.test(cand) ? cand : scheme === 'dark' ? '#0E0927' : '#F3F0FF';
      tg.setHeaderColor(bg);
      tg.setBackgroundColor(bg);
      if (atLeast('7.10')) {
        try {
          tg.setBottomBarColor?.(bg);
        } catch {
          /* noop */
        }
      }
    }
  } catch {
    /* noop */
  }
}

export function initTelegram() {
  applyTheme();
  if (!tg) return;
  tg.ready();
  tg.expand();
  tg.onEvent('themeChanged', applyTheme);
  const setVh = () => document.documentElement.style.setProperty('--tg-vh', `${tg.viewportStableHeight || window.innerHeight}px`);
  setVh();
  tg.onEvent('viewportChanged', setVh);
}

/** Во время ввода сумм/адресов отключаем вертикальный свайп, чтобы мини-приложение не схлопывалось. */
export function setVerticalSwipes(enabled: boolean) {
  if (!tg || !atLeast('7.7')) return;
  try {
    if (enabled) tg.enableVerticalSwipes?.();
    else tg.disableVerticalSwipes?.();
  } catch {
    /* noop */
  }
}

export const hasNativeMainButton = Boolean(tg && atLeast('6.0') && tg.MainButton);
export const hasNativeBackButton = Boolean(tg && atLeast('6.1'));

export function openLink(url: string) {
  if (tg) tg.openLink(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

export function confirmDialog(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (tg?.showConfirm && atLeast('6.2')) tg.showConfirm(message, resolve);
    else resolve(window.confirm(message));
  });
}

/** CloudStorage с фолбэком в localStorage. */
export const storage = {
  async get(key: string): Promise<string | null> {
    if (tg?.CloudStorage && atLeast('6.9')) {
      return new Promise((resolve) =>
        tg!.CloudStorage!.getItem(key, (err, v) => resolve(err ? localStorage.getItem(key) : (v ?? localStorage.getItem(key)))),
      );
    }
    return localStorage.getItem(key);
  },
  async set(key: string, value: string): Promise<void> {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* noop */
    }
    if (tg?.CloudStorage && atLeast('6.9')) {
      await new Promise<void>((resolve) => tg!.CloudStorage!.setItem(key, value, () => resolve()));
    }
  },
};

/** Можно ли отправлять приватные запросы: в Telegram или в локальном dev-режиме сервера (ALLOW_INSECURE_DEV). */
export const devFlags = { insecure: false };
export const canMutate = () => inTelegram || devFlags.insecure;
