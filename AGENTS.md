# AGENTS.md — правила для ИИ-агентов и разработчиков

Telegram Mini App + бот обменного сервиса «Алгоритм | Обмен валюты». Подробности — в `README.md`, исследование — в `RESEARCH.md`.
Перед любой правкой прочитайте разделы «Инварианты» и «Комплаенс»: их нарушение считается багом P0.

## Стек

- **Backend:** Node 20+, TypeScript (NodeNext ESM, импорты с `.js`), Express, Zod, `decimal.js`, PostgreSQL (`pg`).
- **Frontend:** React 19 + Vite + TypeScript, Zustand (стек навигации), TanStack Query, обёртка Telegram SDK в `web/src/lib/tg.ts`.
- **Тесты:** Vitest; БД в тестах — PGlite (настоящий PostgreSQL в WASM, те же миграции), UI — jsdom.
- **Деплой:** Docker (multi-stage, тесты гоняются в сборке) → Railway, `railway.json` (healthcheck `/api/health`).

## Структура

```
src/server/
  config.ts            Zod-схема окружения, fail-closed в production
  app.ts               маршруты Express, security-заголовки, rate limits
  index.ts             старт, миграции, фоновые воркеры (курсы, outbox, истечение, крипта)
  auth/                проверка initData (HMAC-SHA256) и middleware
  domain/              деньги, каталог, расчёт по ступеням, адреса TRC-20/ERC-20, статусы заявок
  rates/               RatesProvider (симулятор + push) и репозиторий курсов
  market/              справочные курсы крипты (CoinGecko → кэш в БД → демо-фолбэк)
  crm/                 CrmSyncAdapter + outbox
  services/            заявки, чат, алерты, загрузки, песочница CRM, уведомления
  bot/                 webhook, команды, меню
  security/            аудит, HTTP-утилиты
migrations/            SQL-миграции, применяются по порядку (NNN_name.sql)
web/src/
  screens/             Home, Exchange, Services, Deals, Chat, Office, Alerts, Crypto
  components/ui.tsx    общие компоненты, иконки, MainButton/BackButton
  lib/                 api, hooks, store, format, tg, fx (тактильные эффекты)
  styles.css           бренд-токены и все стили
tests/                 initData, pricing, crypto (адреса), api, market, ui
```

## Команды

```bash
npm ci                 # зависимости
npm run dev:server     # API на :8080 (нужен DATABASE_URL)
npm run dev:web        # фронт с hot reload, /api проксируется на :8080
npm run typecheck      # tsc для сервера и фронта
npm test               # все тесты (Vitest, без внешней БД и сети)
npm run build          # web → dist/web, server → dist/server
npm run migrate        # миграции вручную (на старте сервер применяет их сам)
npm start              # продакшн-запуск из dist/
docker compose up      # приложение + PostgreSQL локально
```

Перед каждым коммитом: `npm run typecheck && npm test && npm run build` — всё зелёное.

## Переменные окружения (только имена, значения — в Railway Variables)

`NODE_ENV`, `PORT`, `PUBLIC_URL`, `DATABASE_URL`, `TELEGRAM_BOT_TOKEN`, `BOT_WEBHOOK_SECRET`, `BOT_USERNAME`,
`RATES_SYNC_SECRET`, `CRM_WEBHOOK_SECRET`, `UPLOADS_SIGNING_SECRET`, `SESSION_SECRET`,
`RATES_PROVIDER`, `RATES_SIMULATOR_INTERVAL_SEC`, `RATES_STALE_AFTER_SEC`,
`MARKET_FEED`, `MARKET_REFRESH_SEC`, `MARKET_STALE_AFTER_SEC`, `CRM_API_URL`, `CRM_API_TOKEN`,
`INITDATA_MAX_AGE_SEC`, `INITDATA_FUTURE_SKEW_SEC`, `MAX_OPEN_DEALS_PER_USER`, `MAX_ACTIVE_ALERTS_PER_USER`,
`DEMO_MODE`, `ALLOW_INSECURE_DEV`. Шаблон — `.env.example`. Новую переменную добавляйте в `config.ts`, `.env.example` и README.

## Инварианты безопасности и финтеха (не ломать)

1. **Без секретов в коде и коммитах.** Только `.env.example`. Токены не логируются и не попадают в ответы API.
2. **initData проверяется на сервере** в каждой приватной ручке (GET и POST): HMAC-SHA256, `timingSafeEqual`,
   окно `auth_date`, запрет будущего времени. `initDataUnsafe` на клиенте — только для приветствия, не для доступа.
   В production без `TELEGRAM_BOT_TOKEN` приватные ручки отвечают `503` (fail-closed). `ALLOW_INSECURE_DEV` в production запрещён.
3. **Деньги считает только сервер** (`decimal.js`, `NUMERIC` в БД). Клиент не присылает курс или итог. Ступень от 10 000
   подставляется автоматически. Выплата округляется вниз, списание — вверх.
