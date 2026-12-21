import type { AppContext } from '../context.js';
import { escapeHtml } from '../bot/telegram.js';
import { STATUS_LABEL, fmtMoney, type DealStatus } from '../domain/deals.js';

export interface DealLike {
  id: number;
  user_id: number;
  title: string;
  status: DealStatus;
  give_amount: string | null;
  give_cur: string;
  get_amount: string | null;
  get_cur: string;
}

function openButton(ctx: AppContext, text: string, path: string) {
  if (!ctx.cfg.publicUrl) return undefined;
  return { inline_keyboard: [[{ text, web_app: { url: `${ctx.cfg.publicUrl}/${path}` } }]] };
}

async function send(ctx: AppContext, chatId: number, html: string, markup?: unknown) {
  try {
    await ctx.bot.call('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(markup ? { reply_markup: markup } : {}),
    });
  } catch (e) {
    // Пользователь мог не запускать бота или заблокировать его — сделка от этого не ломается
    console.warn('[notify] sendMessage failed:', (e as Error).message);
  }
}

const dealLine = (d: DealLike) =>
  `${escapeHtml(fmtMoney(d.give_amount, d.give_cur))} → ${escapeHtml(fmtMoney(d.get_amount, d.get_cur))}`;

export async function notifyDealCreated(ctx: AppContext, d: DealLike) {
  await send(
    ctx,
    d.user_id,
    `<b>Заявка №${d.id} принята</b>\n${escapeHtml(d.title)}\n${dealLine(d)}\n\nМенеджер подтвердит курс и подскажет маршрут до кассы у м. Вавиловская.`,
    openButton(ctx, 'Открыть заявку', `?deal=${d.id}`),
  );
}

export async function notifyDealStatus(ctx: AppContext, d: DealLike) {
  await send(
    ctx,
    d.user_id,
    `<b>Заявка №${d.id}: ${escapeHtml(STATUS_LABEL[d.status])}</b>\n${escapeHtml(d.title)}\n${dealLine(d)}`,
    openButton(ctx, 'Открыть заявку', `?deal=${d.id}`),
  );
}

export async function notifyManagerMessage(ctx: AppContext, userId: number, body: string, dealId: number | null) {
  const preview = body.length > 300 ? body.slice(0, 300) + '…' : body;
  await send(
    ctx,
    userId,
    `<b>Сообщение от менеджера</b>\n${escapeHtml(preview)}`,
    openButton(ctx, 'Открыть чат', dealId ? `?chat=1&deal=${dealId}` : '?chat=1'),
  );
}

export async function notifyAlert(ctx: AppContext, userId: number, label: string, sideLabel: string, rate: string, target: string) {
  await send(
    ctx,
    userId,
    `<b>Курс достиг цели</b>\n${escapeHtml(label)} · ${escapeHtml(sideLabel)}: <b>${escapeHtml(rate)} ₽</b> (цель ${escapeHtml(target)} ₽)\n\nКурсы не являются публичной офертой.`,
    openButton(ctx, 'Посчитать обмен', '?p=cash'),
  );
}
