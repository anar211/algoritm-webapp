import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import { escapeHtml } from './telegram.js';
import { officeStatus, parseStartParam, type DeepLinkProduct } from '../domain/catalog.js';
import { demoStep } from '../services/demo.js';
import { sendClientMessage } from '../services/chat.js';

interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string; language_code?: string };
    text?: string;
  };
}

const SCREEN_TITLE: Record<DeepLinkProduct, string> = {
  cash: 'Наличные $ / €',
  usdt: 'USDT ⇄ Наличные',
  worn: 'Ветхие купюры',
  invoice: 'Инвойсы за рубежом',
  xfer: 'Перестановки',
  manager: 'Чат с менеджером',
};

function appUrl(ctx: AppContext, query = '') {
  return `${ctx.cfg.publicUrl}/${query}`;
}

function webAppKeyboard(ctx: AppContext, text: string, query = '') {
  if (!ctx.cfg.publicUrl) return undefined;
  // Именно web_app-кнопка: клиент попадает в Mini App с подписанным initData
  return { inline_keyboard: [[{ text, web_app: { url: appUrl(ctx, query) } }]] };
}

async function reply(ctx: AppContext, chatId: number, html: string, markup?: unknown) {
  await ctx.bot.call('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) });
}

async function upsertFromBot(ctx: AppContext, from: NonNullable<NonNullable<TgUpdate['message']>['from']>, source: string | null) {
  await ctx.db.query(
    `INSERT INTO users (id, username, first_name, language_code, first_source) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, first_name = EXCLUDED.first_name, last_seen_at = now(),
       first_source = COALESCE(users.first_source, EXCLUDED.first_source)`,
    [from.id, from.username ?? null, from.first_name ?? null, from.language_code ?? null, source],
  );
}

export function welcomeText(): string {
  const st = officeStatus();
  return [
    '<b>Алгоритм | Обмен валюты</b>',
    'Наличные $ и €, USDT ⇄ рубли, ветхие купюры, инвойсы и перестановки.',
    '',
    `▸ Касса у м. Вавиловская, ежедневно 9:00–23:00 · ${escapeHtml(st.text.toLowerCase())}`,
    '▸ Курс фиксируем на 60 минут',
    '▸ Расчёт за минуту — в приложении',
  ].join('\n');
}

export async function handleUpdate(ctx: AppContext, upd: TgUpdate): Promise<void> {
  const msg = upd.message;
  if (!msg || !msg.from || msg.from.is_bot || msg.chat.type !== 'private' || typeof msg.text !== 'string') return;
  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const [cmdRaw, ...args] = text.split(/\s+/);
  const cmd = cmdRaw.toLowerCase().replace(/@\w+$/, '');

  if (cmd === '/start') {
    const { product, source } = parseStartParam(args[0]);
    await upsertFromBot(ctx, msg.from, source ?? (product ? `bot_${product}` : 'bot'));
    // Неизвестный параметр безопасно открывает главную
    const query = product ? `?p=${product}&src=${encodeURIComponent(source ?? 'bot')}` : '';
    const button = product ? `Открыть: ${SCREEN_TITLE[product]}` : 'Открыть приложение';
    await reply(ctx, chatId, welcomeText(), webAppKeyboard(ctx, button, query));
    return;
  }

  await upsertFromBot(ctx, msg.from, null);

  if (cmd === '/demo_step') {
    try {
      const r = await demoStep(ctx, msg.from.id);
      await reply(ctx, chatId, `Демо: заявка №${r.dealId} → <b>${escapeHtml(r.statusLabel)}</b>`);
    } catch (e) {
      const m = e instanceof HttpError ? e.message : 'Не получилось';
      await reply(ctx, chatId, `Демо: ${escapeHtml(m)}. Создайте заявку в приложении и повторите /demo_step.`, webAppKeyboard(ctx, 'Открыть приложение'));
    }
    return;
  }

  if (cmd === '/deals') {
    await reply(ctx, chatId, 'Ваши заявки — в приложении.', webAppKeyboard(ctx, 'Мои заявки', '?tab=deals'));
    return;
  }

  if (cmd === '/help') {
    await reply(
      ctx,
      chatId,
      [
        '/start — открыть «Алгоритм»',
        '/deals — мои заявки',
        ctx.cfg.DEMO_MODE ? '/demo_step — тест: продвинуть статус вашей последней заявки и получить ответ менеджера' : '',
        '',
        'Напишите сообщение — оно попадёт в чат с менеджером.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    return;
  }

  if (cmd.startsWith('/')) {
    await reply(ctx, chatId, 'Не знаю такой команды. /help — список команд.');
    return;
  }

  // Обычный текст → в чат с менеджером (идемпотентно по update_id)
  await sendClientMessage(ctx, msg.from.id, `tg-${upd.update_id}`, text.slice(0, 2000), null);
  await reply(ctx, chatId, 'Передали менеджеру. Ответ придёт сюда и в чат приложения.', webAppKeyboard(ctx, 'Открыть чат', '?chat=1'));
}

/** Настройка бота при старте: webhook с секретом, Menu Button с WebApp, команды. */
export async function setupBot(ctx: AppContext): Promise<void> {
  const { publicUrl, BOT_WEBHOOK_SECRET } = ctx.cfg;
  if (!ctx.cfg.TELEGRAM_BOT_TOKEN || !publicUrl || !BOT_WEBHOOK_SECRET) {
    console.warn('[bot] setup skipped: нужны TELEGRAM_BOT_TOKEN, PUBLIC_URL и BOT_WEBHOOK_SECRET');
    return;
  }
  await ctx.bot.call('setWebhook', {
    url: `${publicUrl}/api/bot/webhook`,
    secret_token: BOT_WEBHOOK_SECRET,
    allowed_updates: ['message'],
    drop_pending_updates: false,
  });
  await ctx.bot.call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Обмен', web_app: { url: `${publicUrl}/` } } });
  await ctx.bot.call('setMyCommands', {
    commands: [
      { command: 'start', description: 'Открыть «Алгоритм»' },
      { command: 'deals', description: 'Мои заявки' },
      ...(ctx.cfg.DEMO_MODE ? [{ command: 'demo_step', description: 'Тест: следующий статус заявки' }] : []),
      { command: 'help', description: 'Помощь' },
    ],
  });
  await ctx.bot
    .call('setMyShortDescription', { short_description: 'Обмен наличных $ и €, USDT ⇄ рубли. Касса у м. Вавиловская, 9:00–23:00.' })
    .catch(() => undefined);
  console.log('[bot] webhook, menu button and commands configured');
}
