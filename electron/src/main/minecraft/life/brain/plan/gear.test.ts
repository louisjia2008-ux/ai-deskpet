// @vitest-environment node
import { expect, test } from 'vitest';
import type { PlanContext } from '../../items';
import { freshMemory } from '../../memory';
import type { BrainInput } from '../common';
import { context } from '../context';
import { gearIngots, gearStep, IRON_GEAR, nextGear } from './gear';
import { ledger } from './ledger';
import { methods } from './methods';

const ctx = (tableNearby: boolean): PlanContext => ({ tableNearby, canPlaceTable: true, blocked: () => false } as unknown as PlanContext);

test('climbs the iron ladder in order and counts worn or better pieces as owned', () => {
  expect(nextGear({})?.id).toBe('minecraft:iron_sword');
  expect(gearIngots({})).toBe(33);
  const kit = { 'minecraft:iron_sword': 1, 'minecraft:diamond_pickaxe': 1, 'minecraft:iron_chestplate': 1 };
  expect(nextGear(kit)?.id).toBe('minecraft:shield');
  expect(nextGear({ ...kit, 'minecraft:shield': 1 })?.id).toBe('minecraft:bucket');
  expect(nextGear({ ...kit, 'minecraft:shield': 1, 'minecraft:water_bucket': 1 })?.id).toBe('minecraft:iron_helmet');
  expect(gearIngots(kit)).toBe(1 + 3 + 5 + 7 + 4);
  expect(nextGear(Object.fromEntries(IRON_GEAR.map(g => [g.id, 1])))).toBeUndefined();
});

test('a shield needs planks before it can be made', () => {
  const swordDone = { 'minecraft:iron_sword': 1, 'minecraft:iron_ingot': 1 };
  expect(gearStep({ ...swordDone, 'minecraft:oak_planks': 6 }, ctx(true)))
    .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:shield', count: 1 } } });
  expect(gearStep({ ...swordDone, 'minecraft:oak_log': 2 }, ctx(true)))
    .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:oak_planks' } } });
});

test('crafts only with enough ingots at a table, making sticks first', () => {
  expect(gearStep({ 'minecraft:iron_ingot': 1 }, ctx(true))).toBeNull();
  expect(gearStep({ 'minecraft:iron_ingot': 2, 'minecraft:stick': 1 }, ctx(false))).toBeNull();
  expect(gearStep({ 'minecraft:iron_ingot': 2, 'minecraft:stick': 1 }, ctx(true)))
    .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:iron_sword', count: 1 } } });
  expect(gearStep({ 'minecraft:iron_ingot': 2, 'minecraft:oak_planks': 4 }, ctx(true)))
    .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:stick' } } });
});

function settled(inventory: Record<string, number>): BrainInput {
  const memory = freshMemory('world');
  memory.home = { ...memory.home, builtAt: 'today', chest: [2, 64, 1], inside: [1, 64, 1], bed: [0, 64, 1],
    craftingTable: [1, 64, 2], furnace: [2, 64, 2] };
  return { memory, now: 500, request: null, ownerFresh: false, obs: {
    present: true, health: 20, food: 20, at: [1, 64, 1], bed: [0, 64, 1], inventory,
    time: { tick: 1000, day: 1, timeOfDay: 1000, raining: false, thundering: false },
  } };
}

test('a craftable piece is a tier-3 need with a crafting method; short iron feeds the iron need instead', () => {
  const ready = context(settled({ 'minecraft:iron_ingot': 3, 'minecraft:stick': 2, 'minecraft:stone_sword': 1, 'minecraft:stone_pickaxe': 1 }));
  const gear = ledger(ready).find(n => n.id === 'gear');
  expect(gear).toMatchObject({ tier: 3, why: '想要一件铁剑' });
  expect(methods(ready, gear!).map(m => m.action.call)).toContainEqual(
    expect.objectContaining({ skill: 'craft', args: expect.objectContaining({ item: 'minecraft:iron_sword' }) }));
  const short = context(settled({ 'minecraft:iron_ingot': 1, 'minecraft:stone_sword': 1, 'minecraft:stone_pickaxe': 1 }));
  expect(ledger(short).map(n => n.id)).not.toContain('gear');
  expect(ledger(short).find(n => n.id === 'iron')).toMatchObject({ missing: 15, why: '攒铁做装备' });
});

test('once the gear is covered the remaining iron goes back to the hopper line', () => {
  const kit = Object.fromEntries(IRON_GEAR.map(g => [g.id, 1]));
  const done = context(settled({ ...kit, 'minecraft:iron_ingot': 4 }));
  expect(ledger(done).find(n => n.id === 'iron')).toMatchObject({ missing: 11, why: '给下矿和做漏斗备料' });
  const saving = context(settled({ 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1,
    'minecraft:iron_chestplate': 1, 'minecraft:iron_helmet': 1, 'minecraft:iron_leggings': 1, 'minecraft:water_bucket': 1, 'minecraft:iron_ingot': 6 }));
  // Four ingots are the boots; the two left over count toward the hopper line.
  expect(ledger(saving).find(n => n.id === 'iron')).toMatchObject({ missing: 15 - 2, why: '给下矿和做漏斗备料' });
});

test('smelts the iron she brought back at her own furnace even late in the day', () => {
  const input = settled({ 'minecraft:raw_iron': 3, 'minecraft:coal': 2, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1 });
  input.obs.time = { ...input.obs.time, timeOfDay: 10_500 };
  input.obs.health = 12;
  const c = context(input), need = ledger(c).find(n => n.id === 'iron')!;
  expect(methods(c, need).map(m => m.action.call)).toContainEqual(
    expect.objectContaining({ skill: 'smelt', args: expect.objectContaining({ items: ['minecraft:raw_iron'], count: 3 }) }));
});

test('an empty bucket is filled at the water before any further iron piece', () => {
  const kit = { 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1, 'minecraft:bucket': 1,
    'minecraft:iron_ingot': 8, 'minecraft:stone_sword': 1 };
  const c = context(settled(kit));
  const gear = ledger(c).find(n => n.id === 'gear');
  expect(gear).toMatchObject({ tier: 3, why: '水桶还空着' });
  expect(methods(c, gear!).map(m => m.action.call)).toEqual([{ skill: 'fill_bucket', args: { radius: 24 } }]);
  const full = context(settled({ ...kit, 'minecraft:bucket': 0, 'minecraft:water_bucket': 1 }));
  expect(ledger(full).find(n => n.id === 'gear')).toMatchObject({ why: '想要一件铁胸甲' });
});
