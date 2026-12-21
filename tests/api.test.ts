import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server/app.js';
import { signInitData } from '../src/server/auth/initData.js';
import { BOT_TOKEN, createTestContext, seedRates } from './helpers.js';
import { processOutbox } from '../src/server/crm/adapter.js';

const initFor = (id: number, ageSec = 10) =>
  signInitData({ auth_date: String(Math.floor(Date.now() / 1000) - ageSec), user: JSON.stringify({ id, first_name: 'T' }) }, BOT_TOKEN);

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let app: ReturnType<typeof createApp>;
const ALICE = 1001;
const BOB = 2002;

beforeAll(async () => {
  ctx = await createTestContext();
  await seedRates(ctx);
  app = createApp(ctx);
});

const cashBody = { product: 'cash', code: 'USD_NEW', side: 'buy', amount: '1500', amountField: 'give' };

describe('Идемпотентность создания заявки', () => {
  it('повтор с тем же Idempotency-Key не создаёт дубль', async () => {
    const key = 'idem-key-alice-0001';
    const a = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE)).set('Idempotency-Key', key).send(cashBody);
    expect(a.status).toBe(201);
    const b = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE)).set('Idempotency-Key', key).send(cashBody);
    expect(b.status).toBe(200);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body.id).toBe(a.body.id);
    const { rows } = await ctx.db.query(`SELECT count(*)::int AS n FROM deals WHERE user_id = $1`, [ALICE]);
    expect(rows[0].n).toBe(1);
    const ob = await ctx.db.query(`SELECT count(*)::int AS n FROM outbox_events WHERE event_type='deal.created'`);
    expect(ob.rows[0].n).toBe(1);
  });

  it('параллельные запросы с одним ключом дают одну заявку', async () => {
    const key = 'idem-key-alice-race';
    const send = () => request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE)).set('Idempotency-Key', key).send({ ...cashBody, amount: '700' });
    const [x, y] = await Promise.all([send(), send()]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect(x.body.id).toBe(y.body.id);
  });

  it('тот же ключ с другим телом — 409', async () => {
    const r = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE)).set('Idempotency-Key', 'idem-key-alice-0001').send({ ...cashBody, amount: '2000' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('без Idempotency-Key — 400', async () => {
    const r = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE)).send(cashBody);
    expect(r.status).toBe(400);
  });
});

describe('Серверный расчёт и валидация', () => {
  it('курс и user_id из тела игнорируются', async () => {
    const r = await request(app)
      .post('/api/deals')
      .set('X-Telegram-Init-Data', initFor(ALICE))
      .set('Idempotency-Key', 'idem-key-tamper-01')
      .send({ ...cashBody, amount: '100', rate: '999', user_id: BOB });
    expect(r.status).toBe(201);
    expect(Number(r.body.rate)).toBeLessThan(100);
    const own = await ctx.db.query(`SELECT user_id FROM deals WHERE id = $1`, [r.body.id]);
    expect(own.rows[0].user_id).toBe(ALICE);
  });

  it('USDT: ERC-20 адрес в сети TRC-20 отклоняется', async () => {
    const r = await request(app)
      .post('/api/deals')
      .set('X-Telegram-Init-Data', initFor(BOB))
      .set('Idempotency-Key', 'idem-key-bob-usdt-1')
      .send({ product: 'usdt', cashCur: 'RUB', side: 'sell', amount: '3000', amountField: 'get', network: 'TRC20', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7' });
    expect(r.status).toBe(422);
    expect(r.body.reason).toBe('WRONG_NETWORK');
  });

  it('USDT: минимальный порог 3 000', async () => {
    const r = await request(app)
      .post('/api/deals')
      .set('X-Telegram-Init-Data', initFor(BOB))
      .set('Idempotency-Key', 'idem-key-bob-usdt-2')
      .send({ product: 'usdt', cashCur: 'RUB', side: 'buy', amount: '2999', amountField: 'give', network: 'TRC20' });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('BELOW_MINIMUM');
  });

  it('фиксация курса: заявка создаётся по курсу из rate_lock, повтор фиксации запрещён', async () => {
    const calc = { product: 'usdt', cashCur: 'RUB', side: 'sell', amount: '5000', amountField: 'get' };
    const lock = await request(app).post('/api/rate-locks').set('X-Telegram-Init-Data', initFor(BOB)).send(calc);
    expect(lock.status).toBe(201);
    const body = { ...calc, network: 'TRC20', address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', rateLockId: lock.body.id };
    const d = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(BOB)).set('Idempotency-Key', 'idem-key-bob-lock-1').send(body);
    expect(d.status).toBe(201);
    expect(d.body.rate).toBe(lock.body.rate);
    expect(d.body.give.amount).toBe(lock.body.give.amount);
    const again = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(BOB)).set('Idempotency-Key', 'idem-key-bob-lock-2').send(body);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('LOCK_USED');
  });

  it('чужой rate_lock недоступен', async () => {
    const lock = await request(app).post('/api/rate-locks').set('X-Telegram-Init-Data', initFor(BOB)).send(cashBody);
    const r = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE)).set('Idempotency-Key', 'idem-key-steal-lock').send({ ...cashBody, rateLockId: lock.body.id });
    expect(r.status).toBe(404);
  });
});

