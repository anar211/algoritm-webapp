import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Confetti, Disclaimer, Icon, LockTimer, MainCta, NavHeader, Sk, Steps, useToast, useTween } from '../components/ui';
import { api, ApiError, newIdempotencyKey, type Deal, type LockRes, type QuoteRes } from '../lib/api';
import { SIGN, groupDigits, money, rate as fmtRate, sanitizeAmount } from '../lib/format';
import { haptic, canMutate, setVerticalSwipes, storage } from '../lib/tg';
import { useNav } from '../lib/store';
import { isStale, useRates } from '../lib/hooks';

type Kind = 'cash' | 'usdt';
type Side = 'buy' | 'sell';
type Field = 'give' | 'get';
type CashCur = 'RUB' | 'USD' | 'EUR';
type Network = 'TRC20' | 'ERC20';

const CASH_TYPES = [
  { code: 'USD_NEW', t: '$ новые', short: 'новые', unit: 'USD' },
  { code: 'USD_OLD', t: '$ старые', short: 'старые', unit: 'USD' },
  { code: 'EUR', t: '€', short: 'евро', unit: 'EUR' },
  { code: 'EUR_500', t: '€ 500', short: 'по 500', unit: 'EUR' },
];

const TRC_RE = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const ERC_RE = /^0x[0-9a-fA-F]{40}$/;
function addrState(net: Network, a: string): { ok: boolean; msg: string | null; suggest?: Network } {
  const s = a.trim();
  if (!s) return { ok: false, msg: null };
  if (net === 'TRC20' && ERC_RE.test(s)) return { ok: false, msg: 'Это адрес сети ERC-20. Переключить сеть?', suggest: 'ERC20' };
  if (net === 'ERC20' && TRC_RE.test(s)) return { ok: false, msg: 'Это адрес сети TRC-20. Переключить сеть?', suggest: 'TRC20' };
  if (net === 'TRC20' && !TRC_RE.test(s)) return { ok: false, msg: 'TRC-20 адрес начинается с T и содержит 34 символа' };
  if (net === 'ERC20' && !ERC_RE.test(s)) return { ok: false, msg: 'ERC-20 адрес начинается с 0x и содержит 42 символа' };
  return { ok: true, msg: 'Адрес подходит для сети ' + (net === 'TRC20' ? 'TRC-20' : 'ERC-20') };
}

