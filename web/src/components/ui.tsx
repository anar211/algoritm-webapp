import { useEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { haptic, hasNativeBackButton, hasNativeMainButton, tg } from '../lib/tg';
import { useNav } from '../lib/store';
import { STATUS_LABEL, STATUS_TONE, mmss } from '../lib/format';

/* ── Логотип: точный знак бренда ───────────────────────────────────── */
export function Mark({ size = 40, white = false }: { size?: number; white?: boolean }) {
  const id = useRef(`m${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <clipPath id={`${id}c`}>
          <rect x="0" y="0" width="100" height="100" />
        </clipPath>
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
          <rect width="100" height="100" fill="#fff" />
          <g clipPath={`url(#${id}c)`}>
            <path d="M28.4 70.75 L50 31 L71.6 70.75" fill="none" stroke="#000" strokeWidth="12.5" strokeLinejoin="round" strokeLinecap="round" />
            <path d="M30 60.5 H70" stroke="#000" strokeWidth="9" />
          </g>
          <circle cx="78" cy="22" r="15" fill="#000" />
        </mask>
      </defs>
      <rect x="6" y="6" width="88" height="88" rx="24" fill={white ? '#FFFFFF' : '#5B2BEF'} mask={`url(#${id})`} />
      <circle cx="78" cy="22" r="10" fill="#C8F560" />
    </svg>
  );
}

export function Brand() {
  return (
    <div className="brand" aria-label="Алгоритм — обмен валюты">
      <Mark />
      <div className="brand-word">
        <b>Алгоритм</b>
        <small>Обмен валюты</small>
      </div>
    </div>
  );
}

/* ── Иконки (stroke, 24px) ─────────────────────────────────────────── */
const P: Record<string, ReactNode> = {
  back: <path d="M15 5l-7 7 7 7" />,
  swap: (
    <>
      <path d="M7 4v14M7 18l-3-3M7 18l3-3" />
      <path d="M17 20V6M17 6l-3 3M17 6l3 3" />
    </>
  ),
  home: <path d="M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-6h-6v6H5a1 1 0 01-1-1z" />,
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  chat: <path d="M5 18l-1 3 4-2h9a3 3 0 003-3V7a3 3 0 00-3-3H7a3 3 0 00-3 3v8a3 3 0 001 2.2" />,
  pin: (
    <>
      <path d="M12 21s-7-6.2-7-11.5A7 7 0 0112 3a7 7 0 017 6.5C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  bell: <path d="M6 16V11a6 6 0 1112 0v5l1.5 2h-15zM10 20a2 2 0 004 0" />,
  send: <path d="M4 12l16-8-6 16-2-7z" />,
  chev: <path d="M9 5l7 7-7 7" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="3" />
      <path d="M8 11V8a4 4 0 018 0v3" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  alert: <path d="M12 8v5M12 16.5h.01M10.3 4.2L2.8 17.5A2 2 0 004.5 20.5h15a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  paste: <path d="M9 4h6v3H9zM7 5H5v15h14V5h-2" />,
  route: <path d="M6 18a2 2 0 100-4 2 2 0 000 4zM18 8a2 2 0 100-4 2 2 0 000 4zM8 16h7a3 3 0 000-6H9a3 3 0 010-6h7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  shield: <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />,
  cash: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="3" />
      <circle cx="12" cy="12" r="2.6" />
      <path d="M6 9.5v5M18 9.5v5" />
    </>
  ),
  usdt: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 8h8M12 8v9M8.5 11.5c1 .6 2.2.9 3.5.9s2.5-.3 3.5-.9" />
    </>
  ),
  usdtfx: (
    <>
      <circle cx="9" cy="12" r="6" />
      <path d="M6.5 9.5h5M9 9.5v5" />
      <path d="M15 6.5a6 6 0 010 11M18 8l-2.5-1.5L17 4M18 16l-2.5 1.5L17 20" />
    </>
  ),
  worn: (
    <>
      <path d="M3 7h7l1.5 2L13 7h8v11h-8l-1.5-2L10 18H3z" />
      <path d="M7 12.5h.01M17 12.5h.01" />
    </>
  ),
  invoice: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M15 3v4h4M9 12h6M9 16h4" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />
    </>
  ),
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
};
export function Icon({ name, size = 22 }: { name: keyof typeof P | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[name]}
    </svg>
  );
}

