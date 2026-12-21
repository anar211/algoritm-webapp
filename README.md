# Алгоритм | Обмен валюты — Telegram Mini App + бот

Альтернативный Mini App и бот для обменного сервиса «Алгоритм» (касса у м. Вавиловская, 9:00–23:00 МСК).
Бот: [@algoritm_mini_app_bot](https://t.me/algoritm_mini_app_bot). Ресерч и UX-решения — в [RESEARCH.md](RESEARCH.md).

## Что внутри

- **WebApp** (React 18 + TypeScript + Vite, Zustand, TanStack Query, чистый CSS на бренд-токенах):
  главная с живым табло «Сдаёте / Покупаете», калькулятор наличных `$ / € ⇄ ₽` и сценарий `USDT ⇄ Наличные ₽ / $ / €`
  с фиксацией курса на 60:00, ветхие купюры (лесенка + фото), инвойсы, перестановки, мои заявки, экран сделки,
  чат с менеджером, касса, уведомления о курсе. На каждом экране 4 состояния: skeleton, empty, error с повтором, content.
- **Бэкенд** (Node 20+/22, Express, TypeScript, `pg`, Zod, `decimal.js`): серверный расчёт, PostgreSQL, Outbox для CRM, воркеры.
- **Бот** (webhook): `/start` с deep-links, web_app-кнопки, Menu Button, уведомления о заявках, ответах менеджера и курсе, `/demo_step`.

```
src/server/
  auth/        initData (HMAC-SHA256, timingSafeEqual, auth_date) + middleware
  domain/      деньги (Decimal), ступени и расчёт, крипто-адреса, статусы, справочник
  rates/       RatesProvider (симулятор), репозиторий курсов (3 метки времени)
  crm/         CrmSyncAdapter (HTTP / dry-run), outbox + backoff
  services/    заявки, чат, алерты, курсы, песочница, загрузки, уведомления
  bot/         Bot API клиент, обработчики апдейтов, настройка webhook/menu
  security/    заголовки, CORS, rate limit, аудит abuse_events
web/src/       экраны, компоненты, обёртка Telegram SDK
migrations/    SQL-миграции (применяются при старте)
tests/         автотесты (vitest + PGlite — настоящий PostgreSQL в WASM)
```

## Схема БД (ER)

```
users (id = Telegram id) ─┬─< deals ─┬─< deal_status_history
                          │          ├─< chat_messages (deal_id, kind=deal_context — уникально на сделку)
                          │          └─< uploads (фото ветхих купюр, bytea)
                          ├─< rate_locks ──> deals.rate_lock_id
                          ├─< chat_messages
                          └─< rate_alerts
rates (code PK: USD_NEW, USD_OLD, EUR, EUR_500, USDT_RUB, USDT_USD, USDT_EUR, WORN_*)
outbox_events (idempotency_key UNIQUE, status pending|sent|dead, attempts, next_attempt_at)
abuse_events (bad_init_data, rate_limited, quota_exceeded, bad_webhook_secret, …)
schema_migrations
```

Ключевые инварианты в схеме:
- деньги и курсы — `NUMERIC`, никаких `FLOAT`; `CHECK (amount > 0)`;
- `deals UNIQUE (user_id, idempotency_key)` + `request_hash` — идемпотентность;
- `deals.external_ref` — генерируемая колонка `algoritm:deal:<id>`;
- `chat_messages.external_message_id UNIQUE` — идемпотентность входящих от CRM;
- частичный уникальный индекс `(user_id, deal_id) WHERE kind='deal_context'` — карточка сделки в чате ровно одна.

## Интеграционные контракты

### RatesProvider

Два пути наполнения кэша `rates`:
1. **Push** — `POST /api/internal/rates`, заголовок `X-Rates-Secret`.
   ```json
   { "source": "provider-x", "sentAt": "2026-12-18T11:42:00.000Z",
     "rates": [{ "code": "USD_NEW", "buy": "85.25", "sell": "85.70",
                 "buySteps":  [{ "up_to": 9999.99, "rate": 85.25 }, { "up_to": null, "rate": 85.55 }],
                 "sellSteps": [{ "up_to": 9999.99, "rate": 85.70 }, { "up_to": null, "rate": 85.45 }] }] }
   ```
2. **Pull** — интерфейс `RatesProvider.fetch()`; в MVP — `SimulatedRatesProvider` (случайное блуждание, спред, ступени,
   «тихий рынок»), воркер раз в `RATES_SIMULATOR_INTERVAL_SEC`. `RATES_PROVIDER=push` выключает симулятор.

Три метки времени: `sent_at` — heartbeat источника, `checked_at` — последнее успешное чтение (определяет свежесть),
`updated_at` — когда число реально поменялось. Свежесть: `now − checked_at ≤ RATES_STALE_AFTER_SEC`.
Протухший курс и перевёрнутый спред (`buy > sell`) не показываются (`null`, `stale: true`) и блокируют расчёт/заявки (`409`).

Публичные ручки: `GET /api/rates` (табло, `tiers`, `usdt`, `ladders`) и `GET /api/usdt/quote` (`clientSells` / `clientBuys`,
`rateUnit`, `lockMinutes`, `lockState`, `fresh`, `stale`, `steps`) — по контракту ТЗ.

### Справочные курсы крипты

`GET /api/market` — BTC, ETH, TON в $ и ₽, изменение за 24 ч и мини-график за 24 ч. Это **справочные** значения,
не направления обмена: в интерфейсе они подписаны «Справочно», единственное направление в блоке — USDT ⇄ ₽ из `RatesProvider`.
Источник — публичный индикатив CoinGecko без ключа; опрашивает только сервер (`MARKET_REFRESH_SEC`, по умолчанию 120 с),
результат кэшируется в таблице `market_tickers`. Сбой источника не затирает кэш; если кэша нет — включается
демо-симулятор, и блок помечается «Демо-данные». Значения старше `MARKET_STALE_AFTER_SEC` (900 с) не отдаются.
`MARKET_FEED=coingecko|demo|off`.

### CrmSyncAdapter

- **Исходящий поток (Outbox):** создание заявки, отмена клиентом и сообщение в чат пишутся в `outbox_events` **в той же транзакции**,
  что и данные. Воркер (`FOR UPDATE SKIP LOCKED`) доставляет с экспоненциальным backoff (5 с → … → 1 ч, джиттер, `dead` после 10 попыток).
  Payload: `externalRef` (`algoritm:deal:<id>`), строковые суммы (`"263447.10"`), ISO-8601, заголовок `Idempotency-Key`.
  Перед повтором `deal.created` — сверка `findDealByExternalRef`, чтобы не создать дубль.
  Без `CRM_API_URL` — `DryRunCrmAdapter` (журнал в логах).
- **Входящие вебхуки** (`X-Crm-Secret`):
  - `POST /api/internal/deals/:id/status` `{ "status": "confirmed|in_cashdesk|completed|canceled|expired" }` — переходы по статусной машине;
    `confirmed` закрепляет курс на 60 минут с момента подтверждения; клиент получает уведомление в боте;
  - `POST /api/internal/chat/inbound` `{ "telegramId": "…", "dealId": 1, "text": "…", "externalMessageId": "crm-1" }` — идемпотентно.

Статусы: `pending → confirmed → in_cashdesk → completed`, а также `canceled` / `expired`
(фоновая задача переводит в `expired`, если фиксация истекла до кассы).

### Healthcheck

`GET /api/health` → `{ "ok": true, "db": true, "insecure": false, "rates": { "fresh": true, "lastCheckedAt": "…" }, "version": "…" }`.
`insecure: true`, если не задан токен бота или любой из секретов, секреты короче 24 символов, совпадают между собой или с токеном,
либо включён dev-режим.

## Безопасность

| Требование | Где |
|---|---|
| initData: HMAC-SHA256 с ключом `HMAC("WebAppData", token)`, `timingSafeEqual`, дубли ключей отклоняются | `src/server/auth/initData.ts` |
| `auth_date`: окно 24 ч (`INITDATA_MAX_AGE_SEC`), будущее ≤ 5 мин — на **всех** приватных GET и POST/DELETE | `auth/middleware.ts` |
| Идентичность только из initData; `user_id` из тела/query игнорируется (есть тест) | `auth/middleware.ts`, `tests/api.test.ts` |
| Fail-closed: в production без `TELEGRAM_BOT_TOKEN` приватные ручки → `503`; dev-режим в production игнорируется | `config.ts`, `auth/middleware.ts` |
| IDOR: `WHERE id = $1 AND user_id = $2` для сделки, отмены, чата, алертов, фиксаций, демо | `services/*` |
| Webhook бота: `X-Telegram-Bot-Api-Secret-Token`, constant-time | `app.ts` |
| Отдельные секреты: `BOT_WEBHOOK_SECRET`, `RATES_SYNC_SECRET`, `CRM_WEBHOOK_SECRET`, `UPLOADS_SIGNING_SECRET`, `SESSION_SECRET` (зарезервирован) | `config.ts` |
| Серверный расчёт: курс из БД/фиксации, ступени на сервере, присланный `rate` игнорируется | `services/deals.ts` |
| Деньги: строгий парсинг (без NaN/Infinity/экспоненты/отрицательных), `MAX_AMOUNT`, минимумы (USDT от 3 000, инвойсы от 10 000), NUMERIC | `domain/money.ts` |
| Адреса: TRC-20 `^T[1-9A-HJ-NP-Za-km-z]{33}$` + Base58Check, ERC-20 `^0x[0-9a-fA-F]{40}$`, кросс-сетевая подмена отклоняется | `domain/crypto.ts` |
| Идемпотентность: `Idempotency-Key` для заявок и сообщений, advisory lock на пользователя, 409 при другом теле | `services/deals.ts`, `services/chat.ts` |
| Rate limit: `trust proxy = 1`, лимиты по IP и по Telegram id, `429 + Retry-After`; квоты: 5 открытых заявок, 30 алертов, 30 фото/день | `security/http.ts` |
| Аудит: `abuse_events` (без сырых initData и секретов) | `security/audit.ts` |
| Заголовки: `nosniff`, `Referrer-Policy`, без `X-Powered-By`, CSP с `frame-ancestors https://web.telegram.org https://*.telegram.org`, HSTS, строгий CORS | `security/http.ts` |
| Экранирование: HTML-escape в сообщениях бота, React экранирует UI | `bot/telegram.ts` |
| Загрузки: MIME по magic bytes (JPEG/PNG/WebP), ≤ 10 МБ, хранение в БД (не в `/public`), выдача по подписанной ссылке на 10 минут | `services/uploads.ts` |
| Чистый Git: только `.env.example`, `.env*` в `.gitignore` | — |

Не реализовано в MVP: проверка EIP-55 checksum для ERC-20 в смешанном регистре (формат проверяется строго).

## Telegram-нативность

`ready()`, `expand()`, `MainButton` (с прогрессом и disabled), `BackButton`, `HapticFeedback` на ключевых действиях,
`disableVerticalSwipes()` на шагах ввода, `viewportStableHeight` → `--tg-vh`, `safe-area-inset-bottom`,
`themeParams` → поверхности тёмной темы (акценты `#5B2BEF` / `#C8F560` остаются), `setHeaderColor/BackgroundColor`,
`CloudStorage` для последней пары/суммы с фолбэком в `localStorage`. В обычном браузере — свои кнопки вместо нативных,
курсы и калькулятор работают, мутации защищены сервером.

Deep-links: `/start <product>` и `t.me/algoritm_mini_app_bot?startapp=<product>__src_<source>`,
`product ∈ cash | usdt | worn | invoice | xfer | manager`. Неизвестный параметр открывает главную.
Метка источника сохраняется в `users.first_source` и `deals.source` (берётся из подписанного `start_param`).

## Переменные окружения

См. [.env.example](.env.example). Обязательные в Railway:

| Переменная | Значение |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `NODE_ENV` | `production` |
| `TELEGRAM_BOT_TOKEN` | токен из @BotFather |
| `BOT_USERNAME` | `algoritm_mini_app_bot` |
| `BOT_WEBHOOK_SECRET`, `RATES_SYNC_SECRET`, `CRM_WEBHOOK_SECRET`, `UPLOADS_SIGNING_SECRET`, `SESSION_SECRET` | разные случайные строки ≥ 32 символов (`openssl rand -hex 32`) |
| `DEMO_MODE` | `true` — включает песочницу CRM |

`PUBLIC_URL` на Railway можно не задавать: берётся из `RAILWAY_PUBLIC_DOMAIN`. `PORT` Railway задаёт сам.

## Локальный запуск

```bash
npm ci
npm test                 # 60 автотестов, внешняя БД не нужна (PGlite)
npm run build
# вариант 1: Docker
docker compose up --build            # http://localhost:8080
# вариант 2: свой PostgreSQL
DATABASE_URL=postgres://localhost:5432/algoritm ALLOW_INSECURE_DEV=true npm start
# разработка фронта с hot reload (прокси /api → :8080)
npm run dev:web
```

`ALLOW_INSECURE_DEV=true` (только при `NODE_ENV≠production`) пускает приватные запросы без Telegram от тестового пользователя;
`/api/health` в этом режиме честно показывает `insecure: true`.

Миграции применяются автоматически при старте (`advisory lock`), отдельно: `npm run migrate`.

## Деплой на Railway

1. New Project → Deploy from GitHub repo → `algoritm-webapp` (сборка по `Dockerfile`, в сборке гоняются тесты; `railway.json` задаёт `healthcheckPath: /api/health`).
2. Add → Database → PostgreSQL. В сервисе приложения: `DATABASE_URL = ${{Postgres.DATABASE_URL}}`.
3. Variables — из таблицы выше. Settings → Networking → Generate Domain.
4. При старте сервис сам вызывает `setWebhook` (с `secret_token`), `setChatMenuButton` (web_app) и `setMyCommands`.
5. В @BotFather: Bot Settings → Configure Mini App → Enable Mini App → URL `https://<домен>.up.railway.app` (нужно для ссылок `?startapp=`).
6. Проверка: `https://<домен>/api/health` → `ok: true, db: true, insecure: false`.

## Песочница CRM (приёмка)

- В боте: создайте заявку в Mini App и отправьте `/demo_step` — статус **вашей последней открытой** заявки сдвинется
  `pending → confirmed → in_cashdesk → completed`, «менеджер» ответит в чат, придёт уведомление в Telegram.
- В WebApp: экран заявки → блок «Песочница CRM» → «Следующий статус» (только для своей заявки, проверка по initData).
- Через внутренние ручки:
  ```bash
  curl -X POST https://<домен>/api/internal/deals/1/status -H "X-Crm-Secret: $CRM_WEBHOOK_SECRET" \
       -H 'content-type: application/json' -d '{"status":"confirmed"}'
  curl -X POST https://<домен>/api/internal/chat/inbound -H "X-Crm-Secret: $CRM_WEBHOOK_SECRET" \
       -H 'content-type: application/json' -d '{"telegramId":"<ваш id>","dealId":1,"text":"Здравствуйте!","externalMessageId":"crm-1"}'
  ```
Песочница не раскрывает чужие данные: демо-ручка и `/demo_step` работают только с заявками проверенного пользователя.

## Автотесты

`npm test` — 65 тестов:
- `tests/initData.test.ts` — валидная подпись, подделанный хэш, подмена `user.id`, чужой токен, устаревший `auth_date`, будущее, нет `user.id`;
- `tests/pricing.test.ts` — ступени до/от 10 000, «Сдаёте/Покупаете», обратный расчёт, округление, перевёрнутый спред, некорректные суммы;
- `tests/crypto.test.ts` — TRC-20 vs ERC-20, Base58Check, форматы;
- `tests/api.test.ts` — идемпотентность (повтор, параллельные запросы, другой payload), IDOR, fail-closed, webhook-секрет, фиксация курса, CRM-вебхуки, outbox, health.
- `tests/market.test.ts` — справочные курсы крипты: разбор ответа, мини-график, демо без источника, кэш при сбое, отказ от невалидных данных, протухание;
- `tests/ui.test.tsx` — smoke-тест интерфейса: главная и калькулятор рендерятся против реального бэкенда (jsdom).
