// @vitest-environment node
import { expect, test } from 'vitest';
import { freshMemory, lifeMemorySchema } from '../../memory';
import { nextPassage, recordMine, returnFromMine } from '../../mining';
import type { Pos } from '../../protocol';
import type { BrainInput } from '../common';
import { context } from '../context';
import { decide } from '../search';
import { estimate } from './estimate';
import { ledger } from './ledger';
import { methods } from './methods';
import { veto } from './shield';

function ready(): BrainInput {
  const memory = freshMemory('world');
  memory.home = { ...memory.home, builtAt: 'today', chest: [2, 64, 1], inside: [1, 64, 1], bed: [0, 64, 1],
    craftingTable: [1, 64, 2], furnace: [2, 64, 2] };
  return { memory, now: 500, request: null, ownerFresh: false, obs: {
    present: true, health: 20, food: 20, at: [1, 64, 1], bed: [0, 64, 1], freeSlots: 10, pickUses: 120, ironChestplate: true,
    inventory: { 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1, 'minecraft:iron_chestplate': 1, 'minecraft:water_bucket': 1,
      'minecraft:iron_sword': 1, 'minecraft:torch': 12, 'minecraft:bread': 9, 'minecraft:stick': 3 },
    time: { tick: 1000, day: 3, timeOfDay: 1000, raining: false, thundering: false },
  } };
}

const needs = (input: BrainInput) => ledger(context(input));
function options(input: BrainInput, id = 'diamond') {
  const n = needs(input).find(n => n.id === id);
  return n ? methods(context(input), n) : [];
}

test('the diamond goal requires a usable pick, a shield, water and an actually worn chestplate', () => {
  for (const item of ['iron_pickaxe', 'shield', 'water_bucket', 'iron_chestplate']) {
    const input = ready();
    delete input.obs.inventory!['minecraft:' + item];
    expect(needs(input).map(n => n.id)).not.toContain('diamond');
  }
  const input = ready();
  input.obs.ironChestplate = false;
  expect(needs(input).map(n => n.id)).not.toContain('diamond');
  delete input.obs.ironChestplate;
  expect(needs(input).map(n => n.id)).not.toContain('diamond');
  input.obs.ironChestplate = true;
  expect(needs(input).find(n => n.id === 'diamond')).toMatchObject({ tier: 3, missing: 3, urgency: 1 });
  expect(options(input)[0]?.action.call).toMatchObject({ skill: 'prospect_iron', args: { deep: true, count: 3 } });
});

