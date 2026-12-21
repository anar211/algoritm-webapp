/**
 * Тактильные эффекты интерфейса: «волна» от точки касания и лёгкий 3D-наклон
 * плиток к пальцу. Один делегированный слушатель на документ — без перерисовок React.
 * При prefers-reduced-motion ничего не делает.
 */
const RIPPLE = '.btn, .chip, .tile, .tabbar button, .seg button, .board-row';
const TILT = '.tile';

export function installFx(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let tilted: HTMLElement | null = null;

  const release = () => {
    if (!tilted) return;
    tilted.classList.remove('tilt');
    tilted.style.removeProperty('--rx');
    tilted.style.removeProperty('--ry');
    tilted = null;
  };

  const onDown = (e: PointerEvent) => {
    if (reduced?.matches || e.button > 0) return;
    const target = e.target as Element | null;
    const host = target?.closest?.(RIPPLE) as HTMLElement | null;
    if (!host || (host as HTMLButtonElement).disabled) return;
    const r = host.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;

    const size = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y)) * 2;
    const dot = document.createElement('span');
    dot.className = 'ripple';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.cssText = `width:${size}px;height:${size}px;left:${x - size / 2}px;top:${y - size / 2}px`;
    host.appendChild(dot);
    dot.addEventListener('animationend', () => dot.remove(), { once: true });
    setTimeout(() => dot.remove(), 900);

    if (host.matches(TILT)) {
      release();
      const nx = x / r.width - 0.5;
      const ny = y / r.height - 0.5;
      host.style.setProperty('--rx', `${(-ny * 14).toFixed(2)}deg`);
      host.style.setProperty('--ry', `${(nx * 14).toFixed(2)}deg`);
      host.classList.add('tilt');
      tilted = host;
    }
  };

  document.addEventListener('pointerdown', onDown, { passive: true });
  document.addEventListener('pointerup', release, { passive: true });
  document.addEventListener('pointercancel', release, { passive: true });
  window.addEventListener('blur', release);
  return () => {
    document.removeEventListener('pointerdown', onDown);
    document.removeEventListener('pointerup', release);
    document.removeEventListener('pointercancel', release);
    window.removeEventListener('blur', release);
  };
}
