import { createHmac, randomUUID } from 'node:crypto';
import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import { safeEqual } from '../auth/initData.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_UPLOADS_PER_USER_DAY = 30;

/** MIME определяется по magic bytes, а не по заголовку клиента или имени файла. */
export function sniffImage(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

export async function saveUpload(ctx: AppContext, userId: number, declaredType: string | undefined, buf: Buffer) {
  if (!ctx.cfg.UPLOADS_SIGNING_SECRET) throw new HttpError(503, 'UPLOADS_DISABLED', 'Загрузка недоступна');
  if (!buf.length) throw new HttpError(422, 'EMPTY_FILE', 'Пустой файл');
  if (buf.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE', 'Файл больше 10 МБ');
  const mime = sniffImage(buf);
  if (!mime || (declaredType && declaredType !== mime)) throw new HttpError(415, 'UNSUPPORTED_TYPE', 'Нужно фото в JPEG, PNG или WebP');
  const cnt = await ctx.db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM uploads WHERE user_id = $1 AND created_at > now() - interval '1 day'`,
    [userId],
  );
  if (cnt.rows[0].n >= MAX_UPLOADS_PER_USER_DAY) throw new HttpError(429, 'TOO_MANY_UPLOADS', 'Лимит фото на сегодня исчерпан', { retryAfter: 3600 });
  const id = randomUUID();
  await ctx.db.query(`INSERT INTO uploads (id, user_id, mime, size_bytes, data) VALUES ($1,$2,$3,$4,$5)`, [id, userId, mime, buf.length, buf]);
  return { id, mime, size: buf.length, url: signedUploadUrl(ctx, id) };
}

function sign(secret: string, id: string, exp: number) {
  return createHmac('sha256', secret).update(`${id}.${exp}`).digest('base64url');
}

/** Краткоживущая подписанная ссылка (10 минут). Секрет — отдельный UPLOADS_SIGNING_SECRET. */
export function signedUploadUrl(ctx: AppContext, id: string, ttlSec = 600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `/api/uploads/${id}?exp=${exp}&sig=${sign(ctx.cfg.UPLOADS_SIGNING_SECRET!, id, exp)}`;
}

export async function readSignedUpload(ctx: AppContext, id: string, exp: string, sig: string) {
  const secret = ctx.cfg.UPLOADS_SIGNING_SECRET;
  if (!secret || !/^[0-9a-f-]{36}$/.test(id) || !/^\d{1,12}$/.test(exp)) throw new HttpError(404, 'NOT_FOUND');
  if (Number(exp) < Math.floor(Date.now() / 1000)) throw new HttpError(410, 'LINK_EXPIRED');
  if (!safeEqual(sig, sign(secret, id, Number(exp)))) throw new HttpError(403, 'BAD_SIGNATURE');
  const r = await ctx.db.query<{ mime: string; data: Buffer | Uint8Array }>(`SELECT mime, data FROM uploads WHERE id = $1`, [id]);
  if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND');
  return { mime: r.rows[0].mime, data: Buffer.from(r.rows[0].data) };
}
