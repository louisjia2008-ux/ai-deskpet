// @vitest-environment node
import { expect, test } from 'vitest';
import { development, developmentTable, developmentTotals } from './mc-life-development.mjs';

const chest = [3, 6, 9];
const initial = {
  tick: 50, worldId: 'world', stats: { nights: 0, built: 0 }, farm: null,
  home: { bed: null, builtAt: null, chest: null, furnace: null },
};
const snapshot = {
  worldId: 'world', tick: 144_211, stats: { nights: 7, built: 1 },
  home: { bed: [1, 2, 3], campBed: true, chest, furnace: null }, farm: { centre: [4, 5, 6], growing: 0 },
  inventory: { 'minecraft:stone_pickaxe': 1, 'minecraft:iron_ingot': 8 }, edible: 5, pantry: { at: chest, bread: 4 },
};
const before = { seed: 'demo', days: 6, end: snapshot, idleShare: 0.42 };
const end = { ...snapshot, tick: 288_211, home: { ...snapshot.home, campBed: false, furnace: [4, 5, 6] },
  stats: { nights: 15, built: 1 }, inventory: { 'minecraft:stone_sword': 1, 'minecraft:iron_axe': 1 } };
const report = { seed: 'demo', days: 12, tickRate: 260, ticks: end.tick, end, restart: { before: snapshot }, idleShare: 0.59 };
const done = (skill, facts, progress = true) => ({ event: { type: 'done', skill, outcome: { ok: true, progress, facts } } });

test('samples elapsed days without borrowing later furniture, inventory or restart totals', () => {
  const entries = [
    { initial }, done('build_hut', { bed: [1, 2, 3], hasBed: false, hasChest: true, chest, hasFurnace: false }),
    done('farm', { sown: 5, growing: 3 }), done('sleep', {}, false), done('sleep', { bed: [4, 5, 6] }),
    { state: { tick: 71_020, day: 5, edible: 3, inventory: { 'minecraft:wooden_hoe': 1 } } },
    done('build_hut', { hasBed: true, hasChest: true, chest, hasFurnace: true }),
    { state: { tick: 73_001, edible: 10, inventory: {} } },
  ];
  const [a, b, c] = development(entries, report, before);
  expect(a).toMatchObject({ day: 3, tick: 71_020, bed: false, hut: true, field: true, growing: 3, furnace: false,
    nights: 1, chest: true, carried: 3, foodDays: '无数据', tool: 'wooden', idleShare: '无数据' });
  expect(b).toMatchObject({ day: 6, bed: false, growing: 0, foodDays: 3, tool: 'stone', nights: 7, idleShare: 0.42 });
  expect(c).toMatchObject({ day: 12, bed: true, furnace: true, tool: 'iron', nights: 15, idleShare: 0.59 });
});

test('missing evidence, mismatched chests and short runs stay unknown in both formats', () => {
  const empty = development([], null);
  const data = development([], { ...report, end: { ...end, pantry: { at: [0, 0, 0], bread: 5 } } }, { ...before, seed: 'other' });
  expect(data[1].idleShare).toBe('无数据');
  expect(data[2].foodDays).toBe('无数据');
  const runs = [{ name: 'short', development: empty }, { name: 'full', development: data }];
  const totals = developmentTotals(runs);
  expect(totals[0]).toMatchObject({ hut: '无数据', samples: { hut: 0 } });
  expect(totals[2]).toMatchObject({ bed: 1, samples: { bed: 1, foodDays: 0 }, tool: { iron: 1, wooden: 0 } });
  expect(developmentTable(totals, runs).join('\n')).toContain('无数据');
});

test('only fills missing final fields from the matching world, never a different day', () => {
  const final = { ...end };
  delete final.pantry;
  const run = { ...report, end: final, restart: undefined };
  const memory = { worldId: 'world', pantry: { at: chest, bread: 1 } };
  const data = development([], run, null, memory);
  expect(data[1].foodDays).toBe('无数据');
  expect(data[2].foodDays).toBe(2);
  expect(development([], run, null, { ...memory, worldId: 'elsewhere' })[2].foodDays).toBe('无数据');
});