describe('Авторизация и IDOR', () => {
  it('без initData — 401, с устаревшим — 401 и на чтениях', async () => {
    expect((await request(app).get('/api/deals')).status).toBe(401);
    expect((await request(app).get('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE, 90000))).status).toBe(401);
  });

  it('чужую заявку нельзя прочитать, отменить и открыть в чате', async () => {
    const mine = await request(app).get('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE));
    const id = mine.body.items[0].id;
    expect((await request(app).get(`/api/deals/${id}`).set('X-Telegram-Init-Data', initFor(BOB))).status).toBe(404);
    expect((await request(app).post(`/api/deals/${id}/cancel`).set('X-Telegram-Init-Data', initFor(BOB))).status).toBe(404);
    expect((await request(app).post(`/api/deals/${id}/demo-step`).set('X-Telegram-Init-Data', initFor(BOB))).status).toBe(404);
    expect((await request(app).post('/api/chat/context').set('X-Telegram-Init-Data', initFor(BOB)).send({ dealId: id })).status).toBe(404);
  });

  it('владелец отменяет свою заявку; повторная карточка-контекст в чате не дублируется', async () => {
    const mine = await request(app).get('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE));
    const id = mine.body.items[0].id;
    const c1 = await request(app).post('/api/chat/context').set('X-Telegram-Init-Data', initFor(ALICE)).send({ dealId: id });
    const c2 = await request(app).post('/api/chat/context').set('X-Telegram-Init-Data', initFor(ALICE)).send({ dealId: id });
    expect([c1.body.inserted, c2.body.inserted]).toEqual([true, false]);
    const r = await request(app).post(`/api/deals/${id}/cancel`).set('X-Telegram-Init-Data', initFor(ALICE));
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('canceled');
  });

  it('fail-closed: в production без TELEGRAM_BOT_TOKEN приватные ручки отвечают 503', async () => {
    const c2 = await createTestContext({ TELEGRAM_BOT_TOKEN: '' });
    const a2 = createApp(c2);
    expect((await request(a2).get('/api/deals').set('X-Telegram-Init-Data', initFor(ALICE))).status).toBe(503);
    const health = await request(a2).get('/api/health');
    expect(health.body.insecure).toBe(true);
  });
});

describe('Вебхуки и песочница CRM', () => {
  it('webhook бота без правильного секрета — 401', async () => {
    expect((await request(app).post('/api/bot/webhook').send({ update_id: 1 })).status).toBe(401);
    expect((await request(app).post('/api/bot/webhook').set('X-Telegram-Bot-Api-Secret-Token', 'nope').send({ update_id: 1 })).status).toBe(401);
    const ok = await request(app).post('/api/bot/webhook').set('X-Telegram-Bot-Api-Secret-Token', ctx.cfg.BOT_WEBHOOK_SECRET!).send({ update_id: 2 });
    expect(ok.status).toBe(200);
  });

  it('/start с deep-link отвечает web_app-кнопкой', async () => {
    ctx.bot.calls.length = 0;
    await request(app)
      .post('/api/bot/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', ctx.cfg.BOT_WEBHOOK_SECRET!)
      .send({ update_id: 3, message: { message_id: 1, chat: { id: 77, type: 'private' }, from: { id: 77 }, text: '/start usdt__src_promo' } });
    const msg = ctx.bot.calls.find((c) => c.method === 'sendMessage')!;
    expect(msg.payload.reply_markup.inline_keyboard[0][0].web_app.url).toBe('https://algoritm.example.app/?p=usdt&src=promo');
  });

  it('внутренние ручки закрыты X-Crm-Secret; статус и входящее сообщение идемпотентны', async () => {
    const d = await request(app).post('/api/deals').set('X-Telegram-Init-Data', initFor(BOB)).set('Idempotency-Key', 'idem-key-bob-crm-1').send(cashBody);
    expect((await request(app).post(`/api/internal/deals/${d.body.id}/status`).send({ status: 'confirmed' })).status).toBe(401);
    const s = await request(app).post(`/api/internal/deals/${d.body.id}/status`).set('X-Crm-Secret', ctx.cfg.CRM_WEBHOOK_SECRET!).send({ status: 'confirmed' });
    expect(s.body.changed).toBe(true);
    const msg = { telegramId: String(BOB), dealId: d.body.id, text: 'Курс подтверждён', externalMessageId: 'crm-msg-1' };
    const m1 = await request(app).post('/api/internal/chat/inbound').set('X-Crm-Secret', ctx.cfg.CRM_WEBHOOK_SECRET!).send(msg);
    const m2 = await request(app).post('/api/internal/chat/inbound').set('X-Crm-Secret', ctx.cfg.CRM_WEBHOOK_SECRET!).send(msg);
    expect([m1.body.duplicate, m2.body.duplicate]).toEqual([false, true]);
  });

  it('push курсов: X-Rates-Secret и защита от перевёрнутого спреда', async () => {
    const body = { source: 'test', rates: [{ code: 'EUR', buy: 95, sell: 90 }] };
    expect((await request(app).post('/api/internal/rates').send(body)).status).toBe(401);
    const r = await request(app).post('/api/internal/rates').set('X-Rates-Secret', ctx.cfg.RATES_SYNC_SECRET!).send(body);
    expect(r.body.rejected).toEqual([{ code: 'EUR', reason: 'INVERTED_SPREAD' }]);
  });

  it('outbox доставляется в dry-run CRM', async () => {
    const n = await processOutbox(ctx.db, ctx.crm);
    expect(n).toBeGreaterThan(0);
    const left = await ctx.db.query(`SELECT count(*)::int AS n FROM outbox_events WHERE status='pending'`);
    expect(left.rows[0].n).toBe(0);
  });

  it('health: ok, db, insecure=false', async () => {
    const r = await request(app).get('/api/health');
    expect(r.body).toMatchObject({ ok: true, db: true, insecure: false, rates: { fresh: true } });
  });
});
