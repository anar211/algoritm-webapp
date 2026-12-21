import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import { nextDemoStatus, OPEN_STATUSES, STATUS_LABEL, type DealStatus } from '../domain/deals.js';
import { changeStatus } from './deals.js';
import { deliverManagerMessage } from './chat.js';

const DEMO_REPLIES: Partial<Record<DealStatus, string>> = {
  confirmed: 'Здравствуйте! Курс по вашей заявке подтверждён и закреплён на 60 минут. Касса у м. Вавиловская работает до 23:00 — маршрут пришлю перед визитом.',
  in_cashdesk: 'Видим вас в кассе — вход с вывеской «Дополнительный офис». Деньги подготовлены, пересчёт займёт пару минут.',
  completed: 'Обмен завершён. Спасибо, что выбрали «Алгоритм»! Если нужно уведомление о курсе — включите его в разделе «Курс».',
};

/**
 * Песочница CRM для приёмки: двигает статус ТОЛЬКО своей заявки (userId из проверенного initData
 * или из подписанного вебхука бота) и присылает тестовый ответ «менеджера».
 */
export async function demoStep(ctx: AppContext, userId: number, dealId?: number) {
  if (!ctx.cfg.DEMO_MODE) throw new HttpError(403, 'DEMO_DISABLED', 'Демо-режим выключен');
  let id = dealId;
  if (id === undefined) {
    const r = await ctx.db.query<{ id: number }>(
      `SELECT id FROM deals WHERE user_id = $1 AND status = ANY($2) ORDER BY created_at DESC LIMIT 1`,
      [userId, OPEN_STATUSES],
    );
    if (!r.rows[0]) throw new HttpError(404, 'NO_OPEN_DEALS', 'Нет активных заявок');
    id = r.rows[0].id;
  }
  const cur = await ctx.db.query<{ status: DealStatus }>(`SELECT status FROM deals WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!cur.rows[0]) throw new HttpError(404, 'DEAL_NOT_FOUND', 'Заявка не найдена');
  const next = nextDemoStatus(cur.rows[0].status);
  if (!next) throw new HttpError(409, 'DEAL_FINISHED', 'Заявка уже в финальном статусе');
  const deal = await changeStatus(ctx, id, next, 'demo', { userId });
  const text = DEMO_REPLIES[next];
  if (text) await deliverManagerMessage(ctx, { userId, dealId: id, text, externalMessageId: `demo:${id}:${next}` });
  return { dealId: id, status: next, statusLabel: STATUS_LABEL[next], deal };
}
