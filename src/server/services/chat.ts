import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import { enqueueOutbox } from '../crm/adapter.js';
import { STATUS_LABEL, fmtMoney, type DealStatus } from '../domain/deals.js';
import { notifyManagerMessage } from './notify.js';

export interface ChatRow {
  id: number;
  user_id: number;
  deal_id: number | null;
  author: 'client' | 'manager' | 'system';
  kind: 'text' | 'deal_context';
  body: string;
  created_at: Date;
}

const serialize = (m: ChatRow) => ({
  id: m.id,
  dealId: m.deal_id,
  author: m.author,
  kind: m.kind,
  body: m.body,
  createdAt: new Date(m.created_at).toISOString(),
});

export async function listMessages(ctx: AppContext, userId: number, afterId = 0) {
  const r = await ctx.db.query<ChatRow>(
    `SELECT id, user_id, deal_id, author, kind, body, created_at FROM chat_messages
      WHERE user_id = $1 AND id > $2 ORDER BY id ASC LIMIT 200`,
    [userId, afterId],
  );
  return r.rows.map(serialize);
}

/**
 * При открытии чата из заявки вставляем карточку-контекст сделки.
 * Идемпотентно: уникальный индекс (user_id, deal_id) WHERE kind='deal_context'.
 */
export async function ensureDealContext(ctx: AppContext, userId: number, dealId: number) {
  const d = await ctx.db.query<{ id: number; title: string; status: DealStatus; give_amount: string | null; give_cur: string; get_amount: string | null; get_cur: string }>(
    `SELECT id, title, status, give_amount::text AS give_amount, give_cur, get_amount::text AS get_amount, get_cur
       FROM deals WHERE id = $1 AND user_id = $2`,
    [dealId, userId],
  );
  const deal = d.rows[0];
  if (!deal) throw new HttpError(404, 'DEAL_NOT_FOUND', 'Заявка не найдена');
  const body = JSON.stringify({
    dealId: deal.id,
    title: deal.title,
    status: deal.status,
    statusLabel: STATUS_LABEL[deal.status],
    give: fmtMoney(deal.give_amount, deal.give_cur),
    get: fmtMoney(deal.get_amount, deal.get_cur),
  });
  const ins = await ctx.db.query<ChatRow>(
    `INSERT INTO chat_messages (user_id, deal_id, author, kind, body) VALUES ($1, $2, 'system', 'deal_context', $3)
     ON CONFLICT (user_id, deal_id) WHERE kind = 'deal_context' DO NOTHING
     RETURNING id, user_id, deal_id, author, kind, body, created_at`,
    [userId, dealId, body],
  );
  return { inserted: ins.rows.length > 0 };
}

export async function sendClientMessage(ctx: AppContext, userId: number, idempotencyKey: string, body: string, dealId: number | null) {
  return ctx.db.tx(async (q) => {
    if (dealId !== null) {
      const own = await q.query(`SELECT 1 FROM deals WHERE id = $1 AND user_id = $2`, [dealId, userId]);
      if (!own.rows.length) throw new HttpError(404, 'DEAL_NOT_FOUND', 'Заявка не найдена');
    }
    const ins = await q.query<ChatRow>(
      `INSERT INTO chat_messages (user_id, deal_id, author, kind, body, idempotency_key) VALUES ($1, $2, 'client', 'text', $3, $4)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING id, user_id, deal_id, author, kind, body, created_at`,
      [userId, dealId, body, idempotencyKey],
    );
    if (!ins.rows[0]) {
      const ex = await q.query<ChatRow>(
        `SELECT id, user_id, deal_id, author, kind, body, created_at FROM chat_messages WHERE user_id = $1 AND idempotency_key = $2`,
        [userId, idempotencyKey],
      );
      return { message: serialize(ex.rows[0]), replayed: true };
    }
    const m = ins.rows[0];
    await enqueueOutbox(q, {
      type: 'chat.message',
      externalRef: `algoritm:msg:${m.id}`,
      idempotencyKey: `chat.message:${m.id}`,
      payload: {
        externalRef: `algoritm:msg:${m.id}`,
        dealExternalRef: dealId ? `algoritm:deal:${dealId}` : null,
        client: { telegramId: String(userId) },
        text: body,
        createdAt: new Date(m.created_at).toISOString(),
      },
    });
    return { message: serialize(m), replayed: false };
  });
}

/** Входящее сообщение менеджера (CRM / симулятор). Идемпотентно по external_message_id. */
export async function deliverManagerMessage(
  ctx: AppContext,
  e: { userId: number; dealId: number | null; text: string; externalMessageId: string },
) {
  if (e.dealId !== null) {
    const own = await ctx.db.query(`SELECT 1 FROM deals WHERE id = $1 AND user_id = $2`, [e.dealId, e.userId]);
    if (!own.rows.length) throw new HttpError(404, 'DEAL_NOT_FOUND', 'Заявка не найдена у этого клиента');
  }
  const u = await ctx.db.query(`SELECT 1 FROM users WHERE id = $1`, [e.userId]);
  if (!u.rows.length) throw new HttpError(404, 'USER_NOT_FOUND', 'Клиент не найден');
  const ins = await ctx.db.query<ChatRow>(
    `INSERT INTO chat_messages (user_id, deal_id, author, kind, body, external_message_id) VALUES ($1, $2, 'manager', 'text', $3, $4)
     ON CONFLICT (external_message_id) DO NOTHING
     RETURNING id, user_id, deal_id, author, kind, body, created_at`,
    [e.userId, e.dealId, e.text, e.externalMessageId],
  );
  if (!ins.rows[0]) return { duplicate: true as const };
  await notifyManagerMessage(ctx, e.userId, e.text, e.dealId);
  return { duplicate: false as const, message: serialize(ins.rows[0]) };
}