/* ── Шапка экрана с BackButton ─────────────────────────────────────── */
export function useBackButton(enabled: boolean) {
  const back = useNav((s) => s.back);
  useEffect(() => {
    if (!hasNativeBackButton || !enabled) return;
    const handler = () => {
      haptic.impact('light');
      back();
    };
    tgSafe(() => tg!.BackButton.onClick(handler));
    tgSafe(() => tg!.BackButton.show());
    return () => {
      tgSafe(() => tg!.BackButton.offClick(handler));
      tgSafe(() => tg!.BackButton.hide());
    };
  }, [enabled, back]);
}

export function NavHeader({ title, right }: { title: string; right?: ReactNode }) {
  const back = useNav((s) => s.back);
  useBackButton(true);
  return (
    <div className="topbar">
      <div className="nav-title">
        {!hasNativeBackButton && (
          <button className="nav-back" onClick={back} aria-label="Назад">
            <Icon name="back" />
          </button>
        )}
        <h2>{title}</h2>
      </div>
      {right}
    </div>
  );
}

/* ── Главная кнопка: нативная MainButton в Telegram, иначе — своя ─── */
const HEX = /^#[0-9a-f]{6}$/i;
/** Telegram принимает только #RRGGBB и непустой текст ≤ 64 символов — иначе WebAppBottomButtonParamInvalid. */
function safeButtonParams(text: string, active: boolean) {
  const t = (text || 'Продолжить').replace(/\s+/g, ' ').trim().slice(0, 64) || 'Продолжить';
  const color = active ? '#5B2BEF' : '#9C8BE0';
  return { text: t, color: HEX.test(color) ? color : '#5B2BEF', text_color: '#FFFFFF', is_active: active, is_visible: true };
}
function tgSafe(fn: () => void) {
  try {
    fn();
  } catch (e) {
    console.warn('[tg] button call failed', e);
  }
}

export function MainCta({ text, onClick, disabled, loading }: { text: string; onClick: () => void; disabled?: boolean; loading?: boolean }) {
  const cb = useRef(onClick);
  cb.current = onClick;
  const native = hasNativeMainButton;
  useEffect(() => {
    if (!native) return;
    const mb = tg!.MainButton;
    const handler = () => {
      haptic.impact('medium');
      cb.current();
    };
    tgSafe(() => mb.onClick(handler));
    return () => {
      tgSafe(() => mb.offClick(handler));
      tgSafe(() => mb.hideProgress());
      tgSafe(() => mb.hide());
    };
  }, [native]);
  useEffect(() => {
    if (!native) return;
    const mb = tg!.MainButton;
    tgSafe(() => mb.setParams(safeButtonParams(text, !disabled && !loading)));
    tgSafe(() => (loading ? mb.showProgress(false) : mb.hideProgress()));
  }, [native, text, disabled, loading]);
  if (native) return null;
  return (
    <div className="cta-bar">
      <button className="btn btn-primary btn-block" disabled={disabled || loading} onClick={onClick}>
        {loading ? <span className="spinner" /> : null}
        {text}
      </button>
    </div>
  );
}

/* ── 4 состояния экрана ────────────────────────────────────────────── */
export function Sk({ h = 16, w = '100%', r, style }: { h?: number; w?: number | string; r?: number; style?: React.CSSProperties }) {
  return <div className="sk" style={{ height: h, width: w, borderRadius: r, ...style }} />;
}

export function ErrorState({ text, onRetry }: { text?: string; onRetry: () => void }) {
  return (
    <div className="state error card flat">
      <div className="state-ico">
        <Icon name="alert" size={28} />
      </div>
      <h3>Не удалось загрузить</h3>
      <p>{text ?? 'Проверьте соединение и попробуйте ещё раз'}</p>
      <button className="btn btn-ghost btn-sm" onClick={onRetry}>
        Повторить
      </button>
    </div>
  );
}

