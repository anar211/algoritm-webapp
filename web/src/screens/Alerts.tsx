import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, MainCta, NavHeader, Sk, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { rate, sanitizeAmount } from '../lib/format';
import { useAlerts, useRates } from '../lib/hooks';
import { haptic, canMutate } from '../lib/tg';
import { NeedTelegram } from './Deals';

const CODES: [string, string][] = [
  ['USD_NEW', '$ новые'],
  ['USD_OLD', '$ старые'],
  ['EUR', '€'],
  ['EUR_500', '€ 500'],
  ['USDT_RUB', 'USDT'],
];

export function Alerts() {
  const { data, isLoading, isError, error, refetch } = useAlerts();
  const { data: board } = useRates();
  const qc = useQueryClient();
  const toast = useToast((s) => s.show);
  const [code, setCode] = useState('USD_NEW');
  const [side, setSide] = useState<'buy' | 'sell'>('sell');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);

  const cur = code === 'USDT_RUB' ? board?.usdt.USDT_RUB : board?.rates[code];
  const current = cur ? (side === 'buy' ? cur.buy : cur.sell) : null;
  useEffect(() => {
    if (current) setTarget(String(current));
  }, [code, side, current === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    setBusy(true);
    try {
      await api('/api/alerts', { body: { code, side, target } });
      haptic.notify('success');
      toast('Уведомление включено — напишем в Telegram');
      await qc.invalidateQueries({ queryKey: ['alerts'] });
    } catch (e) {
      haptic.notify('error');
      toast(e instanceof ApiError ? e.message : 'Не получилось', 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: number) => {
    try {
      await api(`/api/alerts/${id}`, { method: 'DELETE' });
      haptic.impact('light');
      await qc.invalidateQueries({ queryKey: ['alerts'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Не получилось', 'error');
    }
  };

  const unauth = (error instanceof ApiError && (error.status === 401 || error.status === 503)) || !canMutate();
  const active = (data?.items ?? []).filter((a) => a.active).length;
  const tnum = Number(target);
  const dirText = current && tnum ? (tnum > current ? 'вырастет до' : tnum < current ? 'опустится до' : 'на уровне') : 'достигнет';

  return (
    <div className="screen has-cta">
      <NavHeader title="Уведомления о курсе" />
      {unauth ? (
        <NeedTelegram />
      ) : (
        <>
          <div className="calc">
            <div className="chips">
              {CODES.map(([c, t]) => (
                <button key={c} className={`chip ${code === c ? 'on' : ''}`} onClick={() => (haptic.select(), setCode(c))}>
                  {t}
                </button>
              ))}
            </div>
            <div className="seg mt12">
              <button className={side === 'buy' ? 'on' : ''} onClick={() => setSide('buy')}>
                Сдаёте
              </button>
              <button className={side === 'sell' ? 'on' : ''} onClick={() => setSide('sell')}>
                Покупаете
              </button>
            </div>
            <label className="field mt12">
              <div className="field-label">
                <span>Напишем, когда курс {dirText}</span>
                <span>сейчас {rate(current)}</span>
              </div>
              <div className="field-row">
                <input className="amount-input" inputMode="decimal" value={target.replace('.', ',')} onChange={(e) => setTarget(sanitizeAmount(e.target.value))} />
                <span className="cur-pill">
                  <span className="mono">₽</span>
                </span>
              </div>
            </label>
            <div className="chips mt12">
              {[-1, -0.5, 0.5, 1].map((d) => (
                <button key={d} className="chip mono" onClick={() => current && setTarget((current + d).toFixed(2))}>
                  {d > 0 ? '+' : '−'}
                  {Math.abs(d).toString().replace('.', ',')} ₽
                </button>
              ))}
            </div>
          </div>

          <div className="section-head section">
            <h3>Мои уведомления</h3>
            {data && (
              <span className="muted small num">
                {active}/{data.limit}
              </span>
            )}
          </div>
          {isLoading ? (
            <Sk h={64} r={20} />
          ) : isError ? (
            <ErrorState onRetry={() => refetch()} />
          ) : !data?.items.length ? (
            <EmptyState icon="bell" title="Пока нет уведомлений" text="Выберите курс и цель — сообщение придёт в чат с ботом." />
          ) : (
            <div className="card">
              {data.items.map((a) => (
                <div className="list-btn" key={a.id}>
                  <span className="tile-ico" style={{ opacity: a.active ? 1 : 0.5 }}>
                    <Icon name="bell" size={18} />
                  </span>
                  <span className="grow">
                    <b style={{ color: 'var(--heading)' }}>
                      {a.label} · {a.side === 'buy' ? 'Сдаёте' : 'Покупаете'}
                    </b>
                    <div className="small muted">
                      {a.active ? (a.direction === 'above' ? 'выше или равно ' : 'ниже или равно ') : 'сработало на '}
                      <span className="num">{rate(a.active ? a.target : a.triggeredRate)}</span> ₽
                    </div>
                  </span>
                  <button className="nav-back" aria-label="Удалить" onClick={() => remove(a.id)}>
                    <Icon name="x" size={18} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <MainCta text="Уведомить меня" onClick={create} loading={busy} disabled={!tnum || tnum <= 0} />
        </>
      )}
    </div>
  );
}
