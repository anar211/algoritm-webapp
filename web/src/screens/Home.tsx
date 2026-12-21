import { useEffect, useRef, useState } from 'react';
import { Brand, Disclaimer, ErrorState, Icon, Sk, Steps, useNow } from '../components/ui';
import { useNav } from '../lib/store';
import { isStale, useRates } from '../lib/hooks';
import { ago, officeNow, rate } from '../lib/format';
import { haptic, inTelegram, tg } from '../lib/tg';
import type { RatesBoard } from '../lib/api';
import { CryptoCard } from './Crypto';

const CASH_ROWS: { code: string; ico: string; sub: string; tone: string }[] = [
  { code: 'USD_NEW', ico: '$', sub: '₽ за 1 $, нового образца', tone: 'usd' },
  { code: 'USD_OLD', ico: '$', sub: 'старого образца', tone: 'usd' },
  { code: 'EUR', ico: '€', sub: '₽ за 1 €', tone: 'eur' },
  { code: 'EUR_500', ico: '€', sub: 'купюры 500 €', tone: 'eur' },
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

/** Живые стрелки: сравниваем с прошлым значением и подсвечиваем изменение ~8 секунд. */
type Trend = { dir: 1 | -1; at: number };
function useTrends(values: Record<string, number | null | undefined>) {
  const prev = useRef<Record<string, number>>({});
  const trends = useRef<Record<string, Trend>>({});
  const sig = JSON.stringify(values);
  useEffect(() => {
    for (const [k, v] of Object.entries(values)) {
      if (typeof v !== 'number') continue;
      const p = prev.current[k];
      if (p !== undefined && p !== v) trends.current[k] = { dir: v > p ? 1 : -1, at: Date.now() };
      prev.current[k] = v;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return (k: string): Trend | null => {
    const t = trends.current[k];
    return t && Date.now() - t.at < 8000 ? t : null;
  };
}

function Val({ v, trend, buy, decimals = 2, text }: { v: number | null; trend: Trend | null; buy?: boolean; decimals?: number; text?: string }) {
  return (
    <span className={`board-val num ${buy ? 'buy' : ''}`}>
      <span key={String(v)} className="flash">
        {text ?? rate(v, decimals)}
      </span>
      {trend && <i className={`trend ${trend.dir > 0 ? 'up' : 'down'}`}>{trend.dir > 0 ? '▲' : '▼'}</i>}
    </span>
  );
}

function RatesBoardCard() {
  const { data, isLoading, isError, refetch } = useRates();
  const push = useNav((s) => s.push);
  const [tab, setTab] = useState<'cash' | 'usdt'>('cash');
  useNow(5_000);
  const stale = isStale(data);
  const vals: Record<string, number | null | undefined> = {};
  if (data) {
    for (const [k, r] of Object.entries(data.rates)) {
      vals[k + ':b'] = r.buy;
      vals[k + ':s'] = r.sell;
    }
    for (const [k, r] of Object.entries(data.usdt)) {
      vals[k + ':b'] = r.buy;
      vals[k + ':s'] = r.sell;
    }
  }
  const trend = useTrends(vals);

  if (isError && !data) return <ErrorState text="Табло курсов не загрузилось" onRetry={() => refetch()} />;

  return (
    <section className="board" aria-label="Табло курсов">
      <span className="aurora" aria-hidden="true" />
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
        CASH_ROWS.map((r) => <CashRow key={r.code} board={data} {...r} trend={trend} onOpen={() => push({ name: 'cash', code: r.code })} />)
      ) : (
        <UsdtRows board={data} trend={trend} />
      )}
      <div className="board-foot">
        <span>Курсы не являются публичной офертой</span>
        <span>от 10 000 — опт</span>
      </div>
    </section>
  );
}

function CashRow({ board, code, ico, sub, tone, onOpen, trend }: { board: RatesBoard; code: string; ico: string; sub: string; tone: string; onOpen: () => void; trend: (k: string) => Trend | null }) {
  const r = board.rates[code];
  if (!r) return null;
  return (
    <button className="board-row" onClick={onOpen} aria-label={`${r.label}: сдаёте ${rate(r.buy)}, покупаете ${rate(r.sell)} — посчитать`}>
      <span className="board-name">
        <span className={`cur-ico ${tone}`}>{ico}</span>
        <span>
          <b>{r.label}</b>
          <small>{sub}</small>
        </span>
      </span>
      <Val v={r.buy} buy trend={trend(code + ':b')} />
      <Val v={r.sell} trend={trend(code + ':s')} />
    </button>
  );
}

function UsdtRows({ board, trend }: { board: RatesBoard; trend: (k: string) => Trend | null }) {
  const push = useNav((s) => s.push);
  const rub = board.usdt.USDT_RUB;
  const fx: ['USD' | 'EUR', string][] = [
    ['USD', '$'],
    ['EUR', '€'],
  ];
  return (
    <>
      {rub && (
        <button className="board-row" onClick={() => push({ name: 'usdt', cashCur: 'RUB' })}>
          <span className="board-name">
            <span className="cur-ico usdt">₮</span>
            <span>
              <b>USDT ⇄ ₽</b>
              <small>₽ за 1 USDT</small>
            </span>
          </span>
          <Val v={rub.buy} buy trend={trend('USDT_RUB:b')} />
          <Val v={rub.sell} trend={trend('USDT_RUB:s')} />
        </button>
      )}
      {fx.map(([cur, sign]) => {
        const r = board.usdt[`USDT_${cur}`];
        if (!r) return null;
        return (
          <button key={cur} className="board-row" onClick={() => push({ name: 'usdt', cashCur: cur })}>
            <span className="board-name">
              <span className={`cur-ico ${cur === 'USD' ? 'usd' : 'eur'}`}>{sign}</span>
              <span>
                <b>USDT ⇄ {sign}</b>
                <small>без пересчёта в ₽</small>
              </span>
            </span>
            <Val v={r.buy} buy text={r.buyPct ?? '—'} trend={trend(`USDT_${cur}:b`)} />
            <Val v={r.sell} text={r.sellPct ?? '—'} trend={trend(`USDT_${cur}:s`)} />
          </button>
        );
      })}
    </>
  );
}

const TILES: { t: string; sub: string; ico: string; go: Parameters<ReturnType<typeof useNav.getState>['push']>[0]; primary?: boolean }[] = [
  { t: 'Наличные $ / €', sub: 'новые, старые, 500 €', ico: 'cash', go: { name: 'cash' }, primary: true },
  { t: 'USDT ⇄ Рубли', sub: 'TRC-20 · ERC-20', ico: 'usdt', go: { name: 'usdt', cashCur: 'RUB' } },
  { t: 'USDT ⇄ $ / €', sub: 'без пересчёта в ₽', ico: 'usdtfx', go: { name: 'usdt', cashCur: 'USD' } },
  { t: 'Ветхие купюры', sub: 'лесенка курса', ico: 'worn', go: { name: 'worn' } },
  { t: 'Инвойсы', sub: 'от 10 000 $', ico: 'invoice', go: { name: 'invoice' } },
  { t: 'Перестановки', sub: 'города и 10 стран', ico: 'globe', go: { name: 'xfer' } },
];

function Greeting() {
  const name = tg?.initDataUnsafe?.user?.first_name;
  const h = new Date().getHours(); // по времени пользователя
  const hello = h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  return (
    <div className="greeting">
      <h1>
        {hello}
        {name ? (
          <>
            , <span className="grad-text">{name}</span>
          </>
        ) : null}
      </h1>
      <p className="lead">Курс уже на табло — посчитайте обмен за пару тапов.</p>
      <ul className="hero-facts" aria-label="Коротко об обмене">
        <li>
          <Icon name="lock" size={15} />
          Курс на 60 мин
        </li>
        <li>
          <Icon name="pin" size={15} />
          м. Вавиловская
        </li>
        <li>
          <Icon name="chat" size={15} />
          Менеджер в чате
        </li>
      </ul>
    </div>
  );
}

export function Home() {
  const push = useNav((s) => s.push);
  const tab = useNav((s) => s.tab);
  return (
    <>
      <div className="topbar">
        <Brand />
        <OfficePill />
      </div>
      <Greeting />
      {!inTelegram && (
        <div className="dev-banner">Вы открыли превью в браузере: курсы и калькулятор работают, а заявку можно оформить из Telegram.</div>
      )}
      <RatesBoardCard />

      <div className="section">
        <div className="section-head">
          <h2 className="accent">Что меняем</h2>
          <span className="muted small">расчёт за 1 тап</span>
        </div>
        <div className="tiles stagger">
          {TILES.map((x) => (
            <button key={x.t} className={`tile ${x.primary ? 'primary' : ''}`} onClick={() => push(x.go)}>
              <span className="tile-ico">
                <Icon name={x.ico} size={20} />
              </span>
              <span>
                <b>{x.t}</b>
                <small>{x.sub}</small>
              </span>
            </button>
          ))}
        </div>
      </div>

      <CryptoCard />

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
        <h3 className="accent" style={{ marginBottom: 16 }}>Как проходит обмен</h3>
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
          <h3 className="accent">Касса у м. Вавиловская</h3>
          <span className="chev">
            <Icon name="chev" />
          </span>
        </div>
        <ul className="icon-list mt12">
          <li>
            <span className="tile-ico sm">
              <Icon name="clock" size={16} />
            </span>
            Ежедневно 9:00–23:00
          </li>
          <li>
            <span className="tile-ico sm">
              <Icon name="pin" size={16} />
            </span>
            Вход с вывеской «Дополнительный офис», бесплатная парковка
          </li>
          <li>
            <span className="tile-ico sm">
              <Icon name="route" size={16} />
            </span>
            Маршрут пришлёт менеджер после заявки
          </li>
        </ul>
      </button>
      <Disclaimer />
    </>
  );
}
