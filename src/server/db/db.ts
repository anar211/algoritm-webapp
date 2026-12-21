import pg from 'pg';

/** Минимальный интерфейс БД: позволяет гонять те же SQL в тестах на PGlite. */
export interface Queryable {
  query<T = any>(text: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// BIGINT (Telegram id, serial id) → number. Telegram id < 2^52, безопасно.
pg.types.setTypeParser(20, (v) => Number(v));
// NUMERIC остаётся строкой — деньги не проходят через float.

export function createPgDb(connectionString: string): Db {
  const ssl =
    /sslmode=require/.test(connectionString) || process.env.PGSSLMODE === 'require'
      ? { rejectUnauthorized: false }
      : undefined;
  const pool = new pg.Pool({ connectionString, max: 10, ssl, idleTimeoutMillis: 30_000 });
  pool.on('error', (err) => console.error('[db] pool error', err.message));
  return {
    query: (text, params) => pool.query(text, params as any[]) as any,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await fn({ query: (t, p) => client.query(t, p as any[]) as any });
        await client.query('COMMIT');
        return res;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
