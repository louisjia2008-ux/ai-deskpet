// @vitest-environment node
import { expect, test } from 'vitest';
import { freshMemory } from '../../memory';
import type { BrainInput } from '../common';
import { context } from '../context';
import { estimate } from './estimate';
import { ledger } from './ledger';
import { methods } from './methods';
import { plan } from './planner';
import { P } from './priors';

function ready(): BrainInput {
  const memory = freshMemory('world');
  memory.home = { ...memory.home, builtAt: 'today', inside: [0, 65, 2], origin: [0, 64, 0], facing: 'north',
    chest: [1, 65, 2], craftingTable: [1, 65, 3], furnace: [1, 65, 1] };
  memory.farm = { centre: [10, 64, 0], tendedDay: 3, lastHarvest: 2, growing: 9 };
  memory.explore = { yaw: 90, trips: 1 };
  return { now: 300, memory, request: null, ownerFresh: false, obs: { present: true, at: [0, 65, 2], health: 20, food: 20,
    threats: [], dimension: 'minecraft:overworld', time: { tick: 49_000, day: 3, timeOfDay: 1000, raining: false, thundering: false },
    inventory: { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 3, 'minecraft:oak_log': 16 },
    freeSlots: 20, fibres: { sheep: false, loose: false, spider: false } } };
}

test('chooses a genuine pasture outing over staying home with no flock in the local survey', () => {
  const input = ready();
  const original = structuredClone(input);
  expect(plan(context(input))).toMatchObject({ call: { skill: 'explore', args: { seekPasture: true } } });
  expect(input).toEqual(original);
});

test('does not gate development on the unsolved bed, and returns null if everything is on cooldown', () => {
  const input = ready();
  input.memory.blocked.explore = { until: input.now + 1, count: 2 };
  expect(plan(context(input))).toBeNull();
  input.memory.places.push({ kind: 'village', at: [23, 65, 3], madeAt: 'today', visited: false });
  expect(plan(context(input))?.key).toBe('visit:0');
});

test('a veto on the best scoring destination leaves the next safe one available', () => {
  const input = ready();
  input.memory.home.bed = [-1, 65, 2];
  input.obs.food = 10;
  input.memory.places.push({ kind: 'village', at: [18, 65, 2], madeAt: 'today', visited: false }, { kind: 'igloo', at: [-22, 65, 1], madeAt: 'today', visited: false });
  expect(plan(context(input))?.key).toBe('visit:0');
  input.obs.threats = [{ type: 'minecraft:zombie', at: [18, 65, 3], distance: 18 }];
  expect(plan(context(input))?.key).toBe('visit:1');
});

test('compares several real bed methods and keeps each method tied to its own materials and route', () => {
  const input = ready();
  input.obs.inventory = { ...input.obs.inventory, 'minecraft:white_wool': 2, 'minecraft:gray_wool': 1 };
  input.obs.fibres = { sheep: true, spider: false, loose: true };
  const c = context(input);
  const options = methods(c, ledger(c).find(n => n.id === 'bed')!);
  expect(options.map(m => m.action.key)).toEqual(expect.arrayContaining(['hunt:sheep', 'mine:dye', 'wool:collect']));
  expect(options.find(m => m.action.key === 'mine:dye')?.trip.outward).toBe(16);
  expect(options.find(m => m.action.key === 'wool:collect')?.trip.outward).toBe(8);
});

test('preserves the shell before spending the last planks, but can still make a pick when building is blocked', () => {
  const input = ready();
  input.memory.home = { ...freshMemory('world').home, craftingTable: [0, 65, 3] };
  input.obs.inventory = { 'minecraft:oak_planks': 64, 'minecraft:oak_log': 4, 'minecraft:stick': 2,
    'minecraft:oak_door': 1, 'minecraft:white_bed': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1, 'minecraft:bread': 3 };
  expect(plan(context(input))?.key).toBe('build_hut');
  input.memory.blocked.build_hut = { count: 1, until: input.now + 500 };
  expect(plan(context(input))?.key).toBe('craft:minecraft:wooden_pickaxe');
  input.memory.blocked = {};
  input.memory.home.estimate = { day: 3, tick: 48_500, blocks: 55, site: [0, 65, 2] };
  expect(plan(context(input))?.key).toBe('craft:minecraft:wooden_pickaxe');
  input.obs.time.tick += 6000;
  expect(plan(context(input))?.key).toBe('build_hut');
});

