import type { Db, Queryable } from '../db/db.js';

/**
 * CrmSyncAdapter — двусторонняя синхронизация с CRM.
 *  Исходящий поток: события пишутся в outbox_events в той же транзакции, что и бизнес-данные,
 *  воркер доставляет их с экспоненциальным backoff.
 *  Входящий поток: POST /api/internal/deals/:id/status и /api/internal/chat/inbound (X-Crm-Secret).
 */
export interface CrmSyncAdapter {
  readonly mode: 'http' | 'dry-run';
  /** Создать сделку в CRM. Должно быть идемпотентно по idempotencyKey. */
  createDeal(evt: OutboxEvent): Promise<void>;
  /** Сверка перед повтором: существует ли уже сделка с таким external_ref. */
  findDealByExternalRef(externalRef: string): Promise<boolean>;
  /** Прочие события: отмена, сообщения чата. */
  push(evt: OutboxEvent): Promise<void>;
}

export interface OutboxEvent {
  id: number;
  event_type: string;
  external_ref: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export class HttpCrmAdapter implements CrmSyncAdapter {
  readonly mode = 'http' as const;
  constructor(private readonly baseUrl: string, private readonly token?: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private headers(idem?: string): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) h.authorization = `Bearer ${this.token}`;
    if (idem) h['Idempotency-Key'] = idem;
    return h;
  }

  async createDeal(evt: OutboxEvent): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/deals`, {
      method: 'POST',
      headers: this.headers(evt.idempotency_key),
      body: JSON.stringify(evt.payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 409) return; // уже создана — считаем доставленным
    if (!res.ok) throw new Error(`CRM createDeal HTTP ${res.status}`);
  }

  async findDealByExternalRef(externalRef: string): Promise<boolean> {
    const res = await this.fetchImpl(`${this.baseUrl}/deals?external_ref=${encodeURIComponent(externalRef)}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`CRM lookup HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as { items?: unknown[] } | unknown[] | null;
    const items = Array.isArray(body) ? body : (body as { items?: unknown[] } | null)?.items;
    return Array.isArray(items) && items.length > 0;
  }

  async push(evt: OutboxEvent): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/events`, {
      method: 'POST',
      headers: this.headers(evt.idempotency_key),
      body: JSON.stringify({ type: evt.event_type, externalRef: evt.external_ref, payload: evt.payload }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 409) throw new Error(`CRM push HTTP ${res.status}`);
  }
}

/** Без CRM_API_URL: журналирует события, ничего не отправляет. */
export class DryRunCrmAdapter implements CrmSyncAdapter {
  readonly mode = 'dry-run' as const;
  readonly delivered: OutboxEvent[] = [];
  async createDeal(evt: OutboxEvent) {
    this.delivered.push(evt);
    console.log(`[crm:dry-run] ${evt.event_type} ${evt.external_ref}`);
  }
  async findDealByExternalRef(ref: string) {
    return this.delivered.some((e) => e.external_ref === ref && e.event_type === 'deal.created');
  }
  async push(evt: OutboxEvent) {
    this.delivered.push(evt);
    console.log(`[crm:dry-run] ${evt.event_type} ${evt.external_ref}`);
  }
}

export async function enqueueOutbox(
  q: Queryable,
  e: { type: string; externalRef: string; idempotencyKey: string; payload: Record<string, unknown> },
): Promise<void> {
  await q.query(
    `INSERT INTO outbox_events (event_type, external_ref, idempotency_key, payload)
     VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (idempotency_key) DO NOTHING`,
    [e.type, e.externalRef, e.idempotencyKey, JSON.stringify(e.payload)],
  );
}

export const MAX_OUTBOX_ATTEMPTS = 10;

/** 5с, 10с, 20с … до 1 часа + джиттер ±20% */
export function backoffMs(attempts: number, rnd = Math.random): number {
  const base = Math.min(5_000 * 2 ** attempts, 3_600_000);
  return Math.round(base * (0.8 + rnd() * 0.4));
}

/** Обработать пачку outbox-событий. FOR UPDATE SKIP LOCKED — безопасно при нескольких репликах. */
export async function processOutbox(db: Db, crm: CrmSyncAdapter, limit = 20): Promise<number> {
  return db.tx(async (q) => {
    const { rows } = await q.query<OutboxEvent>(
      `SELECT id, event_type, external_ref, idempotency_key, payload, attempts
         FROM outbox_events
        WHERE status = 'pending' AND next_attempt_at <= now()
        ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    for (const evt of rows) {
      try {
        if (evt.event_type === 'deal.created') {
          // Сверка перед повтором: если первая попытка дошла, но ответ потерялся — не создаём дубль
          const exists = evt.attempts > 0 ? await crm.findDealByExternalRef(evt.external_ref) : false;
          if (!exists) await crm.createDeal(evt);
        } else {
          await crm.push(evt);
        }
        await q.query(`UPDATE outbox_events SET status='sent', sent_at=now(), attempts=attempts+1, last_error=NULL WHERE id=$1`, [evt.id]);
      } catch (err) {
        const attempts = evt.attempts + 1;
        const dead = attempts >= MAX_OUTBOX_ATTEMPTS;
        await q.query(
          `UPDATE outbox_events SET attempts=$2, last_error=$3, status=$4,
                  next_attempt_at = now() + ($5::text || ' milliseconds')::interval WHERE id=$1`,
          [evt.id, attempts, String((err as Error).message).slice(0, 500), dead ? 'dead' : 'pending', String(backoffMs(attempts))],
        );
      }
    }
    return rows.length;
  });
}
