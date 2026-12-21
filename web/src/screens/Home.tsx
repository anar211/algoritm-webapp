import { useState } from 'react';
import { Brand, Disclaimer, ErrorState, Icon, Sk, Steps, useNow } from '../components/ui';
import { useNav } from '../lib/store';
import { isStale, useRates } from '../lib/hooks';
import { ago, officeNow, rate } from '../lib/format';
import { haptic, inTelegram } from '../lib/tg';
import type { RatesBoard } from '../lib/api';

const CASH_ROWS: { code: string; ico: string; sub: string }[] = [
  { code: 'USD_NEW', ico: '$', sub: '₽ за 1 $, нового образца' },
  { code: 'USD_OLD', ico: '$', sub: 'старого образца' },
  { code: 'EUR', ico: '€', sub: '₽ за 1 €' },
  { code: 'EUR_500', ico: '€', sub: 'купюры 500 €' },
];

export function OfficePill() {
  useNow(30_000);
  const st = officeNow();
  return (
    <span className="status-pill" aria-live="polite">
      <span className={`dot ${st.open ? 'live' : ''}`} />
      {st.text}
    </span>
  );
}

function RatesBoardCard() {
  const { data, isLoading, isError, refetch, dataUpdatedAt } = useRates();
  const push = useNav((s) => s.push);
  const [tab, setTab] = useState<'cash' | 'usdt'>('cash');
  useNow(5_000);
  const stale = isStale(data);

  if (isError && !data) return <ErrorState text="Табло курсов не загрузилось" onRetry={() => refetch()} />;

  return (
    <section className="board" aria-label="Табло курсов">
      <div className="board-head">
        <span className="board-title">Курс, ₽</span>
        <span className="board-live">
          <span className={`dot ${!stale && data ? 'lime' : ''}`} />
          {isLoading ? 'Загружаем…' : stale ? 'Обновляем курс' : `Обновлено ${ago(data?.updatedAt)}`}
        </span>
      </div>
      <div className="board-tabs" role="tablist">
        {(
          [
            ['cash', 'Наличные'],
            ['usdt', 'USDT'],
          ] as const
        ).map(([k, t]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            className={`board-tab ${tab === k ? 'on' : ''}`}
            onClick={() => {
              haptic.select();
              setTab(k);
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="board-cols">
        <span>{tab === 'cash' ? 'Валюта' : 'Направление'}</span>
        <span>Сдаёте</span>
        <span>Покупаете</span>
      </div>
      {isLoading || !data ? (
        [0, 1, 2, 3].map((i) => (
          <div className="board-row" key={i}>
            <div className="board-name">
              <Sk h={30} w={30} r={10} />
              <Sk h={14} w={90} />
            </div>
            <Sk h={16} w={64} style={{ marginLeft: 'auto' }} />
            <Sk h={16} w={64} style={{ marginLeft: 'auto' }} />
          </div>
        ))
      ) : stale ? (
        <div className="board-stale">
          <Icon name="clock" />
          <span>Курс обновляется. Чтобы не показывать устаревшую цену, табло вернётся через минуту.</span>
        </div>
      ) : tab === 'cash' ? (
        CASH_ROWS.map((r) => <CashRow key={r.code} board={data} {...r} stamp={dataUpdatedAt} onOpen={() => push({ name: 'cash', code: r.code })} />)
      ) : (
        <UsdtRows board={data} stamp={dataUpdatedAt} />
      )}
      <div className="board-foot">
        <span>Курсы не являются публичной офертой</span>
        <span>от 10 000 — опт</span>
      </div>
    </section>
  );
}

function CashRow({ board, code, ico, sub, onOpen, stamp }: { board: RatesBoard; code: string; ico: string; sub: string; onOpen: () => void; stamp: number }) {
  const r = board.rates[code];
  if (!r) return null;
  return (
    <button className="board-row" onClick={onOpen} aria-label={`${r.label}: сдаёте ${rate(r.buy)}, покупаете ${rate(r.sell)} — посчитать`}>
      <span className="board-name">
        <span className="cur-ico">{ico}</span>
        <span>
          <b>{r.label}</b>
          <small>{sub}</small>
        </span>
      </span>
      <span className="board-val buy num">
        <span key={`${stamp}b`} className="flash">
          {rate(r.buy)}
        </span>
      </span>
      <span className="board-val num">
        <span key={`${stamp}s`} className="flash">
          {rate(r.sell)}
        </span>
      </span>
    </button>
  );
}

function UsdtRows({ board, stamp }: { board: RatesBoard; stamp: number }) {
  const push = useNav((s) => s.push);
  const rub = board.usdt.USDT_RUB;
  const usd = board.usdt.USDT_USD;
  const eur = board.usdt.USDT_EUR;
  return (
    <>
      {rub && (
        <button className="board-row" onClick={() => push({ name: 'usdt', cashCur: 'RUB' })}>
          <span className="board-name">
            <span className="cur-ico">₮</span>
            <span>
              <b>USDT ⇄ ₽</b>
              <small>₽ за 1 USDT</small>
            </span>
          </span>
          <span className="board-val buy num">
            <span key={`${stamp}b`} className="flash">
              {rate(rub.buy)}
            </span>
          </span>
          <span className="board-val num">
            <span key={`${stamp}s`} className="flash">
              {rate(rub.sell)}
            </span>
          </span>
        </button>
      )}
      {[
        ['USD', usd, '$'],
        ['EUR', eur, '€'],
      ].map(([cur, r, sign]) =>
        r && typeof r === 'object' ? (
          <button key={cur as string} className="board-row" onClick={() => push({ name: 'usdt', cashCur: cur as 'USD' | 'EUR' })}>
            <span className="board-name">
              <span className="cur-ico">{sign as string}</span>
              <span>
                <b>USDT ⇄ {sign as string}</b>
                <small>без пересчёта в ₽</small>
              </span>
            </span>
            <span className="board-val buy num">{r.buyPct ?? '—'}</span>
            <span className="board-val num">{r.sellPct ?? '—'}</span>
          </button>
        ) : null,
      )}
    </>
  );
}

const TILES: { t: string; ico: string; go: Parameters<ReturnType<typeof useNav.getState>['push']>[0]; primary?: boolean }[] = [
  { t: 'Наличные $ / €', ico: '$€', go: { name: 'cash' }, primary: true },
  { t: 'USDT ⇄ Рубли', ico: '₮₽', go: { name: 'usdt', cashCur: 'RUB' } },
  { t: 'USDT ⇄ $ / €', ico: '₮$', go: { name: 'usdt', cashCur: 'USD' } },
  { t: 'Ветхие купюры', ico: '%', go: { name: 'worn' } },
  { t: 'Инвойсы за рубежом', ico: '⇢', go: { name: 'invoice' } },
  { t: 'Перестановки', ico: '⇄', go: { name: 'xfer' } },
];

export function Home() {
  const push = useNav((s) => s.push);
  const tab = useNav((s) => s.tab);
  return (
    <>
      <div className="topbar">
        <Brand />
        <OfficePill />
      </div>
      {!inTelegram && (
        <div className="dev-banner">Вы открыли превью в браузере: курсы и калькулятор работают, а заявку можно оформить из Telegram.</div>
      )}
      <RatesBoardCard />

      <div className="section">
        <div className="section-head">
          <h2>Что меняем</h2>
          <span className="muted small">расчёт за 1 тап</span>
        </div>
        <div className="tiles">
          {TILES.map((x) => (
            <button key={x.t} className={`tile ${x.primary ? 'primary' : ''}`} onClick={() => push(x.go)}>
              <span className="tile-ico">{x.ico}</span>
              <b>{x.t}</b>
            </button>
          ))}
        </div>
      </div>

      <button className="card card-press row section" style={{ width: '100%', textAlign: 'left' }} onClick={() => push({ name: 'alerts' })}>
        <span className="tile-ico">
          <Icon name="bell" size={20} />
        </span>
        <span className="grow">
          <b style={{ color: 'var(--heading)' }}>Уведомить о курсе</b>
          <div className="muted small">Напишем в Telegram, когда курс достигнет цели</div>
        </span>
        <span className="chev">
          <Icon name="chev" />
        </span>
      </button>

      <div className="section card">
        <h3 style={{ marginBottom: 14 }}>Как проходит обмен</h3>
        <Steps
          active={-1}
          items={[
            { t: 'Посчитайте', s: 'курс сразу' },
            { t: 'Зафиксируйте', s: 'на 60 минут' },
            { t: 'Приезжайте', s: 'м. Вавиловская' },
          ]}
        />
      </div>

      <button className="section card card-press" style={{ width: '100%', textAlign: 'left' }} onClick={() => tab('office')}>
        <div className="row between">
          <h3>Касса у м. Вавиловская</h3>
          <Icon name="chev" />
        </div>
        <ul className="bullets mt8">
          <li>Ежедневно 9:00–23:00</li>
          <li>Вход с вывеской «Дополнительный офис», бесплатная парковка</li>
          <li>Маршрут пришлёт менеджер после заявки</li>
        </ul>
      </button>
      <Disclaimer />
    </>
  );
}