test('a single loaf closes less of the bread gap than a complete batch', () => {
  const input = ready();
  const bake = (wheat: number) => {
    input.obs.inventory = { ...input.obs.inventory, 'minecraft:wheat': wheat };
    const c = context(input);
    const step = methods(c, ledger(c).find(n => n.id === 'bake')!)[0]!;
    expect(step.action.key).toBe('craft:minecraft:bread');
    return estimate(c, step);
  };
  expect(bake(3).gain * 3).toBeCloseTo(bake(9).gain);
  expect(bake(18).gain).toBe(bake(9).gain);
});

test('a local miss permits approaching a fresh distant sighting, without starting another blind search', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.obs.inventory = {};
  const seen = { type: 'minecraft:pig' as const, at: [54, 65, 2] as [number, number, number], count: 1, tick: 48_900 };
  input.memory.sightings = [seen];
  for (const key of ['chop_tree', 'explore', 'hunt:food']) input.memory.blocked[key] = { count: 3, until: input.now + 3000 };
  const choose = () => plan(context(input));
  expect(choose()).toMatchObject({ key: 'goto:sighting:minecraft:pig', call: { skill: 'go_to' } });
  expect(input.memory.blocked['hunt:food']?.count).toBe(3);
  seen.at[0] = 10;
  expect(choose()).toBeNull();
  seen.at[0] = 54;
  input.obs.time.tick += 24_000;
  expect(choose()).toBeNull();
  input.obs.time.tick -= 24_000;
  input.ownerFresh = true;
  expect(choose()).toBeNull();
  input.ownerFresh = false;
  input.obs.health = 12;
  expect(choose()).toBeNull();
});

test('the same route can scout two shortages, and each preparation stage is charged only once', () => {
  const input = ready();
  input.obs.inventory = { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 3 };
  const c = context(input);
  const step = methods(c, ledger(c).find(n => n.id === 'stone')!)[0]!;
  const first = estimate(c, step);
  expect(first.gain).toBe(estimate(c, { ...step, materials: { cobblestone: 3 } }).gain);
  const scout = (seekPasture: boolean) => estimate(c, {
    ...step, action: { ...step.action, call: { skill: 'explore', args: { seekPasture, seekStone: true } } },
  });
  expect(scout(false).gain).toBeLessThan(first.gain);
  expect(scout(true).gain).toBeCloseTo(2 * scout(false).gain);
});

test('a failed local tree search can still justify a daylight forest trip for both shelter and tools', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.obs.inventory = {};
  input.memory.blocked.chop_tree = { count: 1, until: input.now + 5000 };
  input.memory.blocked.explore = { count: 2, until: input.now - 1 };
  input.memory.blocked['hunt:food'] = { count: 1, until: input.now + 5000 };
  expect(plan(context(input))?.call.args).toMatchObject({ seekTrees: true });
  input.obs.time.timeOfDay = 10_500;
  expect(plan(context(input))).toBeNull();
});

test('an empty start alternates the real forest leg after a miss, without bypassing cooldown or safety', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.memory.explore = { yaw: 90, trips: 0 };
  input.obs.inventory = {};
  const { blocked } = input.memory;
  for (const key of ['chop_tree', 'hunt:food']) blocked[key] = { count: 1, until: input.now + 5000 };
  const choose = () => plan(context(input));
  const far = choose();
  expect(far?.call.args).toMatchObject({ distance: 96, yaw: 90, seekTrees: true });
  blocked.explore = { count: 1, until: input.now + 1 };
  expect(choose()).toBeNull();
  blocked.explore.until = input.now - 1;
  expect(choose()?.call.args).toMatchObject({ distance: P.local, yaw: 90, seekTrees: true });
  input.obs.time.thundering = true;
  expect(choose()).toBeNull();
  input.obs.time.thundering = false;
  input.obs.threats = [{ type: 'minecraft:zombie', distance: P.local, at: [-P.local, 65, 2] }];
  expect(choose()).toBeNull();
  input.obs.threats = [];
  blocked.explore.count++;
  expect(choose()?.call.args).toEqual(far?.call.args);
  blocked.explore.count++;
  expect(choose()?.call.args).toMatchObject({ distance: P.local, yaw: (90 + P.turn) % 360 });
  blocked.explore = { count: 1, until: input.now - P.recent };
  expect(choose()?.call.args).toEqual(far?.call.args);
});