test('a parallel armour recipe competes with mining, and the first three gems stay reserved for a pick', () => {
  const input = ready(), inv = input.obs.inventory!;
  inv['minecraft:iron_ingot'] = 5;
  inv['minecraft:diamond'] = 2;
  const craft = options(input, 'gear')[0]!, dig = options(input)[0]!;
  expect(craft.action.call.args?.item).toBe('minecraft:iron_helmet');
  expect(dig.action.call).toMatchObject({ skill: 'prospect_iron', args: { count: 1, deep: true } });
  expect(dig.need).toMatchObject({ missing: 1, urgency: 1 });
  expect(dig.units).toBe(1);
  expect(estimate(context(input), craft).utility).toBeGreaterThan(estimate(context(input), dig).utility);
  inv['minecraft:diamond'] = 3;
  expect(options(input)[0]?.action.call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:diamond_pickaxe' } });
  inv['minecraft:diamond_pickaxe'] = 1;
  inv['minecraft:diamond'] = 2;
  expect(options(input)[0]?.action.call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:diamond_sword' } });
  inv['minecraft:diamond_sword'] = 1;
  expect(options(input)).toHaveLength(0);
});

function stairs(n: number): Pos[] {
  const trail: Pos[] = [[12, 64, 1]];
  let dx = 1, dz = 0;
  for (let i = 0; i < n; i++) {
    if (i && i % 8 === 0) [dx, dz] = [-dz, dx];
    const [x, y, z] = trail.at(-1)!;
    trail.push([x + dx, Math.max(-58, y - 1), z + dz]);
  }
  return trail;
}

test('alternating shifts keep both faces, share the daily cap and price the entire return journey', () => {
  const input = ready(), value = input.memory;
  const iron = { home: value.home.bed, trail: stairs(48), steps: 12, raw: 1, dug: 36, lamps: 2, why: 'shift', returned: true };
  recordMine(value, iron, 2, true, false);
  expect(options(input)[0]?.action.call.args?.trail).toEqual(iron.trail);
  const deep = { ...iron, trail: stairs(104), deep: true, diamonds: 2 };
  recordMine(value, { ...deep, returned: false }, 2, false, false);
  expect(returnFromMine(value, { ...input.obs, at: deep.trail.at(-1) }, () => false)?.call.args)
    .toMatchObject({ deep: true, returning: true, trail: deep.trail });
  recordMine(value, deep, 2, true, false);
  expect(nextPassage(value.mine!)?.trail).toEqual(iron.trail);
  recordMine(value, iron, 3, true, false);
  input.memory = lifeMemorySchema.parse(JSON.parse(JSON.stringify(value)));
  const shift = options(input)[0]!;
  expect(shift.action.call.args?.trail).toEqual(deep.trail);
  expect(shift.trip.outward).toBeGreaterThan(140);
  expect(input.memory.mine).toMatchObject({ trips: 3, today: 1, found: 3, diamonds: 2 });
  expect(veto(context(input), shift.action)).toBeNull();
  input.obs.time.timeOfDay = 6300;
  expect(options(input)).toHaveLength(0);
  input.obs.time.timeOfDay = 1000;
  recordMine(input.memory, deep, 3, true, false);
  expect(options(input)).toHaveLength(0);
  expect(options(input, 'iron').some(m => m.action.call.skill === 'prospect_iron')).toBe(false);
});

test('packs a working stone pick to keep the iron one for the deep ores', () => {
  const input = ready();
  input.obs.inventory!['minecraft:cobblestone'] = 6;
  input.obs.workPickUses = 0;
  expect(options(input)[0]?.action.call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:stone_pickaxe' } });
  input.obs.workPickUses = 82;
  expect(options(input)[0]?.action.call).toMatchObject({ skill: 'prospect_iron', args: { keepIron: true, deep: true } });
});

test('after a local miss she can look for a lower bank, allowing time to walk back', () => {
  const input = ready(), inv = input.obs.inventory!;
  delete inv['minecraft:water_bucket'];
  inv['minecraft:bucket'] = 1;
  input.memory.blocked.fill_bucket = { count: 1, until: 100 };
  const water = options(input, 'gear')[0]!;
  expect(water.action.call).toMatchObject({ skill: 'fill_bucket', args: { findShore: true } });
  expect(water.trip.outward).toBeGreaterThanOrEqual(56);
  input.obs.time.timeOfDay = 11000;
  expect(veto(context(input), water.action)).toBe('来不及安全回家');
});

test('a well supplied morning survives the full decision, including the last flight and the workbench', () => {
  const input = ready(), { memory, obs } = input;
  memory.farm = { centre: [10, 64, 0], tendedDay: 3, lastHarvest: 2, growing: 12 };
  memory.pantry = { at: memory.home.chest!, bread: 12 };
  memory.ironSearchDay = obs.time.day;
  Object.assign(obs.inventory!, { 'minecraft:oak_log': 16, 'minecraft:iron_helmet': 1, 'minecraft:iron_boots': 1,
    'minecraft:iron_leggings': 1, 'minecraft:iron_ingot': 14 });
  const last = { home: memory.home.bed, trail: stairs(120), steps: 9, raw: 1, dug: 27, lamps: 2, why: 'shift',
    returned: true, deep: true, diamonds: 0 };
  recordMine(memory, last, 2, true, false);
  expect(decide(input).call).toMatchObject({ skill: 'prospect_iron', args: { deep: true, trail: last.trail } });
  expect(decide({ ...input, ownerFresh: true }).call.args?.deep).toBeUndefined();
  const spent = { ...obs, spentPicks: { 'minecraft:iron_pickaxe': 1 } };
  expect(decide({ ...input, obs: spent }).call.args?.deep).toBeUndefined();
  expect(obs.inventory!['minecraft:iron_pickaxe']).toBe(1);
  obs.inventory!['minecraft:diamond'] = 2;
  expect(decide(input).call).toMatchObject({ skill: 'prospect_iron', args: { deep: true, count: 1 } });
  obs.inventory!['minecraft:diamond'] = 3;
  expect(decide(input).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:diamond_pickaxe' } });
});
