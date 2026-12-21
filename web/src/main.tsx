import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/jetbrains-mono/700.css';
import './styles.css';
import { initTelegram } from './lib/tg';
import { installFx } from './lib/fx';
import { App } from './App';

// Последний рубеж: если что-то упало вне React-границ, показываем понятный экран вместо пустоты
function showFatal(msg: string) {
  const el = document.getElementById('root');
  if (!el || el.childElementCount > 0) return;
  el.innerHTML = '<div style="padding:32px 20px;text-align:center;font-family:Manrope,system-ui,sans-serif"><h3>Приложение не загрузилось</h3><p style="color:#6B6390">Обновите страницу или перезапустите приложение.</p><p style="color:#6B6390;font-size:11px" id="fatal-msg"></p></div>';
  const m = document.getElementById('fatal-msg');
  if (m) m.textContent = msg.slice(0, 900);
}
window.addEventListener('error', (e) => setTimeout(() => showFatal(String(e.error?.stack ?? e.message)), 0));
window.addEventListener('unhandledrejection', (e) => setTimeout(() => showFatal(String((e as PromiseRejectionEvent).reason)), 0));

try {
  initTelegram();
} catch (e) {
  console.error('[tg] init failed', e);
}
try {
  installFx();
} catch (e) {
  console.error('[fx] init failed', e);
}

const qc = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true, retry: 2 } },
});

// Заставка держится минимум ~0.9 c (чтобы анимация логотипа доиграла) и плавно уходит после первого рендера
const splashStart = performance.now();
function hideSplash() {
  const el = document.getElementById('splash');
  if (!el) return;
  const wait = Math.max(0, 900 - (performance.now() - splashStart));
  setTimeout(() => {
    el.classList.add('hide');
    setTimeout(() => el.remove(), 500);
  }, wait);
}
requestAnimationFrame(() => requestAnimationFrame(hideSplash));
setTimeout(hideSplash, 4000); // страховка

createRoot(document.getElementById('root')!, {
  onUncaughtError: (err, info) => setTimeout(() => showFatal(String((err as Error)?.stack ?? err) + ' @ ' + String(info?.componentStack ?? '').slice(0, 200)), 0),
}).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
