import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Disclaimer, Icon, MainCta, NavHeader, Sk, useToast } from '../components/ui';
import { api, ApiError, newIdempotencyKey, type Deal } from '../lib/api';
import { SIGN, groupDigits, money, rate, sanitizeAmount } from '../lib/format';
import { haptic, canMutate } from '../lib/tg';
import { useConfig, useRates } from '../lib/hooks';
import { Success } from './Exchange';

function useSubmit() {
  const qc = useQueryClient();
  const toast = useToast((s) => s.show);
  const key = useRef(newIdempotencyKey());
  const [busy, setBusy] = useState(false);
  const [deal, setDeal] = useState<Deal | null>(null);
  const submit = async (body: unknown) => {
    if (!canMutate()) return toast('Чтобы отправить заявку, откройте приложение в Telegram', 'error');
    setBusy(true);
    try {
      const d = await api<Deal>('/api/deals', { body, idem: key.current });
      haptic.notify('success');
      setDeal(d);
      void qc.invalidateQueries({ queryKey: ['deals'] });
    } catch (e) {
      haptic.notify('error');
      toast(e instanceof ApiError ? e.message : 'Не удалось отправить заявку', 'error');
      if (e instanceof ApiError && e.status === 422) key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };
  return { busy, deal, submit };
}

function AmountField({ value, onChange, cur, label = 'Сумма' }: { value: string; onChange: (v: string) => void; cur: string; label?: string }) {
  return (
    <label className="field">
      <div className="field-label">
        <span>{label}</span>
      </div>
      <div className="field-row">
        <input className="amount-input" inputMode="decimal" placeholder="0" value={groupDigits(value)} onChange={(e) => onChange(sanitizeAmount(e.target.value))} />
        <span className="cur-pill">
          <span className="mono">{SIGN[cur] ?? cur}</span> {cur}
        </span>
      </div>
    </label>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map(([v, t]) => (
        <button key={v} className={value === v ? 'on' : ''} onClick={() => (haptic.select(), onChange(v))}>
          {t}
        </button>
      ))}
    </div>
  );
}

/* ── Ветхие купюры: лесенка курса + фото ───────────────────────────── */
export function Worn() {
  const { data: board, isLoading } = useRates();
  const toast = useToast((s) => s.show);
  const [cur, setCur] = useState<'USD' | 'EUR' | 'GBP' | 'CHF'>('USD');
  const [amount, setAmount] = useState('500');
  const [payout, setPayout] = useState<'RUB' | 'USD_NEW'>('RUB');
  const [comment, setComment] = useState('');
  const [photos, setPhotos] = useState<{ id: string; url: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const { busy, deal, submit } = useSubmit();
  if (deal) return <Success deal={deal} />;

  const ladder = board?.ladders[cur];
  const n = Number(amount) || 0;
  const idx = ladder?.steps.findIndex((s) => s.up_to === null || n <= s.up_to) ?? -1;
  const est = ladder && idx >= 0 && n > 0 ? n * ladder.steps[idx].rate : null;

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (!canMutate()) return toast('Загрузка фото доступна в Telegram', 'error');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) return toast('Нужно фото в JPEG, PNG или WebP', 'error');
    if (f.size > 10 * 1024 * 1024) return toast('Фото больше 10 МБ', 'error');
    setUploading(true);
    try {
      const r = await api<{ id: string; url: string }>('/api/uploads', { raw: f });
      setPhotos((p) => [...p, r].slice(0, 5));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Не удалось загрузить фото', 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="screen has-cta">
      <NavHeader title="Ветхие и старые купюры" />
      <p className="lead" style={{ marginTop: -6 }}>
        Доллары, евро, фунты и франки, которые не берут банки. Курс растёт с суммой.
      </p>
      <div className="mt12">
        <Seg value={cur} onChange={setCur} options={[['USD', '$'], ['EUR', '€'], ['GBP', '£'], ['CHF', '₣']]} />
      </div>
      <div className="calc mt12">
        <AmountField value={amount} onChange={setAmount} cur={cur} label="Сдаю" />
        <div className="total">
          <div>
            <div className="muted small">Ориентир к выплате</div>
            <div className="num">{payout === 'RUB' ? (est ? money(Math.floor(est), 'RUB') : '—') : 'по фото'}</div>
          </div>
          <span className="badge violet">предварительно</span>
        </div>
        <div className="mt12">
          <div className="field-label">
            <span>Лесенка курса, ₽ за 1 {SIGN[cur]}</span>
          </div>
          {isLoading ? (
            <Sk h={120} r={16} />
          ) : ladder && ladder.steps.length ? (
            ladder.steps.map((s, i) => (
              <div key={i} className="kv" style={{ fontWeight: i === idx ? 800 : 500 }}>
                <span>
                  {i === idx ? '▸ ' : ''}
                  {s.label ?? (s.up_to ? `до ${s.up_to}` : 'выше')}
                </span>
                <b className="num">{rate(s.rate)}</b>
              </div>
            ))
          ) : (
            <p className="muted small">Курс обновляется — оценку даст менеджер по фото.</p>
          )}
        </div>
      </div>
      <div className="card mt12">
        <h3>Что получить</h3>
        <div className="mt8">
          <Seg value={payout} onChange={setPayout} options={[['RUB', 'Рубли'], ['USD_NEW', 'Новые доллары']]} />
        </div>
        <label className="label">Фото купюр для точной оценки</label>
        <div className="upload">
          {photos.map((p) => (
            <img key={p.id} className="thumb" src={p.url} alt="Фото купюры" />
          ))}
          {photos.length < 5 && (
            <label className="add-photo" aria-label="Добавить фото">
              {uploading ? <span className="spinner" /> : <Icon name="plus" />}
              <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
          )}
        </div>
        <label className="label" htmlFor="wc">
          Комментарий
        </label>
        <textarea id="wc" className="input" maxLength={500} placeholder="Например: надорваны, есть пометки" value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <Disclaimer wholesale={false} />
      <MainCta
        text="Запросить оценку"
        loading={busy}
        disabled={n < 50}
        onClick={() => submit({ product: 'worn', cur, amount, payout, uploadIds: photos.map((p) => p.id), comment: comment || undefined })}
      />
    </div>
  );
}