test('after losing access to wood and food, approach an animal still visible without repeating a cooled hunt', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.obs.inventory = {};
  const seen = { type: 'minecraft:sheep' as const, at: [26, 65, 2] as [number, number, number], count: 2 };
  input.memory.sightings = [{ ...seen, tick: input.obs.time.tick }];
  for (const key of ['chop_tree', 'explore', 'hunt:food']) input.memory.blocked[key] = { count: 1, until: input.now + 3000 };
  expect(plan(context(input))).toBeNull();
  input.obs.sightings = [seen];
  const step = plan(context(input));
  expect(step).toMatchObject({ key: 'goto:sighting:minecraft:sheep', call: { skill: 'go_to', args: { pasture: true } } });
  input.memory.blocked[step!.key] = { count: 1, until: input.now + 2000 };
  expect(plan(context(input))).toBeNull();
});

test('a late short food search sends the smaller radius to the actual skill', () => {
  const input = ready();
  input.obs.inventory = {};
  input.obs.time.timeOfDay = 10_500;
  const c = context(input), food = ledger(c).find(n => n.id === 'food')!;
  const step = methods(c, food).find(m => m.action.key === 'hunt:food')!;
  expect(step.action.call.args?.radius).toBe(8);
  expect(step.trip.outward).toBe(8);
});

test('an entire prepared shift targets the requested ore, discounted until smelting', () => {
  const input = ready();
  input.memory.home.bed = [-1, 65, 2];
  input.memory.ironSearchDay = input.obs.time.day;
  input.obs.pickUses = 100;
  input.obs.inventory = { ...input.obs.inventory, 'minecraft:bread': 12, 'minecraft:torch': 12 };
  const c = context(input), need = ledger(c).find(n => n.id === 'iron')!;
  const shift = methods(c, need).find(m => m.action.key === 'iron:shift')!;
  expect(shift.action.call.args?.count).toBe(need.missing);
  expect(shift.units).toBe(need.missing);
  expect(estimate(c, shift).gain).toBeCloseTo(P.partial / Math.sqrt(need.tier));
  expect(estimate(c, shift).utility).toBeGreaterThan(0);
  // With her own iron gear made, the rest goes to the hopper line.
  Object.assign(input.obs.inventory, { 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1, 'minecraft:iron_chestplate': 1, 'minecraft:iron_helmet': 1, 'minecraft:iron_leggings': 1, 'minecraft:iron_boots': 1, 'minecraft:water_bucket': 1 });
  input.obs.inventory['minecraft:iron_ingot'] = P.iron - 1;
  const last = ledger(c).find(n => n.id === 'iron')!;
  expect(methods(c, last).find(m => m.action.key === 'iron:shift')?.units).toBe(1);
});

test('an empty larder justifies cooking a small inedible batch while there is fuel', () => {
  const input = ready();
  const inv = input.obs.inventory!;
  delete inv['minecraft:bread'];
  const choose = () => plan(context(input));
  for (const pieces of [1, 2]) {
    inv['minecraft:chicken'] = pieces;
    expect(choose()).toMatchObject({ call: { skill: 'smelt', args: { count: pieces, items: ['minecraft:chicken'] } } });
  }
  inv['minecraft:bread'] = 1;
  expect(ledger(context(input)).some(n => n.id === 'cook')).toBe(false);
  delete inv['minecraft:bread'];
  delete inv['minecraft:oak_log'];
  expect(choose()?.call.skill).not.toBe('smelt');
});

