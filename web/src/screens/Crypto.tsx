import { useState } from 'react';
import { Icon, Sk, useNow } from '../components/ui';
import { useNav } from '../lib/store';
import { isStale, useMarket, useRates } from '../lib/hooks';
import { ago, rate } from '../lib/format';
import { haptic } from '../lib/tg';
import type { MarketItem } from '../lib/api';

const GLYPH: Record<MarketItem['symbol'], string> = { BTC: '₿', ETH: 'Ξ', TON: '◆' };

/** Мини-график за 24 часа: линия + мягкая заливка, цвет по направлению. */
function Spark({ points, up }: { points: number[]; up: boolean }) {
  if (points.length < 2) return <span className="spark empty" aria-hidden="true" />;
  const W = 64;
  const H = 26;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const k = max - min || 1;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, H - 2 - ((p - min) / k) * (H - 4)]);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${line} L${W} ${H} L0 ${H} Z`;
  const id = `sg-${up ? 'u' : 'd'}`;
  return (
    <svg className={`spark ${up ? 'up' : 'down'}`} viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

const fmtPrice = (v: number | null, cur: 'usd' | 'rub') => {
  if (v === null) return '—';
  const d = v >= 1000 ? 0 : v >= 10 ? 2 : 3;
  const s = v.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
  return cur === 'usd' ? `${s} $` : `${s} ₽`;
};

export function CryptoCard() {
  const { data, isLoading, isError, refetch } = useMarket();
  const { data: rates } = useRates();
  const push = useNav((s) => s.push);
  const [cur, setCur] = useState<'rub' | 'usd'>('rub');
  useNow(30_000);

  const usdtRub = rates?.usdt?.USDT_RUB;
  const usdtOk = !isStale(rates) && usdtRub && usdtRub.buy !== null;
  const all = data?.items ?? [];
  const anyFresh = all.some((x) => !x.stale);

  return (
    <section className="section crypto card" aria-label="Курс криптовалют">
      <div className="crypto-head">
        <h2 className="accent">Крипта</h2>
        <div className="seg mini" role="tablist" aria-label="Валюта цены">
          {(
            [
              ['rub', '₽'],
              ['usd', '$'],
            ] as const
          ).map(([k, t]) => (
            <button
              key={k}
              role="tab"
              aria-selected={cur === k}
              className={cur === k ? 'on' : ''}
              onClick={() => {
                haptic.select();
                setCur(k);
              }}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* USDT — единственное направление обмена в этом блоке, курс из табло */}
      <button className="crypto-row usdt" onClick={() => push({ name: 'usdt', cashCur: 'RUB' })} aria-label="USDT в рубли — посчитать обмен">
        <span className="coin usdt">₮</span>
        <span className="coin-name">
          <b>USDT ⇄ ₽</b>
          <small>обмен в кассе · TRC-20, ERC-20</small>
        </span>
        <span className="coin-val">
          {usdtOk ? (
            <>
              <b className="num">{rate(usdtRub!.buy)}</b>
              <small>сдаёте, ₽</small>
            </>
          ) : (
            <small>курс обновляется</small>
          )}
        </span>
        <span className="chev">
          <Icon name="chev" size={18} />
        </span>
      </button>

      <div className="crypto-sub">
        <span>Справочно</span>
        <span className="muted">не направления обмена</span>
      </div>

      {isLoading ? (
        [0, 1, 2].map((i) => (
          <div className="crypto-row" key={i}>
            <Sk h={34} w={34} r={12} />
            <Sk h={14} w={90} />
            <Sk h={22} w={64} style={{ marginLeft: 'auto' }} />
          </div>
        ))
      ) : isError && !data ? (
        <div className="crypto-empty">
          Справочные курсы не загрузились.{' '}
          <button className="link" onClick={() => refetch()}>
            Повторить
          </button>
        </div>
      ) : !anyFresh ? (
        <div className="crypto-empty">
          <Icon name="clock" size={16} /> Справочные курсы обновляются. Старые значения не показываем.
        </div>
      ) : (
        all.map((x) => {
          const up = (x.change24h ?? 0) >= 0;
          const v = cur === 'rub' ? x.rub : x.usd;
          return (
            <div className="crypto-row" key={x.symbol}>
              <span className={`coin ${x.symbol.toLowerCase()}`} aria-hidden="true">
                {GLYPH[x.symbol]}
              </span>
              <span className="coin-name">
                <b>{x.symbol}</b>
                <small>{x.name}</small>
              </span>
              {!x.stale && <Spark points={x.spark} up={up} />}
              <span className="coin-val">
                <b className="num">{x.stale ? '—' : fmtPrice(v, cur)}</b>
                {x.change24h !== null && !x.stale ? (
                  <small className={`chg ${up ? 'up' : 'down'}`}>
                    {up ? '▲' : '▼'} {Math.abs(x.change24h).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %
                  </small>
                ) : (
                  <small>за 24 ч</small>
                )}
              </span>
            </div>
          );
        })
      )}

      <div className="crypto-foot">
        <span>
          {data?.demo ? 'Демо-данные' : 'Индикатив CoinGecko'}
          {data?.updatedAt ? ` · ${ago(data.updatedAt)}` : ''}
        </span>
        <span>Курсы не являются публичной офертой</span>
      </div>
    </section>
  );
}