4. **Нет IDOR.** Заявки, чат, алерты, загрузки выбираются по `id` **и** `user_id` из проверенного initData. Чужое → `404`.
5. **Идемпотентность.** `POST /api/deals` требует `Idempotency-Key`: `UNIQUE(user_id, key)` + хэш тела; повтор
   с другим телом → `409`. Фиксация курса — 60 минут, просроченная фиксация не принимается.
6. **Протухший курс не показывается и не продаётся.** Курс старше `RATES_STALE_AFTER_SEC` или с перевёрнутым спредом
   отдаётся как `null`/`stale` и блокирует расчёт (`409`). Справочные курсы крипты — то же по `MARKET_STALE_AFTER_SEC`.
7. **Вебхуки с секретами:** бот — `X-Telegram-Bot-Api-Secret-Token`, курсы — `RATES_SYNC_SECRET`, CRM — `CRM_WEBHOOK_SECRET`.
   У каждого канала свой секрет.
8. **Адреса кошельков:** TRC-20 (Base58Check) и ERC-20 проверяются на сервере. Адрес не той сети отклоняется.
9. **Загрузки:** тип проверяется по сигнатуре файла, отдаются только по подписанной ссылке.
10. **Rate limits и аудит:** `429` + `Retry-After`, подозрительные действия пишутся в `abuse_events`.
11. **Миграции только вперёд:** новая логика — новый файл `migrations/NNN_*.sql`, существующие не редактировать.

## Бренд-код

- Цвета: фиолетовый `#5B2BEF`, глубокий `#160A45`, лайм `#C8F560`. Градиенты и тени — только через CSS-переменные
  из `styles.css` (`--grad-deep`, `--grad-board`, `--grad-cta`, `--shadow-card`).
- Шрифты: Manrope 800 с плотным трекингом в заголовках, JetBrains Mono (tabular) в цифрах.
- Тёмная тема берёт поверхности из `themeParams` Telegram, акценты остаются фирменными. В `setHeaderColor`,
  `setBackgroundColor` и `MainButton.setParams` передавать только `#RRGGBB` (иначе `WebAppBottomButtonParamInvalid`).
- Контраст текста — не ниже WCAG AA (4,5:1). Анимации уважают `prefers-reduced-motion`.
- Каждому экрану нужны состояния загрузки (скелетон), пустое состояние и ошибка с повтором.

## Комплаенс-тексты (P0)

- **Обязательно:** «Курсы не являются публичной офертой» и «Курс от 10 000» рядом с курсами и калькулятором.
- **Запрещено:** «лучший курс», «выгоднее всех», «гарантируем доход», «без KYC», «анонимно»,
  «без проверок и документов», «обход ограничений», «обнал», «персональный курс», «индивидуальные условия».
- **Без негативных клише:** «без обмана», «без скрытых комиссий», «без сюрпризов», «честный курс».
- Без названий конкурентов в интерфейсе. Точный адрес кассы не показывается (только «м. Вавиловская»; маршрут — от менеджера после заявки).
- Справочные курсы крипты подписаны «Справочно, не направления обмена».

Проверка перед коммитом:

```bash
grep -rniE "лучший курс|выгоднее всех|гарантируем доход|без kyc|анонимно|без проверок|обход ограничений|обнал|персональный курс|индивидуальные условия|без обмана|без скрытых|без сюрпризов|честный курс" web/src src/server
```

## Деплой на Railway

1. Пуш в `main` репозитория `anar211/algoritm-webapp`. Если автодеплой не сработал — Redeploy сервиса `app` в Railway.
2. Сборка по `Dockerfile`, в ней гоняются тесты: красные тесты = деплоя нет.
3. Секреты задаются только в Railway → Variables (значения вводит владелец проекта, не агент).
4. Проверка: `GET /api/health` → `ok: true, db: true, insecure: false`; в логах — `[bot] webhook, menu button and commands configured`.
5. Бот, BotFather, GitHub и аккаунт Railway — зона владельца. Агент не запрашивает токены в чате.

## Проверка песочницы

- Mini App в Telegram → создать заявку → в боте `/demo_step` (при `DEMO_MODE=true`): статус идёт
  `pending → confirmed → in_cashdesk → completed`, «менеджер» отвечает в чат, приходит уведомление.
- То же на экране заявки: блок «Песочница CRM» → «Следующий статус» (только своя заявка).
- Внутренние ручки CRM — с заголовком `X-Crm-Secret` (примеры в README).
- Песочница работает только с заявками проверенного пользователя и не раскрывает чужие данные.

## Чего не делать

- Не отправлять реальные заявки, не нагружать и не парсить сервисы конкурентов (их можно смотреть только как пользователь).
- Не отключать проверку initData, rate limits, CSP или тесты ради «быстрого фикса».
- Не показывать курс без отметки времени и не скрывать дисклеймеры.
