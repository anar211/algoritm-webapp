import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, LockTimer, NavHeader, Sk, StatusBadge, useToast } from '../components/ui';
import { api, ApiError, type Deal } from '../lib/api';
import { STATUS_LABEL, money, rate, timeMsk } from '../lib/format';
import { useConfig, useDeal, useDeals } from '../lib/hooks';
import { useNav } from '../lib/store';
import { confirmDialog, haptic, canMutate } from '../lib/tg';

const ACTIVE = ['pending', 'confirmed', 'in_cashdesk'];

export function NeedTelegram() {
  return (
    <EmptyState
      icon="shield"
      title="Откройте в Telegram"
      text="Заявки, чат и уведомления привязаны к вашему Telegram-аккаунту. В браузере доступны курсы и калькулятор."
    />
  );
}

function DealCard({ d }: { d: Deal }) {
  const push = useNav((s) => s.push);
  return (
    <button className="card card-press deal-card" onClick={() => push({ name: 'deal', id: d.id })}>
      <div className="deal-top">
        <b style={{ color: 'var(--heading)' }}>{d.title}</b>
        <StatusBadge status={d.status} />
      </div>
      <div className="deal-amt num">
        <span>{money(d.give.amount, d.give.cur)}</span>
        <span className="arrow">→</span>
        <span>{d.get.amount ? money(d.get.amount, d.get.cur) : `? ${d.get.cur === 'RUB' ? '₽' : d.get.cur}`}</span>
      </div>
      <div className="deal-meta">
        <span>№{d.id}</span>
        <span>{timeMsk(d.createdAt)}</span>
      </div>
    </button>
  );
}

export function Deals() {
  const { data, isLoading, isError, error, refetch } = useDeals();
  const [seg, setSeg] = useState<'active' | 'done'>('active');
  const tab = useNav((s) => s.tab);
  const push = useNav((s) => s.push);
  const list = (data ?? []).filter((d) => (seg === 'active' ? ACTIVE.includes(d.status) : !ACTIVE.includes(d.status)));
  const unauth = error instanceof ApiError && (error.status === 401 || error.status === 503) && !canMutate();
  return (
    <>
      <div className="topbar">
        <h1>Мои заявки</h1>
      </div>
      <div className="seg">
        <button className={seg === 'active' ? 'on' : ''} onClick={() => (haptic.select(), setSeg('active'))}>
          Активные
        </button>
        <button className={seg === 'done' ? 'on' : ''} onClick={() => (haptic.select(), setSeg('done'))}>
          Завершённые
        </button>
      </div>
      <div className="mt12">
        {unauth ? (
          <NeedTelegram />
        ) : isLoading ? (
          [0, 1, 2].map((i) => (
            <div className="card" key={i}>
              <div className="row between">
                <Sk h={16} w="55%" />
                <Sk h={22} w={90} r={11} />
              </div>
              <Sk h={20} w="70%" style={{ marginTop: 14 }} />
              <Sk h={12} w="40%" style={{ marginTop: 12 }} />
            </div>
          ))
        ) : isError ? (
          <ErrorState text={(error as Error)?.message} onRetry={() => refetch()} />
        ) : list.length === 0 ? (
          <EmptyState
            title={seg === 'active' ? 'Активных заявок нет' : 'Пока пусто'}
            text={seg === 'active' ? 'Посчитайте обмен — курс зафиксируем на 60 минут.' : 'Здесь появятся завершённые и отменённые заявки.'}
            action={
              seg === 'active' ? (
                <button className="btn btn-primary btn-sm" onClick={() => (tab('home'), push({ name: 'cash' }))}>
                  Посчитать обмен
                </button>
              ) : undefined
            }
          />
        ) : (
          list.map((d) => <DealCard key={d.id} d={d} />)
        )}
      </div>
    </>
  );
}

const FLOW = ['pending', 'confirmed', 'in_cashdesk', 'completed'];