/* ── Инвойсы ───────────────────────────────────────────────────────── */
export function Invoice() {
  const [cur, setCur] = useState<'USD' | 'EUR'>('USD');
  const [amount, setAmount] = useState('10000');
  const [payWith, setPayWith] = useState<'RUB' | 'USDT'>('RUB');
  const [country, setCountry] = useState('');
  const [purpose, setPurpose] = useState('');
  const { busy, deal, submit } = useSubmit();
  if (deal) return <Success deal={deal} />;
  const n = Number(amount) || 0;
  return (
    <div className="screen has-cta">
      <NavHeader title="Инвойсы за рубежом" />
      <p className="lead" style={{ marginTop: -6 }}>
        Оплатим счёт поставщику в долларах или евро. Вы платите рублями в кассе или USDT.
      </p>
      <div className="calc mt12">
        <Seg value={cur} onChange={setCur} options={[['USD', 'Счёт в $'], ['EUR', 'Счёт в €']]} />
        <div className="mt12">
          <AmountField value={amount} onChange={setAmount} cur={cur} label="Сумма инвойса" />
        </div>
        {n > 0 && n < 10000 && <div className="hint bad">Инвойсы — от 10 000 {SIGN[cur]}</div>}
        <label className="label">Чем оплачиваете</label>
        <Seg value={payWith} onChange={setPayWith} options={[['RUB', 'Рубли в кассе'], ['USDT', 'USDT']]} />
        <label className="label" htmlFor="ic">
          Страна получателя
        </label>
        <input id="ic" className="input" maxLength={60} placeholder="Например, Китай" value={country} onChange={(e) => setCountry(e.target.value)} />
        <label className="label" htmlFor="ip">
          За что платёж
        </label>
        <input id="ip" className="input" maxLength={200} placeholder="Оборудование, услуги…" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
      </div>
      <div className="card flat mt12">
        <ul className="bullets">
          <li>Менеджер запросит инвойс и реквизиты в чате</li>
          <li>Итоговый курс и комиссию подтвердим до оплаты</li>
        </ul>
      </div>
      <Disclaimer wholesale={false} />
      <MainCta
        text="Отправить заявку"
        loading={busy}
        disabled={n < 10000 || country.trim().length < 2}
        onClick={() => submit({ product: 'invoice', cur, amount, payWith, country: country.trim(), purpose: purpose.trim() || undefined })}
      />
    </div>
  );
}

/* ── Перестановки ──────────────────────────────────────────────────── */
export function Xfer() {
  const { data: cfg } = useConfig();
  const [cur, setCur] = useState<'RUB' | 'USD' | 'EUR'>('USD');
  const [amount, setAmount] = useState('5000');
  const [dest, setDest] = useState('');
  const [comment, setComment] = useState('');
  const { busy, deal, submit } = useSubmit();
  if (deal) return <Success deal={deal} />;
  const n = Number(amount) || 0;
  const min = cur === 'RUB' ? 100000 : 1000;
  return (
    <div className="screen has-cta">
      <NavHeader title="Перестановки наличных" />
      <p className="lead" style={{ marginTop: -6 }}>
        Сдаёте наличные в Москве — получатель забирает в другом городе или стране.
      </p>
      <div className="calc mt12">
        <Seg value={cur} onChange={setCur} options={[['RUB', '₽'], ['USD', '$'], ['EUR', '€']]} />
        <div className="mt12">
          <AmountField value={amount} onChange={setAmount} cur={cur} label="Сдаю в Москве" />
        </div>
        {n > 0 && n < min && (
          <div className="hint bad">
            Минимум {groupDigits(String(min))} {SIGN[cur]}
          </div>
        )}
        <label className="label" htmlFor="xd">
          Куда
        </label>
        <select id="xd" className="input select" value={dest} onChange={(e) => setDest(e.target.value)}>
          <option value="">Выберите город или страну</option>
          {cfg && (
            <>
              <optgroup label="Россия">
                {cfg.xferDestinations.ru.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </optgroup>
              <optgroup label="Другие страны">
                {cfg.xferDestinations.world.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </optgroup>
            </>
          )}
        </select>
        <label className="label" htmlFor="xc">
          Комментарий
        </label>
        <textarea id="xc" className="input" maxLength={300} placeholder="Когда удобно получателю, в какой валюте выдать" value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <Disclaimer wholesale={false} />
      <MainCta
        text="Отправить заявку"
        loading={busy}
        disabled={n < min || !dest}
        onClick={() => submit({ product: 'xfer', cur, amount, destination: dest, comment: comment.trim() || undefined })}
      />
    </div>
  );
}
