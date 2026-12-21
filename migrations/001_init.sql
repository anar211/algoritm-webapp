-- «Алгоритм | Обмен валюты» — базовая схема
-- Деньги и курсы только в NUMERIC, время — timestamptz (UTC).

CREATE TABLE users (
  id             BIGINT PRIMARY KEY,               -- Telegram user id (только из проверенного initData / webhook)
  username       TEXT,
  first_name     TEXT,
  language_code  TEXT,
  first_source   TEXT,                              -- метка источника из startapp (…__src_<source>)
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Кэш курсов (RatesProvider). 3 метки времени:
--   sent_at    — когда источник отправил сообщение (heartbeat канала)
--   checked_at — когда котировки последний раз успешно прочитаны (свежесть цены)
--   updated_at — когда число реально изменилось (тихий рынок ≠ протухший курс)
CREATE TABLE rates (
  code         TEXT PRIMARY KEY,                    -- USD_NEW, USD_OLD, EUR, EUR_500, USDT_RUB, USDT_USD, USDT_EUR, WORN_USD…
  kind         TEXT NOT NULL CHECK (kind IN ('cash', 'usdt', 'usdt_fx', 'ladder')),
  cur          TEXT NOT NULL,
  label        TEXT NOT NULL,
  buy          NUMERIC(20, 6),                      -- «Сдаёте»: по этому курсу мы покупаем у клиента
  sell         NUMERIC(20, 6),                      -- «Покупаете»: по этому курсу мы продаём клиенту
  buy_steps    JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{up_to, rate, label?}]
  sell_steps   JSONB NOT NULL DEFAULT '[]'::jsonb,
  decimals     INT NOT NULL DEFAULT 2,
  source       TEXT NOT NULL DEFAULT 'unknown',
  sent_at      TIMESTAMPTZ,
  checked_at   TIMESTAMPTZ NOT NULL,
  updated_at   TIMESTAMPTZ NOT NULL
);

-- Фиксация курса на 60 минут (rate_lock_id)
CREATE TABLE rate_locks (
  id           UUID PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id),
  product      TEXT NOT NULL,
  rate_code    TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  rate         NUMERIC(20, 6) NOT NULL,
  base_amount  NUMERIC(20, 2) NOT NULL,             -- сумма в валюте/USDT, по которой выбрана ступень
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ
);
CREATE INDEX rate_locks_user_idx ON rate_locks (user_id, created_at DESC);

CREATE TABLE deals (
  id               BIGSERIAL PRIMARY KEY,
  user_id          BIGINT NOT NULL REFERENCES users(id),
  external_ref     TEXT GENERATED ALWAYS AS ('algoritm:deal:' || id::text) STORED UNIQUE, -- внешний id для CRM
  product          TEXT NOT NULL CHECK (product IN ('cash', 'usdt_cash', 'usdt_fx', 'worn', 'invoice', 'xfer')),
  title            TEXT NOT NULL,                   -- «USDT → Наличные ₽»
  rate_code        TEXT,
  side             TEXT CHECK (side IN ('buy', 'sell')),
  give_cur         TEXT NOT NULL,
  give_amount      NUMERIC(20, 2),
  get_cur          TEXT NOT NULL,
  get_amount       NUMERIC(20, 2),
  rate             NUMERIC(20, 6),
  network          TEXT CHECK (network IN ('TRC20', 'ERC20')),
  wallet_address   TEXT,
  details          JSONB NOT NULL DEFAULT '{}'::jsonb,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'confirmed', 'in_cashdesk', 'completed', 'canceled', 'expired')),
  source           TEXT,
  rate_lock_id     UUID REFERENCES rate_locks(id),
  lock_expires_at  TIMESTAMPTZ,
  idempotency_key  TEXT NOT NULL,
  request_hash     TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deals_idem_uq UNIQUE (user_id, idempotency_key),
  CONSTRAINT deals_amounts_positive CHECK (
    (give_amount IS NULL OR give_amount > 0) AND (get_amount IS NULL OR get_amount > 0))
);
CREATE INDEX deals_user_idx ON deals (user_id, created_at DESC);
CREATE INDEX deals_open_idx ON deals (status, lock_expires_at) WHERE status IN ('pending', 'confirmed');

CREATE TABLE deal_status_history (
  id          BIGSERIAL PRIMARY KEY,
  deal_id     BIGINT NOT NULL REFERENCES deals(id),
  from_status TEXT,
  to_status   TEXT NOT NULL,
  actor       TEXT NOT NULL,                        -- client | crm | system | demo
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX deal_status_history_deal_idx ON deal_status_history (deal_id);

CREATE TABLE chat_messages (
  id                   BIGSERIAL PRIMARY KEY,
  user_id              BIGINT NOT NULL REFERENCES users(id),
  deal_id              BIGINT REFERENCES deals(id),
  author               TEXT NOT NULL CHECK (author IN ('client', 'manager', 'system')),
  kind                 TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'deal_context')),
  body                 TEXT NOT NULL,
  external_message_id  TEXT UNIQUE,                 -- идемпотентность входящих от CRM
  idempotency_key      TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chat_idem_uq UNIQUE (user_id, idempotency_key)
);
CREATE INDEX chat_user_idx ON chat_messages (user_id, id);
-- Карточка-контекст сделки вставляется в чат ровно один раз
CREATE UNIQUE INDEX chat_deal_context_uq ON chat_messages (user_id, deal_id) WHERE kind = 'deal_context';

CREATE TABLE rate_alerts (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  rate_code     TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  direction     TEXT NOT NULL CHECK (direction IN ('above', 'below')),
  target        NUMERIC(20, 6) NOT NULL CHECK (target > 0),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  triggered_at  TIMESTAMPTZ,
  triggered_rate NUMERIC(20, 6)
);
CREATE INDEX rate_alerts_active_idx ON rate_alerts (rate_code, side) WHERE active;
CREATE INDEX rate_alerts_user_idx ON rate_alerts (user_id);

-- Outbox для CrmSyncAdapter
CREATE TABLE outbox_events (
  id               BIGSERIAL PRIMARY KEY,
  event_type       TEXT NOT NULL,                   -- deal.created | deal.canceled | chat.message
  external_ref     TEXT NOT NULL,                   -- algoritm:deal:<id> / algoritm:msg:<id>
  idempotency_key  TEXT NOT NULL UNIQUE,
  payload          JSONB NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'dead')),
  attempts         INT NOT NULL DEFAULT 0,
  next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at          TIMESTAMPTZ
);
CREATE INDEX outbox_pending_idx ON outbox_events (next_attempt_at) WHERE status = 'pending';

-- Журнал подозрительных событий (анти-абьюз)
CREATE TABLE abuse_events (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT,
  ip          TEXT,
  kind        TEXT NOT NULL,                        -- bad_init_data | stale_init_data | rate_limited | quota_exceeded | bad_webhook_secret | bad_internal_secret | idempotency_conflict
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX abuse_events_created_idx ON abuse_events (created_at DESC);

-- Фото ветхих купюр: хранятся в БД (не в /public), отдаются по короткоживущей подписанной ссылке
CREATE TABLE uploads (
  id          UUID PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id),
  deal_id     BIGINT REFERENCES deals(id),
  mime        TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes  INT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX uploads_user_idx ON uploads (user_id);
