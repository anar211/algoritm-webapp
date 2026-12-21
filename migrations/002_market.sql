-- Справочные курсы криптовалют (BTC, ETH, TON). Это не направления обмена:
-- значения только для информации, хранятся как кэш последнего успешного опроса.
CREATE TABLE IF NOT EXISTS market_tickers (
  symbol      TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  usd         NUMERIC(24, 8) NOT NULL CHECK (usd > 0),
  rub         NUMERIC(24, 4) CHECK (rub IS NULL OR rub > 0),
  change_24h  NUMERIC(10, 4),
  spark       JSONB NOT NULL DEFAULT '[]'::jsonb,
  source      TEXT NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
