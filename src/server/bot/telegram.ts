/** Минимальный клиент Telegram Bot API. Токен никогда не попадает в логи и ответы API. */
export interface BotApi {
  call<T = unknown>(method: string, payload: Record<string, unknown>): Promise<T>;
}

export function createBotApi(token: string, fetchImpl: typeof fetch = fetch): BotApi {
  return {
    async call<T>(method: string, payload: Record<string, unknown>): Promise<T> {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
      if (!body.ok) throw new Error(`Bot API ${method} failed: ${res.status} ${body.description ?? ''}`.trim());
      return body.result as T;
    },
  };
}

/** Экранирование для parse_mode=HTML: пользовательский ввод не ломает разметку и не внедряет теги. */
export function escapeHtml(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Заглушка, когда токена нет (dev/test): только пишет в лог. */
export const nullBotApi: BotApi = {
  async call(method, payload) {
    console.log(`[bot:dry-run] ${method}`, JSON.stringify(payload).slice(0, 300));
    return true as any;
  },
};
