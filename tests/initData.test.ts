import { describe, expect, it } from 'vitest';
import { InitDataValidationError, signInitData, verifyInitData } from '../src/server/auth/initData.js';

const TOKEN = '123456789:AAE-test-token';
const NOW = 1_800_000_000;
const user = JSON.stringify({ id: 4242, first_name: 'Анна', username: 'anna' });

const sign = (fields: Record<string, string>, token = TOKEN) => signInitData(fields, token);
const verify = (raw: string, opts: Partial<{ now: number; maxAgeSec: number }> = {}) =>
  verifyInitData(raw, { botToken: TOKEN, maxAgeSec: 86400, futureSkewSec: 300, now: NOW, ...opts });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as InitDataValidationError).code;
  }
  return 'OK';
};

describe('Telegram initData', () => {
  it('принимает корректную подпись и берёт пользователя только из initData', () => {
    const raw = sign({ auth_date: String(NOW - 60), query_id: 'AAH', user, start_param: 'usdt__src_promo' });
    const v = verify(raw);
    expect(v.user.id).toBe(4242);
    expect(v.user.username).toBe('anna');
    expect(v.startParam).toBe('usdt__src_promo');
  });

  it('отклоняет подделанный хэш', () => {
    const raw = sign({ auth_date: String(NOW), user });
    const tampered = raw.replace(/hash=([0-9a-f])/, (_m, c) => `hash=${c === 'a' ? 'b' : 'a'}`);
    expect(code(() => verify(tampered))).toBe('BAD_SIGNATURE');
  });

  it('отклоняет подмену данных при сохранённом хэше (смена user.id)', () => {
    const raw = sign({ auth_date: String(NOW), user });
    const forged = raw.replace(encodeURIComponent('"id":4242'), encodeURIComponent('"id":1'));
    expect(forged).not.toBe(raw);
    expect(code(() => verify(forged))).toBe('BAD_SIGNATURE');
  });

  it('отклоняет подпись чужим токеном бота', () => {
    const raw = sign({ auth_date: String(NOW), user }, '999:other-bot');
    expect(code(() => verify(raw))).toBe('BAD_SIGNATURE');
  });

  it('отклоняет устаревший auth_date (replay)', () => {
    const raw = sign({ auth_date: String(NOW - 86401), user });
    expect(code(() => verify(raw))).toBe('EXPIRED');
  });

  it('отклоняет auth_date из будущего сверх допуска 5 минут', () => {
    expect(code(() => verify(sign({ auth_date: String(NOW + 301), user })))).toBe('FROM_FUTURE');
    expect(code(() => verify(sign({ auth_date: String(NOW + 120), user })))).toBe('OK');
  });

  it('отклоняет initData без user.id', () => {
    expect(code(() => verify(sign({ auth_date: String(NOW) })))).toBe('NO_USER');
    expect(code(() => verify(sign({ auth_date: String(NOW), user: JSON.stringify({ first_name: 'x' }) })))).toBe('NO_USER');
    expect(code(() => verify(sign({ auth_date: String(NOW), user: JSON.stringify({ id: '42' }) })))).toBe('NO_USER');
  });

  it('отклоняет пустые и битые строки', () => {
    expect(code(() => verify(''))).toBe('MISSING');
    expect(code(() => verify('user=1&auth_date=1'))).toBe('NO_HASH');
    expect(code(() => verify(sign({ auth_date: String(NOW), user }) + '&user=%7B%7D'))).toBe('MALFORMED');
  });
});
