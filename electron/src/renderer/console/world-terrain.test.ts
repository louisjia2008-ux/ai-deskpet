import { expect, test } from 'vitest';
import { decodeSurface, SIDE } from './world-terrain';

const run = (...bytes: number[]) => Buffer.from(bytes).toString('base64');
const head = run(...Array(25).fill([255, 1, 128]).flat());

test('decodes exactly 81 rows of 81 material and height pairs, including runs across row boundaries', () => {
  const cells = decodeSurface(head + run(186, 10, 130))!;
  expect(cells).toHaveLength(SIDE * SIDE);
  expect(cells[6374]).toBe(0x0180);
  expect(cells[6375]).toBe(0x0a82);
  expect(cells.at(-1)).toBe(0x0a82);
  expect(decodeSurface(run(1, 24, 255).repeat(SIDE * SIDE))?.at(-1)).toBe(0x18ff);
});

test('rejects truncated, empty, corrupt, oversized and unknown runs without rendering partial data', () => {
  for (const invalid of ['', '!!!!', 'A', head, head + run(0, 0, 0, 186, 0, 0),
    head + run(187, 0, 0), head + run(186, 33, 0), 'AAAA'.repeat(SIDE * SIDE + 1)]) {
    expect(decodeSurface(invalid)).toBeNull();
  }
});
