import { createHash } from 'node:crypto';

export const NETWORKS = ['TRC20', 'ERC20'] as const;
export type Network = (typeof NETWORKS)[number];

const TRC20_RE = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const ERC20_RE = /^0x[0-9a-fA-F]{40}$/;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export type AddressError = 'EMPTY' | 'WRONG_NETWORK' | 'BAD_FORMAT' | 'BAD_CHECKSUM';

/** Base58Check для TRON: 0x41 + 20 байт + 4 байта контрольной суммы (двойной SHA-256). */
function tronChecksumOk(addr: string): boolean {
  let n = 0n;
  for (const ch of addr) {
    const v = B58.indexOf(ch);
    if (v < 0) return false;
    n = n * 58n + BigInt(v);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const bytes = Buffer.from(hex, 'hex');
  if (bytes.length !== 25 || bytes[0] !== 0x41) return false;
  const payload = bytes.subarray(0, 21);
  const sum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
  return sum.equals(bytes.subarray(21));
}

/** Определить сеть по формату адреса (для подсказки «похоже, это адрес ERC-20»). */
export function detectNetwork(addr: string): Network | null {
  const a = addr.trim();
  if (TRC20_RE.test(a)) return 'TRC20';
  if (ERC20_RE.test(a)) return 'ERC20';
  return null;
}

/**
 * Строгая валидация адреса под выбранную сеть.
 * TRC-20: ^T[1-9A-HJ-NP-Za-km-z]{33}$ + Base58Check; ERC-20: ^0x[0-9a-fA-F]{40}$.
 * ERC-20 адрес в сети TRC-20 (и наоборот) — WRONG_NETWORK.
 */
export function validateAddress(network: Network, raw: string): { ok: true; address: string } | { ok: false; error: AddressError } {
  const addr = (raw ?? '').trim();
  if (!addr) return { ok: false, error: 'EMPTY' };
  const detected = detectNetwork(addr);
  if (detected && detected !== network) return { ok: false, error: 'WRONG_NETWORK' };
  if (network === 'TRC20') {
    if (!TRC20_RE.test(addr)) return { ok: false, error: 'BAD_FORMAT' };
    if (!tronChecksumOk(addr)) return { ok: false, error: 'BAD_CHECKSUM' };
    return { ok: true, address: addr };
  }
  if (!ERC20_RE.test(addr)) return { ok: false, error: 'BAD_FORMAT' };
  return { ok: true, address: addr };
}
