import type { Queryable } from '../db/db.js';

export type AbuseKind =
  | 'bad_init_data'
  | 'stale_init_data'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'bad_webhook_secret'
  | 'bad_internal_secret'
  | 'idempotency_conflict'
  | 'bad_upload';

/** Журнал подозрительных событий. Никогда не пишет секреты и сырые initData. */
export async function logAbuse(
  q: Queryable,
  e: { userId?: number | null; ip?: string; kind: AbuseKind; details?: Record<string, unknown> },
): Promise<void> {
  try {
    await q.query(`INSERT INTO abuse_events (user_id, ip, kind, details) VALUES ($1, $2, $3, $4::jsonb)`, [
      e.userId ?? null,
      e.ip ?? null,
      e.kind,
      JSON.stringify(e.details ?? {}),
    ]);
  } catch (err) {
    console.warn('[audit] failed to log', e.kind, (err as Error).message);
  }
}
