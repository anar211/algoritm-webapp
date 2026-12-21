import { describe, expect, it } from 'vitest';
import { detectNetwork, validateAddress } from '../src/server/domain/crypto.js';

const TRC = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // контракт USDT в TRON (валидный Base58Check)
const ERC = '0xdAC17F958D2ee523a2206206994597C13D831ec7'; // контракт USDT в Ethereum

describe('Крипто-адреса и сеть', () => {
  it('TRC-20 адрес валиден в сети TRC-20', () => {
    expect(validateAddress('TRC20', TRC)).toEqual({ ok: true, address: TRC });
  });
  it('ERC-20 адрес валиден в сети ERC-20', () => {
    expect(validateAddress('ERC20', ERC)).toEqual({ ok: true, address: ERC });
  });
  it('ERC-20 адрес нельзя отправить как TRC-20', () => {
    expect(validateAddress('TRC20', ERC)).toEqual({ ok: false, error: 'WRONG_NETWORK' });
  });
  it('TRC-20 адрес нельзя отправить как ERC-20', () => {
    expect(validateAddress('ERC20', TRC)).toEqual({ ok: false, error: 'WRONG_NETWORK' });
  });
  it('TRC-20 с битой контрольной суммой отклоняется', () => {
    const broken = TRC.slice(0, -1) + (TRC.endsWith('t') ? 'u' : 't');
    expect(validateAddress('TRC20', broken)).toEqual({ ok: false, error: 'BAD_CHECKSUM' });
  });
  it('неверный формат и пустая строка', () => {
    expect(validateAddress('TRC20', 'T123')).toEqual({ ok: false, error: 'BAD_FORMAT' });
    expect(validateAddress('ERC20', '0x123')).toEqual({ ok: false, error: 'BAD_FORMAT' });
    expect(validateAddress('ERC20', '0xZZC17F958D2ee523a2206206994597C13D831ec7')).toEqual({ ok: false, error: 'BAD_FORMAT' });
    expect(validateAddress('TRC20', '  ')).toEqual({ ok: false, error: 'EMPTY' });
    expect(validateAddress('TRC20', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj0t')).toEqual({ ok: false, error: 'BAD_FORMAT' }); // 0 не в Base58
  });
  it('определение сети по адресу', () => {
    expect(detectNetwork(TRC)).toBe('TRC20');
    expect(detectNetwork(ERC)).toBe('ERC20');
    expect(detectNetwork('hello')).toBeNull();
  });
});