export function EmptyState({ icon = 'list', title, text, action }: { icon?: string; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="state card flat">
      <div className="state-ico">
        <Icon name={icon} size={28} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${STATUS_TONE[status] ?? 'muted'}`}>{STATUS_LABEL[status] ?? status}</span>;
}

/* ── Шаги 1 → 2 → 3 ───────────────────────────────────────────────── */
export function Steps({ items, active }: { items: { t: string; s?: string }[]; active: number }) {
  return (
    <div className="steps" role="list">
      {items.map((it, i) => (
        <StepFrag key={i} i={i} last={i === items.length - 1} item={it} state={i < active ? 'done' : i === active ? 'on' : ''} />
      ))}
    </div>
  );
}
function StepFrag({ i, last, item, state }: { i: number; last: boolean; item: { t: string; s?: string }; state: string }) {
  return (
    <>
      <div className={`step ${state}`} role="listitem">
        <div className="step-n">{state === 'done' ? <Icon name="check" size={18} /> : i + 1}</div>
        <b>{item.t}</b>
        {item.s && <small>{item.s}</small>}
      </div>
      {!last && <div className="step-arrow">→</div>}
    </>
  );
}

/* ── Таймер фиксации курса ─────────────────────────────────────────── */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function LockTimer({ expiresAt, totalMin = 60, caption }: { expiresAt: string; totalMin?: number; caption?: string }) {
  const now = useNow();
  const left = new Date(expiresAt).getTime() - now;
  const total = totalMin * 60_000;
  const frac = Math.max(0, Math.min(1, left / total));
  const C = 2 * Math.PI * 22;
  const expired = left <= 0;
  // Чем меньше осталось, тем «теплее» кольцо: лайм → янтарь (< 10 мин) → коралл с пульсом (< 2 мин)
  const level = expired ? 'expired' : left < 120_000 ? 'urgent' : left < 600_000 ? 'warn' : '';
  const prev = useRef(level);
  useEffect(() => {
    if (prev.current !== level && (level === 'urgent' || level === 'expired')) haptic.notify(level === 'expired' ? 'error' : 'warning');
    prev.current = level;
  }, [level]);
  return (
    <div className={`timer ${level}`} role="timer" aria-live="off">
      {!expired && (
        <svg className="timer-ring" viewBox="0 0 54 54">
          <circle className="track" cx="27" cy="27" r="22" />
          <circle className="prog" cx="27" cy="27" r="22" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 27 27)" />
          <circle className="tip" cx="27" cy="5" r="3.2" style={{ transform: `rotate(${(360 * frac).toFixed(2)}deg)` }} />
        </svg>
      )}
      <div>
        <div className="timer-val num">{expired ? 'Время вышло' : mmss(left)}</div>
        <small>{expired ? 'Зафиксируйте курс заново' : level === 'urgent' ? 'Осталось меньше двух минут' : (caption ?? 'Курс закреплён за вами')}</small>
      </div>
    </div>
  );
}

/* ── Тосты ─────────────────────────────────────────────────────────── */
export const useToast = create<{ msg: { text: string; kind: 'ok' | 'error' } | null; show(text: string, kind?: 'ok' | 'error'): void }>((set) => ({
  msg: null,
  show: (text, kind = 'ok') => {
    set({ msg: { text, kind } });
    setTimeout(() => set({ msg: null }), 3200);
  },
}));
export function Toast() {
  const msg = useToast((s) => s.msg);
  if (!msg) return null;
  return (
    <div className={`toast ${msg.kind === 'error' ? 'error' : ''}`} role="status">
      {msg.text}
    </div>
  );
}

export function Disclaimer({ wholesale = true }: { wholesale?: boolean }) {
  return (
    <div className="disclaimer" role="note">
      <p>Курсы не являются публичной офертой.</p>
      {wholesale && <p>Курс от 10 000 — для оптовой суммы, калькулятор подставляет его сам.</p>}
    </div>
  );
}

/* ── Плавная «прокрутка» чисел ─────────────────────────────────────── */
export function useTween(target: number, ms = 420): number {
  const [v, setV] = useState(target);
  const from = useRef(target);
  const raf = useRef(0);
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    const start = performance.now();
    const a = from.current;
    cancelAnimationFrame(raf.current);
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const cur = a + (target - a) * e;
      setV(cur);
      from.current = cur;
      if (k < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [target, ms]);
  return v;
}

/* ── Конфетти фирменных цветов ─────────────────────────────────────── */
const CONFETTI_COLORS = ['#C8F560', '#5B2BEF', '#7A52F4', '#FFFFFF', '#C8F560', '#A58BFF'];
export function Confetti() {
  const pieces = useRef(
    Array.from({ length: 36 }, (_, i) => ({
      left: Math.random() * 100,
      delay: Math.random() * 0.35,
      dur: 1.4 + Math.random() * 1.1,
      rot: Math.random() * 360,
      drift: (Math.random() - 0.5) * 140,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      w: 6 + Math.random() * 6,
      round: Math.random() > 0.6,
    })),
  ).current;
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <i
          key={i}
          style={
            {
              left: `${p.left}%`,
              width: p.w,
              height: p.round ? p.w : p.w * 1.6,
              borderRadius: p.round ? '50%' : 2,
              background: p.color,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.dur}s`,
              '--rot': `${p.rot}deg`,
              '--drift': `${p.drift}px`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}
