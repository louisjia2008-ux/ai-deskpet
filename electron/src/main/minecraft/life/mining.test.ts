// @vitest-environment node
import { expect, test } from 'vitest';
import { freshMemory, lifeMemorySchema } from './memory';
import { forkLinks, nextPassage, recordMine, SHIFTS } from './mining';

const report = (raw: number) => ({ home: [0, 64, 0], trail: [[3, 64, 0], [4, 63, 0]], steps: 1, dug: 3, lamps: 1, raw,
  why: 'shift', returned: true });

test('counts finished shifts per day so a second one can follow a short morning shift', () => {
  const memory = freshMemory('w');
  memory.home.bed = [0, 64, 0];
  recordMine(memory, { ...report(0), returned: false }, 3, false, false);
  expect(memory.mine?.today).toBe(0);
  recordMine(memory, report(1), 3, true, false);
  expect(memory.mine).toMatchObject({ day: 3, today: 1, trips: 1, found: 1 });
  recordMine(memory, report(2), 3, true, false);
  expect(memory.mine).toMatchObject({ today: SHIFTS, trips: 2, found: 3 });
  recordMine(memory, report(0), 4, true, false);
  expect(memory.mine).toMatchObject({ day: 4, today: 1 });
});

test('two early, empty-handed turn-backs count as one shift, so a real shift can still follow', () => {
  const memory = freshMemory('w');
  memory.home.bed = [0, 64, 0];
  const early = { ...report(0), why: 'unsafe' };
  recordMine(memory, early, 3, true, false);
  recordMine(memory, early, 3, true, false);
  expect(memory.mine).toMatchObject({ today: 2, barren: 2 });
  expect(memory.mine!.today! - memory.mine!.barren! / 2).toBeLessThan(SHIFTS);
  recordMine(memory, { ...report(0), why: 'shift' }, 3, true, false);
  expect(memory.mine).toMatchObject({ today: 3, barren: 2 });
  recordMine(memory, { ...report(0), why: 'unsafe', steps: 1, raw: 1 }, 4, true, false);
  expect(memory.mine).toMatchObject({ day: 4, today: 1, barren: 0 });
  expect(lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory))).mine).toMatchObject({ barren: 0 });
});

test('an old save without the counter treats its last day as already worked', () => {
  const memory = freshMemory('w');
  memory.home.bed = [0, 64, 0];
  recordMine(memory, report(1), 5, true, false);
  delete memory.mine!.today;
  recordMine(memory, { ...report(0), returned: false }, 5, false, false);
  expect(memory.mine?.today).toBe(1);
});

test('four dead ends survive a restart and lead to a separate fifth flight, without resetting totals', () => {
  const memory = freshMemory('w');
  memory.home.bed = [0, 64, 0];
  const mouths = [[12, 64, 0], [0, 64, 12], [-12, 64, 0], [0, 64, -12]];
  for (const [i, p] of mouths.entries()) {
    const sample = { ...report(2), trail: [p, [p[0]! + 1, 63, p[2]]], why: 'unsafe' };
    recordMine(memory, sample, i, false, false);
    recordMine(memory, sample, i, true, false);
  }
  const saved = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
  expect(saved.mine).toMatchObject({ rotation: 4, trips: 4, found: 8 });
  expect(nextPassage(saved.mine!)).toMatchObject({ trail: [], avoid: mouths });
  expect(nextPassage(saved.mine!, false)).toBeNull();
  recordMine(saved, { ...report(1), trail: [[12, 64, 12], [13, 63, 12]] }, 5, true, false);
  expect(saved.mine).toMatchObject({ trips: 5, found: 9, today: 1 });
  expect(nextPassage(saved.mine!)).toMatchObject({ trail: [[12, 64, 12], [13, 63, 12]] });
});

test('a branch checkpoint retains just the walked side entrances even when the old tail leaves the report', () => {
  const memory = freshMemory('w');
  memory.home.bed = [0, 64, 0];
  const trail = Array.from({ length: 14 }, (_, i) => [12 + i, 64 - i, 0]);
  recordMine(memory, { ...report(2), trail }, 1, true, false);
  const split = { ...report(0), branch: true, junction: trail[6], trail: trail.slice(0, 7), returned: false, steps: 0, why: 'working' };
  recordMine(memory, split, 2, false, false);
  const branch = [...split.trail, [18, 57, 1], [18, 56, 2]];
  recordMine(memory, { ...split, trail: branch, steps: 2, returned: true, why: 'shift' }, 2, true, false);
  const mine = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory))).mine!;
  expect(mine.links).toEqual([[trail[6], trail[7]], [trail[6], branch[7]]]);
  expect(forkLinks(mine, mine.last.trail)).toEqual([[6, 1, -1, 0]]);
  expect(forkLinks(mine, mine.last.trail.slice(0, 6))).toEqual([]);
  expect(mine.branches).toBe(1);
});