export function DealScreen({ id }: { id: number }) {
  const { data: d, isLoading, isError, error, refetch } = useDeal(id);
  const { data: cfg } = useConfig();
  const qc = useQueryClient();
  const nav = useNav();
  const toast = useToast((s) => s.show);
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (what: 'cancel' | 'demo') => {
    if (what === 'cancel' && !(await confirmDialog('Отменить заявку? Фиксация курса сгорит.'))) return;
    setBusy(what);
    try {
      await api(`/api/deals/${id}/${what === 'cancel' ? 'cancel' : 'demo-step'}`, { method: 'POST' });
      haptic.notify(what === 'cancel' ? 'warning' : 'success');
      toast(what === 'cancel' ? 'Заявка отменена' : 'Демо: статус обновлён, менеджер ответил в чате');
      await Promise.all([refetch(), qc.invalidateQueries({ queryKey: ['deals'] }), qc.invalidateQueries({ queryKey: ['chat'] })]);
    } catch (e) {
      haptic.notify('error');
      toast(e instanceof ApiError ? e.message : 'Не получилось', 'error');
    } finally {
      setBusy(null);
    }
  };

  if (isLoading)
    return (
      <div className="screen">
        <NavHeader title={`Заявка №${id}`} />
        <Sk h={90} r={22} />
        <Sk h={180} r={22} style={{ marginTop: 12 }} />
      </div>
    );
  if (isError || !d)
    return (
      <div className="screen">
        <NavHeader title={`Заявка №${id}`} />
        {error instanceof ApiError && error.status === 404 ? (
          <EmptyState icon="alert" title="Заявка не найдена" text="Возможно, она создана в другом аккаунте." />
        ) : (
          <ErrorState onRetry={() => refetch()} />
        )}
      </div>
    );

  const flowIdx = FLOW.indexOf(d.status);
  const cancelable = d.status === 'pending' || d.status === 'confirmed';
  const timerOn = d.lockExpiresAt && (d.status === 'pending' || d.status === 'confirmed');

  return (
    <div className="screen">
      <NavHeader title={`Заявка №${d.id}`} right={<StatusBadge status={d.status} />} />
      {timerOn && <LockTimer expiresAt={d.lockExpiresAt!} caption={d.status === 'confirmed' ? 'Курс подтверждён и закреплён' : 'Курс закреплён — ждём подтверждения менеджера'} />}
      <div className="card mt12">
        <h3>{d.title}</h3>
        <div className="kv mt8">
          <span>Отдаёте</span>
          <b className="num">{money(d.give.amount, d.give.cur, { decimals: 2 })}</b>
        </div>
        <div className="kv">
          <span>{d.product === 'worn' ? 'Ориентир' : 'Получаете'}</span>
          <b className="num">{d.get.amount ? money(d.get.amount, d.get.cur, { decimals: 2 }) : 'подтвердит менеджер'}</b>
        </div>
        {d.rate && (
          <div className="kv">
            <span>Курс</span>
            <b className="num">{rate(d.rate, d.rateCode?.startsWith('USDT_') && d.rateCode !== 'USDT_RUB' ? 4 : 2)}</b>
          </div>
        )}
        {d.network && (
          <div className="kv">
            <span>Сеть</span>
            <b>{d.network === 'TRC20' ? 'TRC-20' : 'ERC-20'}</b>
          </div>
        )}
        {d.walletAddress && (
          <div className="kv">
            <span>Кошелёк</span>
            <b className="mono small" style={{ wordBreak: 'break-all', maxWidth: '62%' }}>
              {d.walletAddress}
            </b>
          </div>
        )}
        {typeof d.details.destination === 'string' && (
          <div className="kv">
            <span>Куда</span>
            <b>{d.details.destination}</b>
          </div>
        )}
        {typeof d.details.country === 'string' && (
          <div className="kv">
            <span>Страна</span>
            <b>{d.details.country}</b>
          </div>
        )}
      </div>

      <div className="card mt12">
        <h3>Статус</h3>
        <ul className="timeline mt8">
          {(d.status === 'canceled' || d.status === 'expired' ? (d.history ?? []).map((h) => h.status) : FLOW).map((s, i) => {
            const at = d.history?.find((h) => h.status === s)?.at;
            const state = s === d.status ? 'on' : flowIdx > i || (flowIdx === -1 && at) ? 'done' : '';
            return (
              <li key={s} className={state}>
                <i />
                <div>
                  <b style={{ color: state ? 'var(--heading)' : 'var(--muted)' }}>{STATUS_LABEL[s]}</b>
                  {at && <div className="muted tiny">{timeMsk(at)}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="row mt12">
        <button className="btn btn-ghost grow" onClick={() => nav.push({ name: 'chat', dealId: d.id })}>
          <Icon name="chat" size={20} /> Чат по заявке
        </button>
        {cancelable && (
          <button className="btn btn-danger" disabled={busy !== null} onClick={() => act('cancel')}>
            {busy === 'cancel' ? <span className="spinner" /> : 'Отменить'}
          </button>
        )}
      </div>

      {cfg?.demoMode && ACTIVE.includes(d.status) && canMutate() && (
        <div className="card flat mt16">
          <div className="row between">
            <b style={{ color: 'var(--heading)' }}>Песочница CRM</b>
            <span className="badge warn">демо</span>
          </div>
          <p className="muted small" style={{ margin: '6px 0 10px' }}>
            Для приёмки: двигает статус только вашей заявки и присылает тестовый ответ менеджера в чат и в Telegram. То же делает команда /demo_step в боте.
          </p>
          <button className="btn btn-ghost btn-sm btn-block" disabled={busy !== null} onClick={() => act('demo')}>
            {busy === 'demo' ? <span className="spinner" /> : 'Следующий статус'}
          </button>
        </div>
      )}
    </div>
  );
}