export function Exchange({ kind, initialCode, initialCashCur }: { kind: Kind; initialCode?: string; initialCashCur?: CashCur }) {
  const nav = useNav();
  const qc = useQueryClient();
  const toast = useToast((s) => s.show);
  const { data: board } = useRates();

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [code, setCode] = useState(initialCode ?? 'USD_NEW');
  const [cashCur, setCashCur] = useState<CashCur>(initialCashCur ?? 'RUB');
  const [side, setSide] = useState<Side>('buy');
  const [field, setField] = useState<Field>('give');
  const [amount, setAmount] = useState(kind === 'usdt' ? '3000' : '1000');
  const [network, setNetwork] = useState<Network>('TRC20');
  const [address, setAddress] = useState('');
  const [quote, setQuote] = useState<QuoteRes | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [lock, setLock] = useState<LockRes | null>(null);
  const [busy, setBusy] = useState(false);
  const [deal, setDeal] = useState<Deal | null>(null);
  const idemRef = useRef<string>(newIdempotencyKey());
  const storeKey = kind === 'cash' ? 'last_cash' : 'last_usdt';

  // Восстановить последнюю пару/сумму (CloudStorage → localStorage)
  useEffect(() => {
    storage.get(storeKey).then((v) => {
      if (!v) return;
      try {
        const s = JSON.parse(v);
        if (!initialCode && s.code) setCode(s.code);
        if (!initialCashCur && s.cashCur) setCashCur(s.cashCur);
        if (s.side) setSide(s.side);
        if (s.field) setField(s.field);
        if (s.amount) setAmount(String(s.amount));
        if (s.network) setNetwork(s.network);
      } catch {
        /* noop */
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void storage.set(storeKey, JSON.stringify({ code, cashCur, side, field, amount, network })), 600);
    return () => clearTimeout(t);
  }, [storeKey, code, cashCur, side, field, amount, network]);

  const unit = kind === 'cash' ? (CASH_TYPES.find((c) => c.code === code)?.unit ?? 'USD') : 'USDT';
  const quoteCur = kind === 'cash' ? 'RUB' : cashCur;
  const giveCur = side === 'buy' ? unit : quoteCur;
  const getCur = side === 'buy' ? quoteCur : unit;
  const minUnit = kind === 'cash' ? 100 : 3000;
  const rateDecimals = kind === 'usdt' && cashCur !== 'RUB' ? 4 : kind === 'usdt' ? 2 : 2;
  const stale = isStale(board);

  // Серверный расчёт (debounce). Цена всегда считается на сервере.
  useEffect(() => {
    if (step !== 0) return;
    if (!amount || Number(amount) <= 0) {
      setQuote(null);
      return;
    }
    setQuoting(true);
    const ctrl = { cancelled: false };
    const t = setTimeout(async () => {
      try {
        const body =
          kind === 'cash'
            ? { product: 'cash', code, side, amount, amountField: field }
            : { product: 'usdt', cashCur, side, amount, amountField: field };
        const q = await api<QuoteRes>('/api/quote', { body });
        if (!q || !q.give || !q.get) throw new ApiError(500, 'BAD_QUOTE', 'Не удалось посчитать');
        if (!ctrl.cancelled) {
          setQuote(q);
          setQuoteErr(null);
        }
      } catch (e) {
        if (!ctrl.cancelled) {
          setQuote(null);
          setQuoteErr(e instanceof ApiError ? e.message : 'Не удалось посчитать');
        }
      } finally {
        if (!ctrl.cancelled) setQuoting(false);
      }
    }, 280);
    return () => {
      ctrl.cancelled = true;
      clearTimeout(t);
    };
  }, [kind, code, cashCur, side, amount, field, step, board?.updatedAt]);

  const baseNum = quote ? Number(quote.base) : 0;
  const belowMin = quote ? baseNum < minUnit : false;
  const needAddress = kind === 'usdt' && side === 'sell';
  const addr = addrState(network, address);
  const canLock = Boolean(quote) && !belowMin && !quoting && !stale && (!needAddress || addr.ok);

  // Рассчитанная сторона «докручивается» до нового значения — видно, что сервер пересчитал
  const otherTarget = Number((field === 'give' ? quote?.get?.amount : quote?.give?.amount) ?? 0);
  const tweened = useTween(otherTarget);
  const shown = (f: Field) => {
    if (f === field) return groupDigits(amount);
    if (!quote) return '';
    const v = Math.abs(tweened - otherTarget) < 0.005 ? otherTarget : tweened;
    const str = Number.isInteger(Math.round(v * 100) / 100) ? String(Math.round(v)) : v.toFixed(2).replace(/0$/, '');
    return groupDigits(str);
  };

  const onInput = (f: Field, raw: string) => {
    setField(f);
    setAmount(sanitizeAmount(raw));
  };

  const swap = () => {
    haptic.impact('soft');
    const v = field === 'give' ? quote?.give.amount : quote?.get.amount;
    setSide((s) => (s === 'buy' ? 'sell' : 'buy'));
    // сумма остаётся в той же валюте, которую ввёл клиент
    setField((f) => (f === 'give' ? 'get' : 'give'));
    if (v === undefined) return;
  };

  const chips = kind === 'cash' ? [500, 1000, 5000, 10000] : [3000, 5000, 10000, 25000];
  const chipField: Field = side === 'buy' ? 'give' : 'get'; // чипы всегда в у.е./USDT

  async function doLock() {
    if (!canMutate()) {
      toast('Чтобы зафиксировать курс, откройте приложение в Telegram', 'error');
      return;
    }
    setBusy(true);
    try {
      const body =
        kind === 'cash' ? { product: 'cash', code, side, amount, amountField: field } : { product: 'usdt', cashCur, side, amount, amountField: field };
      const l = await api<LockRes>('/api/rate-locks', { body });
      setLock(l);
      idemRef.current = newIdempotencyKey(); // новый ключ на каждую фиксацию
      haptic.notify('success');
      setStep(1);
    } catch (e) {
      haptic.notify('error');
      toast(e instanceof ApiError ? e.message : 'Не удалось зафиксировать курс', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function doCreate() {
    if (!lock) return;
    if (new Date(lock.expiresAt).getTime() <= Date.now()) {
      setStep(0);
      setLock(null);
      return;
    }
    setBusy(true);
    try {
      const body =
        kind === 'cash'
          ? { product: 'cash', code, side, amount, amountField: field, rateLockId: lock.id }
          : { product: 'usdt', cashCur, side, amount, amountField: field, network, address: needAddress ? address.trim() : undefined, rateLockId: lock.id };
      // Idempotency-Key: двойной тап или ретрай после обрыва сети не создадут дубль
      const d = await api<Deal>('/api/deals', { body, idem: idemRef.current });
      setDeal(d);
      haptic.notify('success');
      setStep(2);
      void qc.invalidateQueries({ queryKey: ['deals'] });
    } catch (e) {
      haptic.notify('error');
      toast(e instanceof ApiError ? e.message : 'Не удалось создать заявку', 'error');
      if (e instanceof ApiError && ['LOCK_EXPIRED', 'LOCK_MISMATCH', 'LOCK_USED'].includes(e.code)) {
        setLock(null);
        setStep(0);
      }
    } finally {
      setBusy(false);
    }
  }

  // Отключаем вертикальный свайп Telegram, пока пользователь вводит суммы
  useEffect(() => {
    setVerticalSwipes(step !== 0);
    return () => setVerticalSwipes(true);
  }, [step]);

  const title = kind === 'cash' ? 'Наличные $ / €' : cashCur === 'RUB' ? 'USDT ⇄ Наличные ₽' : `USDT ⇄ Наличные ${SIGN[cashCur]}`;

  const tierInfo = useMemo(() => {
    if (!quote) return null;
    const wholesale = quote.stepIndex > 0;
    const progress = Math.min(100, (baseNum / 10000) * 100);
    return { wholesale, progress };
  }, [quote, baseNum]);

  if (step === 2 && deal) return <Success deal={deal} />;

  if (step === 1 && lock) {
    const lockedGive = lock.give.amount;
    const lockedGet = lock.get.amount;
    return (
      <div className="screen has-cta">
        <NavHeader title="Проверьте заявку" />
        <Steps active={1} items={[{ t: 'Сумма' }, { t: 'Фиксация' }, { t: 'Заявка' }]} />
        <div className="mt16">
          <LockTimer expiresAt={lock.expiresAt} totalMin={lock.lockMinutes} caption="Курс закреплён — создайте заявку до конца таймера" />
        </div>
        <div className="card mt12">
          <div className="row between">
            <h3>{lock.title}</h3>
            <span className="badge violet">{lock.stepIndex > 0 ? 'Курс от 10 000' : 'Базовый курс'}</span>
          </div>
          <div className="kv mt8">
            <span>Отдаёте</span>
            <b className="num">{money(lockedGive, lock.give.cur, { decimals: 2 })}</b>
          </div>
          <div className="kv">
            <span>Курс</span>
            <b className="num">
              {kind === 'usdt' && cashCur !== 'RUB'
                ? `1 ₮ = ${fmtRate(lock.rate, 4)} ${SIGN[cashCur]}`
                : `1 ${SIGN[unit] ?? unit} = ${fmtRate(lock.rate, rateDecimals)} ₽`}
            </b>
          </div>
          {kind === 'usdt' && (
            <div className="kv">
              <span>Сеть</span>
              <b>{network === 'TRC20' ? 'TRC-20 (Tron)' : 'ERC-20 (Ethereum)'}</b>
            </div>
          )}
          {needAddress && (
            <div className="kv">
              <span>Кошелёк</span>
              <b className="mono small" style={{ wordBreak: 'break-all', maxWidth: '62%' }}>
                {address.trim()}
              </b>
            </div>
          )}
          <div className="total">
            <div>
              <div className="muted small">Получаете</div>
              <div className="num">{money(lockedGet, lock.get.cur, { decimals: 2 })}</div>
            </div>
            <Icon name="lock" />
          </div>
        </div>
        <div className="card flat mt12">
          <h3>Что дальше</h3>
          <ul className="bullets mt8">
            <li>Менеджер подтвердит заявку в чате и подскажет время визита</li>
            <li>После подтверждения курс держится 60 минут</li>
            <li>Касса у м. Вавиловская, вход с вывеской «Дополнительный офис»</li>
            {kind === 'usdt' && side === 'buy' && <li>Адрес для перевода USDT пришлёт менеджер в чате</li>}
          </ul>
        </div>
        <Disclaimer />
        <MainCta text="Создать заявку" onClick={doCreate} loading={busy} />
      </div>
    );
  }

  return (
    <div className="screen has-cta">
      <NavHeader title={title} />

      {kind === 'usdt' && (
        <div className="seg" role="tablist" aria-label="Наличная валюта">
          {(['RUB', 'USD', 'EUR'] as CashCur[]).map((c) => (
            <button key={c} className={cashCur === c ? 'on' : ''} onClick={() => (haptic.select(), setCashCur(c))}>
              Наличные {SIGN[c]}
            </button>
          ))}
        </div>
      )}

      <div className="seg mt12" role="tablist" aria-label="Направление">
        <button className={side === 'buy' ? 'on' : ''} onClick={() => side !== 'buy' && swap()}>
          {kind === 'cash' ? 'Сдаю валюту' : 'Продаю USDT'}
        </button>
        <button className={side === 'sell' ? 'on' : ''} onClick={() => side !== 'sell' && swap()}>
          {kind === 'cash' ? 'Покупаю валюту' : 'Покупаю USDT'}
        </button>
      </div>

      {kind === 'cash' && (
        <div className="chips bills mt12" role="radiogroup" aria-label="Тип купюр">
          {CASH_TYPES.map((c) => (
            <button key={c.code} role="radio" aria-checked={code === c.code} className={`chip bill ${code === c.code ? 'on' : ''}`} onClick={() => (haptic.select(), setCode(c.code))}>
              {c.t}
            </button>
          ))}
        </div>
      )}

      <div className="calc mt12">
        <div className="chips quick" style={{ marginBottom: 12 }}>
          {chips.map((v) => (
            <button
              key={v}
              className={`chip mono quick ${field === chipField && Number(amount) === v ? 'on' : ''}`}
              onClick={() => {
                haptic.select();
                setField(chipField);
                setAmount(String(v));
              }}
            >
              {groupDigits(String(v))} {SIGN[unit] ?? unit}
            </button>
          ))}
        </div>

        <label className="field">
          <div className="field-label">
            <span>Отдаю</span>
            {side === 'buy' && <span>от {groupDigits(String(minUnit))} {SIGN[unit]}</span>}
          </div>
          <div className="field-row">
            <input
              className="amount-input"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={shown('give')}
              onChange={(e) => onInput('give', e.target.value)}
              aria-label={`Отдаю, ${giveCur}`}
            />
            <span className="cur-pill">
              <span className="mono">{SIGN[giveCur] ?? giveCur}</span> {giveCur === 'USDT' ? 'USDT' : giveCur === 'RUB' ? 'Рубли' : unit === giveCur && kind === 'cash' ? CASH_TYPES.find((c) => c.code === code)?.short : giveCur}
            </span>
          </div>
        </label>
        <button className="swap" onClick={swap} aria-label="Поменять направление">
          <Icon name="swap" />
        </button>
        <label className="field out">
          <div className="field-label">
            <span>Получаю</span>
            {side === 'sell' && <span>от {groupDigits(String(minUnit))} {SIGN[unit]}</span>}
          </div>
          <div className="field-row">
            {quoting && field === 'give' && !quote ? (
              <Sk h={36} w="60%" />
            ) : (
              <input
                className="amount-input"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={shown('get')}
                onChange={(e) => onInput('get', e.target.value)}
                aria-label={`Получаю, ${getCur}`}
                style={{ opacity: quoting && field === 'give' ? 0.55 : 1, transition: 'opacity .2s' }}
              />
            )}
            <span className="cur-pill">
              <span className="mono">{SIGN[getCur] ?? getCur}</span> {getCur === 'USDT' ? 'USDT' : getCur === 'RUB' ? 'Рубли' : kind === 'cash' ? CASH_TYPES.find((c) => c.code === code)?.short : getCur}
            </span>
          </div>
        </label>

        <div className="rate-line">
          {stale ? (
            <span>Курс обновляется…</span>
          ) : quote ? (
            <>
              <span>
                {kind === 'usdt' && cashCur !== 'RUB' ? (
                  <>
                    1 ₮ = <span className="num">{fmtRate(quote.rate, 4)}</span> {SIGN[cashCur]}{' '}
                    <span className="badge violet">{pct(quote.rate)}</span>
                  </>
                ) : (
                  <>
                    1 {SIGN[unit]} = <span className="num">{fmtRate(quote.rate, 2)}</span> ₽
                  </>
                )}
              </span>
              <span className="badge violet">{side === 'buy' ? 'Сдаёте' : 'Покупаете'}</span>
            </>
          ) : (
            <span>{quoteErr ?? 'Введите сумму'}</span>
          )}
        </div>

        {quote && tierInfo && (
          <div className={`tier ${tierInfo.wholesale ? 'done' : ''}`}>
            <div className="tier-top">
              {tierInfo.wholesale ? (
                <span>Применён курс от 10 000 {SIGN[unit]}</span>
              ) : quote.nextStep ? (
                <span>
                  Ещё <span className="num">{money(quote.nextStep.missing, unit)}</span> до курса от 10 000
                </span>
              ) : (
                <span>Базовый курс</span>
              )}
              {quote.nextStep && !tierInfo.wholesale && (
                <span className="num small" style={{ color: 'var(--violet-text)' }}>
                  {fmtRate(quote.nextStep.rate, kind === 'usdt' && cashCur !== 'RUB' ? 4 : 2)}
                </span>
              )}
            </div>
            <div className="tier-bar">
              <i style={{ width: `${tierInfo.progress}%` }} />
            </div>
          </div>
        )}
        {belowMin && <div className="hint bad mt8">Минимальная сумма — {groupDigits(String(minUnit))} {SIGN[unit] ?? unit}</div>}
      </div>

      {kind === 'usdt' && (
        <div className="card mt12">
          <h3>Сеть USDT</h3>
          <div className="seg mt8">
            {(['TRC20', 'ERC20'] as Network[]).map((n) => (
              <button key={n} className={network === n ? 'on' : ''} onClick={() => (haptic.select(), setNetwork(n))}>
                {n === 'TRC20' ? 'TRC-20' : 'ERC-20'}
              </button>
            ))}
          </div>
          {needAddress ? (
            <>
              <label className="label" htmlFor="addr">
                Ваш кошелёк для получения USDT
              </label>
              <div className="row">
                <input
                  id="addr"
                  className={`input mono ${address ? (addr.ok ? 'good' : 'bad') : ''}`}
                  placeholder={network === 'TRC20' ? 'T…' : '0x…'}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={address}
                  onChange={(e) => setAddress(e.target.value.trim().slice(0, 64))}
                />
                {'clipboard' in navigator && (
                  <button
                    className="btn btn-ghost btn-sm"
                    aria-label="Вставить"
                    onClick={async () => {
                      try {
                        setAddress((await navigator.clipboard.readText()).trim().slice(0, 64));
                      } catch {
                        toast('Не удалось вставить — вставьте вручную', 'error');
                      }
                    }}
                  >
                    <Icon name="paste" size={18} />
                  </button>
                )}
              </div>
              {addr.msg && (
                <div className={`hint ${addr.ok ? 'good' : 'bad'}`}>
                  <span>{addr.msg}</span>
                  {addr.suggest && (
                    <button className="link" style={{ minHeight: 0 }} onClick={() => setNetwork(addr.suggest!)}>
                      Переключить
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <p className="muted small mt8" style={{ marginBottom: 0 }}>
              Адрес для перевода USDT пришлёт менеджер после подтверждения заявки. Отправляйте только в выбранной сети.
            </p>
          )}
        </div>
      )}

      <Disclaimer />
      <MainCta
        text={stale ? 'Курс обновляется…' : belowMin ? `Минимум ${groupDigits(String(minUnit))} ${SIGN[unit] ?? unit}` : 'Зафиксировать курс на 60:00'}
        onClick={doLock}
        disabled={!canLock}
        loading={busy}
      />
    </div>
  );
}

function pct(rate: string) {
  const p = (Number(rate) - 1) * 100;
  return `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(2).replace('.', ',')}%`;
}

export function Success({ deal }: { deal: Deal }) {
  const nav = useNav();
  return (
    <div className="screen has-cta">
      <Confetti />
      <div className="center success-hero" style={{ paddingTop: 24 }}>
        <div className="state-ico success-badge" style={{ background: 'var(--lime)', color: 'var(--ink)', width: 76, height: 76, borderRadius: 26 }}>
          <Icon name="check" size={36} />
        </div>
        <h1>Заявка №{deal.id} принята</h1>
        <p className="lead">{deal.title}</p>
      </div>
      <div className="card mt16">
        <div className="kv">
          <span>Отдаёте</span>
          <b className="num">{money(deal.give.amount, deal.give.cur, { decimals: 2 })}</b>
        </div>
        <div className="kv">
          <span>Получаете</span>
          <b className="num">{deal.get.amount ? money(deal.get.amount, deal.get.cur, { decimals: 2 }) : 'подтвердит менеджер'}</b>
        </div>
      </div>
      {deal.lockExpiresAt && (
        <div className="mt12">
          <LockTimer expiresAt={deal.lockExpiresAt} />
        </div>
      )}
      <div className="card mt12">
        <Steps active={1} items={[{ t: 'Заявка', s: 'готово' }, { t: 'Подтверждение', s: 'в чате' }, { t: 'Касса', s: 'м. Вавиловская' }]} />
      </div>
      <button className="btn btn-ghost btn-block mt12" onClick={() => nav.reset([{ name: 'tab', tab: 'chat' }, { name: 'chat', dealId: deal.id }])}>
        <Icon name="chat" size={20} /> Написать менеджеру
      </button>
      <MainCta text="Открыть заявку" onClick={() => nav.reset([{ name: 'tab', tab: 'deals' }, { name: 'deal', id: deal.id }])} />
    </div>
  );
}
