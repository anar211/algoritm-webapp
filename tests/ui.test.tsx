// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { act, fireEvent, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '../web/src/App';
import { createApp } from '../src/server/app.js';
import { createTestContext, seedRates } from './helpers.js';

// Smoke-тест интерфейса: реальный бэкенд (PGlite) + рендер WebApp в jsdom, как в обычном браузере (без Telegram).
let server: Server;
let base = '';
beforeAll(async () => {
  const ctx = await createTestContext({ NODE_ENV: 'test', ALLOW_INSECURE_DEV: 'true' });
  await seedRates(ctx);
  server = createApp(ctx).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = globalThis.fetch;
  (globalThis as any).fetch = (u: string, init?: RequestInit) => real(base + u, init);
  (window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterAll(() => server?.close());

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

it('главная → калькулятор наличных: табло и серверный расчёт', async () => {
  const r = render(
    <StrictMode><QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider></StrictMode>,
  );
  await wait(1200);
  expect(r.container.textContent).toContain('Сдаёте');
  expect(r.container.textContent).toContain('Курсы не являются публичной офертой');
  const tile = [...r.container.querySelectorAll('button')].find((b) => b.textContent?.includes('Наличные $ / €'))!;
  fireEvent.click(tile);
  await wait(1500);
  expect(r.container.textContent).toContain('Отдаю');
  expect(r.container.textContent).toContain('1 $ =');
  expect(r.container.textContent).not.toContain('Экран не открылся');
});