test('a blocked table for optional furniture need not strand a complete shell overnight', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.memory.explore = { trips: 4, yaw: 0 };
  input.memory.blocked.place = { count: 1, until: input.now + 1000 };
  const inv = { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 3, 'minecraft:crafting_table': 1,
    'minecraft:stick': 4, 'minecraft:oak_log': 3 };
  input.obs.inventory = inv;
  const choose = () => plan(context(input))?.key;
  expect(choose()).toBe('build_hut');
  input.request = { kind: 'home', nearOwner: true, anchor: null };
  expect(choose()).not.toBe('build_hut');
  input.request = null;
  inv['minecraft:oak_planks']--;
  expect(choose()).not.toBe('build_hut');
  inv['minecraft:oak_planks']++;
  inv['minecraft:oak_door'] = 0;
  expect(choose()).not.toBe('build_hut');
  inv['minecraft:oak_door'] = 1;
  input.memory.blocked.build_hut = { count: 1, until: input.now + 1000 };
  expect(choose()).not.toBe('build_hut');
});

test('the chest can wait for a roof when its boards would consume the building reserve', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.memory.explore = { trips: 4, yaw: 90 };
  input.memory.home.craftingTable = [0, 65, 3];
  const inv = { 'minecraft:oak_planks': 66, 'minecraft:oak_log': 1, 'minecraft:oak_door': 3,
    'minecraft:crafting_table': 0, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 3 };
  input.obs.inventory = inv;
  const pick = () => plan(context(input))?.key;
  expect(pick()).toBe('craft:minecraft:crafting_table');
  input.request = { kind: 'home', anchor: null, nearOwner: true };
  expect(pick()).toBe('craft:minecraft:chest');
  input.request = null;
  inv['minecraft:crafting_table'] = 1;
  input.memory.home.craftingTable = null;
  expect(pick()).toBe('build_hut');
  input.memory.home.craftingTable = [0, 65, 3];
  inv['minecraft:oak_log'] = 0;
  expect(pick()).toBe('build_hut');
  input.memory.home.estimate = { day: 3, tick: 48_500, blocks: 58, site: [0, 65, 2] };
  expect(pick()).toBe('craft:minecraft:chest');
  input.memory.home.estimate.blocks++;
  expect(pick()).toBe('build_hut');
  input.memory.blocked.build_hut = { count: 1, until: input.now + 5000 };
  expect(pick()).not.toBe('build_hut');
  input.memory.blocked = {};
  input.memory.home.origin = [0, 64, 0];
  input.memory.home.facing = 'north';
  expect(plan(context(input))?.call.args).toMatchObject({ x: 0, y: 64, z: 0, facing: 'north' });
});

test('a stalled start can prepare the first seeds from a visible safe patch before building', () => {
  const input = ready();
  input.memory = freshMemory('world');
  input.obs.inventory = {};
  const grass: [number, number, number] = [16, 65, 3];
  input.obs.forage = { seeds: true, grass };
  const choose = () => plan(context(input));
  expect(choose()?.key).toBe('chop_tree');
  for (const key of ['chop_tree', 'explore', 'hunt:food']) input.memory.blocked[key] = { count: 2, until: input.now + 2000 };
  expect(choose()?.key).toBe('mine:grass');
  input.ownerFresh = true;
  expect(choose()).toBeNull();
  input.ownerFresh = false;
  input.memory.pastures = { day: 3, legs: 0, empty: [], hazards: [{ at: grass, tick: input.obs.time.tick }] };
  expect(choose()).toBeNull();
  input.obs.forage = { seeds: true };
  delete input.memory.pastures;
  expect(choose()).toBeNull();
  input.obs.forage.grass = grass;
  input.memory.blocked['mine:grass'] = { count: 1, until: input.now + 1000 };
  expect(choose()).toBeNull();
});

test('searches for trees instead of another flock when only bed boards are missing', () => {
  const input = ready();
  delete input.obs.inventory!['minecraft:oak_log'];
  input.obs.inventory!['minecraft:white_wool'] = 3;
  input.memory.blocked.chop_tree = { count: 2, until: input.now + 1 };
  const action = plan(context(input));
  expect(action?.call).toMatchObject({ skill: 'explore', args: { seekTrees: true } });
  expect(action?.call.args?.seekPasture).toBeUndefined();
});
