import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ErrorState, Icon, NavHeader, Sk, useToast } from '../components/ui';
import { api, ApiError, newIdempotencyKey, type ChatMsg } from '../lib/api';
import { useChat } from '../lib/hooks';
import { useNav } from '../lib/store';
import { haptic, canMutate } from '../lib/tg';
import { NeedTelegram } from './Deals';

function ContextCard({ m }: { m: ChatMsg }) {
  const push = useNav((s) => s.push);
  let d: { dealId: number; title: string; statusLabel: string; give: string; get: string } | null = null;
  try {
    d = JSON.parse(m.body);
  } catch {
    d = null;
  }
  if (!d) return null;
  return (
    <button className="msg-ctx" onClick={() => push({ name: 'deal', id: d!.dealId })} style={{ textAlign: 'left' }}>
      <div className="row between">
        <b style={{ color: 'var(--heading)' }}>Заявка №{d.dealId}</b>
        <span className="badge violet">{d.statusLabel}</span>
      </div>
      <div className="mt8">{d.title}</div>
      <div className="num mt8" style={{ color: 'var(--heading)' }}>
        {d.give} → {d.get}
      </div>
    </button>
  );
}

export function Chat({ dealId, asTab }: { dealId?: number; asTab?: boolean }) {
  const { data, isLoading, isError, error, refetch } = useChat();
  const qc = useQueryClient();
  const toast = useToast((s) => s.show);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const keyRef = useRef(newIdempotencyKey());
  const endRef = useRef<HTMLDivElement>(null);

  // Карточка-контекст сделки вставляется на сервере идемпотентно
  useEffect(() => {
    if (!dealId || !canMutate()) return;
    api('/api/chat/context', { body: { dealId } })
      .then(() => qc.invalidateQueries({ queryKey: ['chat'] }))
      .catch(() => undefined);
  }, [dealId, qc]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [data?.length]);

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      await api('/api/chat/messages', { body: { text: t, dealId: dealId ?? null }, idem: keyRef.current });
      keyRef.current = newIdempotencyKey();
      setText('');
      haptic.impact('light');
      await refetch();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Сообщение не отправилось', 'error');
    } finally {
      setSending(false);
    }
  };

  const unauth = error instanceof ApiError && (error.status === 401 || error.status === 503) && !canMutate();

  return (
    <div className={asTab ? '' : 'screen'} style={{ paddingBottom: 96 }}>
      {asTab ? (
        <div className="topbar">
          <div>
            <h1>Менеджер</h1>
            <div className="row gap6 small muted mt8">
              <span className="dot live" /> отвечаем с 9:00 до 23:00 МСК
            </div>
          </div>
        </div>
      ) : (
        <NavHeader title={dealId ? `Чат по заявке №${dealId}` : 'Менеджер'} />
      )}
      {unauth ? (
        <NeedTelegram />
      ) : isLoading ? (
        <div className="chat">
          <Sk h={44} w="60%" r={20} />
          <Sk h={44} w="45%" r={20} style={{ alignSelf: 'flex-end' }} />
          <Sk h={64} w="70%" r={20} />
        </div>
      ) : isError ? (
        <ErrorState onRetry={() => refetch()} />
      ) : (
        <div className="chat" aria-live="polite">
          {(data ?? []).length === 0 && (
            <div className="msg manager">
              Здравствуйте! Это чат «Алгоритма». Напишите вопрос — подскажем по курсу, купюрам и визиту в кассу у м. Вавиловская.
            </div>
          )}
          {(data ?? []).map((m) =>
            m.kind === 'deal_context' ? (
              <ContextCard key={m.id} m={m} />
            ) : (
              <div key={m.id} className={`msg ${m.author === 'client' ? 'client' : 'manager'}`}>
                {m.body}
                <time>{new Date(m.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</time>
              </div>
            ),
          )}
          <div ref={endRef} />
        </div>
      )}
      {!unauth && (
        <div className="composer" style={asTab ? { bottom: 'calc(var(--tabbar-h) + 18px + var(--safe-bottom))', borderTop: 0, background: 'transparent' } : undefined}>
          <textarea
            className="input"
            rows={1}
            maxLength={2000}
            placeholder="Сообщение менеджеру"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <button className="send" onClick={send} disabled={!text.trim() || sending} aria-label="Отправить">
            {sending ? <span className="spinner" /> : <Icon name="send" size={20} />}
          </button>
        </div>
      )}
    </div>
  );
}
