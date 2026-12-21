// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { savedHutCount } from '../support/minecraft-her-life-evidence';

describe('server hut evidence', () => {
  it('reads old bounds and new garden receipts without counting the bins as extra houses', () => {
    const data = Buffer.alloc(40);
    data.writeInt32BE(1);
    expect(savedHutCount(data.subarray(0, 28))).toBe(1);
    expect(savedHutCount(data.subarray(0, 32))).toBe(1);
    data.writeInt32BE(1, 28);
    data.writeBigInt64BE(1234567n, 32);
    expect(savedHutCount(data)).toBe(1);
    for (const size of [0, 3, 27, 29, 31, 32, 39])
      expect(() => savedHutCount(data.subarray(0, size))).toThrow();
    for (const invalid of [-1, 0, 2, 9]) {
      data.writeInt32BE(invalid, 28);
      expect(() => savedHutCount(data)).toThrow();
    }
  });
});
