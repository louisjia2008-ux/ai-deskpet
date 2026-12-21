// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decide } from './brain';
import { grainMove, grainStock, granaryPosition, recordGrain } from './granary';
import { freshMemory, lifeMemorySchema } from './memory';
import type { LifeMemory } from './memory';
import { homeSummary, recordRenovation } from './renovation';
import type { Observation, SkillCall } from './protocol';

function household(facing: NonNullable<LifeMemory['home']['facing']> = 'north', wing: 'left' | 'right' | 'back' = 'right') {
  const memory = freshMemory('loft');
  memory.home = { builtAt: 'yesterday', origin: [0, 63, 0], door: [0, 64, 0], inside: [0, 64, 2],
    facing, bed: [-1, 64, 3], craftingTable: [1, 64, 2], furnace: [1, 64, 1], chest: [1, 64, 3], checkedTick: 150_000 };
  memory.stats = { ...memory.stats, nights: 13, harvests: 12, built: 1 };
  memory.farm = { centre: [6, 63, 10], tendedDay: 8, lastHarvest: 7, growing: 6 };
  const obs: Observation = { present: true, health: 20, food: 18, freeSlots: 5, at: [0, 64, 2], bed: [-1, 64, 3],
    time: { day: 8, tick: 150_010, timeOfDay: 2100, raining: false, thundering: false },
    inventory: { 'minecraft:bread': 3, 'minecraft:wheat': 53, 'minecraft:wheat_seeds': 88 } };
  const deck = { wing, span: 3 };
  const report = { site: [0, 63, 0], style: 'gable', ...deck, stage: 4, target: 4, total: 90, placed: 40, needs: {} };
  const args = { x: 0, y: 63, z: 0, facing, style: 'gable', phase: 4 };
  expect(recordRenovation(memory, { skill: 'renovate', args }, { ok: true, facts: report }, 80_000)).toBe(true);
  const edge = wing === 'left' ? -3 : 7;
  const part = (y: number, along: number, id: string) =>
    [wing === 'back' ? along : edge, y, wing === 'back' ? edge : along, 5, id];
  const completed = { ...report, stage: 5, target: 5, total: 94, placed: 4, houseBlocks: [[1, 1, 2, 1, 'crafting_table']],
    additions: [part(2, 1, 'barrel'), part(2, 2, 'spruce_log'), part(3, 1, 'glass'), part(3, 2, 'oak_fence')] };
  const call: SkillCall = { skill: 'renovate', args: { ...args, phase: 5, ...deck } };
  expect(recordRenovation(memory, call, { ok: true, facts: completed }, 140_000)).toBe(true);
  const choose = () => decide({ obs, memory, now: 20_000, ownerFresh: false, request: null });
  return { memory, obs, choose, call, completed };
}

describe('covered grain stores', () => {
  it('uses the verified indoor reserve at half a heart without walking through a guarded door', () => {
    const { obs, memory, choose } = household();
    obs.health = 1;
    obs.food = 0;
    obs.threats = [{ type: 'minecraft:zombie', distance: 8, at: [0, 64, -6], hidden: true }];
    obs.inventory = { 'minecraft:wheat': 1 };
    const at = memory.home.chest!;
    memory.pantry = { at, bread: 0 };
    memory.grainChest = { at, wheat: 2, seeds: 14, checkedTick: 149_900 };
    const take = choose();
    expect(take).toMatchObject({ key: 'granary:take:wheat', call: { skill: 'chest_take', args: {
      x: 1, y: 64, z: 3, count: 2, grainChest: true, stationary: true, items: ['minecraft:wheat'] } } });
    expect(recordGrain(memory, take.call, { ok: true, facts: { chest: at, moved: 2, wheat: 0, seeds: 14 } }, 150_011)).toBe(true);
    expect(choose().key).toBe('wait_inside');
    obs.inventory = { 'minecraft:wheat': 3 };
    expect(choose().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:bread', stationary: true } });
    obs.inventory = { 'minecraft:hay_block': 1 };
    expect(choose().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:wheat', count: 9, stationary: true } });
    obs.inventory = {};
    memory.grainChest = { at: [2, 64, 3], wheat: 27, seeds: 4, checkedTick: 149_900 };
    expect(choose().key).toBe('wait_inside');
    memory.grainChest.at = at;
    memory.pantry.bread = 2;
    expect(choose().key).toBe('pantry:take');
    memory.pantry.bread = 0;
    obs.freeSlots = 0;
    expect(choose().key).toBe('wait_inside');
  });

  it('can recover seed from the indoor chest after the last harvest left no grain or seed in hand', () => {
    const { obs, memory, choose } = household();
    obs.inventory = { 'minecraft:wooden_hoe': 1, 'minecraft:wheat': 1 };
    obs.health = 1;
    obs.food = 0;
    obs.threats = [];
    const at = memory.home.chest!;
    memory.pantry = { at, bread: 0 };
    memory.grainChest = { at, wheat: 1, seeds: 4, checkedTick: 149_900 };
    memory.farm!.growing = 0;
    expect(choose()).toMatchObject({ key: 'granary:take:seeds', call: { skill: 'chest_take', args: {
      grainChest: true, stationary: true, items: ['minecraft:wheat_seeds'], count: 4 } } });
    obs.threats = [{ type: 'minecraft:zombie', distance: 8, hidden: true }];
    expect(choose().key).toBe('wait_inside');
    obs.threats = [];
    memory.farm!.growing = 1;
    expect(choose().key).not.toBe('granary:take:seeds');
  });

  it('packs bulk wheat at her own table with one slot left, and can recover nine wheat before baking', () => {
    const { memory, obs, choose } = household();
    delete memory.home.renovation;
    obs.inventory = { 'minecraft:wheat': 235, 'minecraft:wheat_seeds': 574, 'minecraft:bread': 4 };
    memory.pantry = { at: memory.home.chest!, bread: 12 };
    memory.grainChest = { at: memory.home.chest!, wheat: 128, seeds: 64, checkedTick: 149_000 };
    obs.freeSlots = 1;
    expect(choose().call).toEqual({ skill: 'craft', args: { item: 'minecraft:hay_block', count: 22, stationary: true } });
    obs.at = [12, 64, 2];
    expect(choose().call.args?.item).not.toBe('minecraft:hay_block');
    obs.at = memory.home.inside!;
    obs.freeSlots = 0;
    expect(choose().call.args?.item).not.toBe('minecraft:hay_block');
    obs.freeSlots = 3;
    obs.inventory = { 'minecraft:hay_block': 22, 'minecraft:wheat': 37, 'minecraft:bread': 4 };
    expect(choose().call.args?.item).not.toBe('minecraft:hay_block');
    memory.pantry.bread = 0;
    delete memory.grainChest;
    obs.inventory = { 'minecraft:hay_block': 22, 'minecraft:wheat': 2 };
    expect(choose().call).toEqual({ skill: 'craft', args: { item: 'minecraft:wheat', count: 9, stationary: true } });
    obs.inventory = { 'minecraft:hay_block': 21, 'minecraft:wheat': 11 };
    expect(choose().call.args?.item).toBe('minecraft:bread');
  });

  it('makes space before the deck or barrel is ready, only at her verified bread chest', () => {
    const { memory, obs, choose } = household();
    delete memory.home.renovation;
    const at = memory.home.chest!;
    obs.freeSlots = 2;
    obs.inventory = { 'minecraft:wheat': 295, 'minecraft:wheat_seeds': 545, 'minecraft:bread': 4 };
    const move = () => grainMove(memory, obs, () => false);
    expect(move()).toBeNull();
    memory.pantry = { at, bread: 12 };
    const store = move()!;
    expect(choose()).toMatchObject({ key: 'granary:store:wheat', call: { skill: 'chest_store', args: {
      grainChest: true, x: 1, y: 64, z: 3, count: 64, items: ['minecraft:wheat'] } } });
    const facts = { moved: 32, chest: at, wheat: 128, seeds: 0 };
    expect(recordGrain(memory, store.call, { ok: true, facts: { ...facts, chest: [0, 64, 3] } }, 152_000)).toBe(false);
    expect(recordGrain(memory, store.call, { ok: true, facts }, 152_000)).toBe(true);
    expect(grainStock(memory)).toBeUndefined();
    expect(move()).toMatchObject({ key: 'granary:store:seeds', call: { args: { count: 64 } } });
    expect(recordGrain(memory, move()!.call, { ok: true, facts: { ...facts, seeds: 64 } }, 152_100)).toBe(true);
    expect(move()).toBeNull();
    memory.pantry.bread = 0;
    obs.inventory = {};
    expect(move()).toMatchObject({ call: { skill: 'chest_take', args: { count: 6, grainChest: true } } });
    memory.home.chest = [1, 64, 4];
    expect(move()).toBeNull();
    memory.home.chest = at;
    obs.at = [4, 64, 6];
    expect(move()).toBeNull();
  });

  it('leaves mature crops standing when the pack and storage are full, then harvests again for food', () => {
    const { memory, obs, choose } = household();
    memory.farm!.tendedDay--;
    memory.farm!.growing = 12;
    memory.granary = { at: [5, 65, 1], wheat: 960, seeds: 768, checkedTick: 120_000 };
    memory.pantry = { at: memory.home.chest!, bread: 12 };
    obs.inventory = { 'minecraft:wheat': 53, 'minecraft:wheat_seeds': 88, 'minecraft:bread': 3 };
    obs.freeSlots = 8;
    expect(choose()).toMatchObject({ key: 'farm', call: { args: { leaveRipe: true } } });
    obs.inventory['minecraft:wheat'] = 9;
    expect(choose().call.args?.leaveRipe).not.toBe(true);
  });

  it.each([
    ['north', 'right', [5, 65, 1]], ['south', 'left', [5, 65, -1]],
    ['east', 'back', [-7, 65, -1]], ['west', 'right', [1, 65, -5]],
  ] as const)('locates the barrel facing %s on the %s after a restart', (facing, wing, pos) => {
    const { memory } = household(facing, wing);
    const loaded = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
    expect(granaryPosition(loaded)).toEqual(pos);
    expect(homeSummary(loaded, {})).toMatchObject({ stage: 5, target: 5, wing,
      width: wing === 'back' ? 5 : 8, depth: wing === 'back' ? 10 : 7 });
  });

  it('keeps food and seed to hand, then reads actual stock instead of crediting the order', () => {
    const { memory, obs, choose } = household();
    const { call } = choose();
    expect(call).toEqual({ skill: 'chest_store', args: { granary: true, x: 5, y: 65, z: 1, items: ['minecraft:wheat'], count: 29 } });
    const facts = { moved: 9, wheat: 21, seeds: 0, chest: [5, 65, 1] };
    for (const bad of [{ moved: 30 }, { moved: -1 }, { moved: 0.5 }, { chest: [4, 65, 1] }, { seeds: 1728 }, { wheat: 8 }])
      expect(recordGrain(memory, call, { ok: true, facts: { ...facts, ...bad } }, 150_030)).toBe(false);
    expect(memory.granary).toBeUndefined();
    expect(recordGrain(memory, call, { ok: true, facts }, 150_030)).toBe(true);
    expect(grainStock(lifeMemorySchema.parse(memory))?.wheat).toBe(21);
    expect(homeSummary(memory, {})?.next).toContain('小麦 21 份');
    obs.inventory = { 'minecraft:wheat': 44, 'minecraft:bread': 3, 'minecraft:wheat_seeds': 88 };
    expect(choose()).toMatchObject({ key: 'granary:store:seeds', call: { args: { count: 56 } } });
    obs.inventory = {};
    memory.pantry = { at: memory.home.chest!, bread: 3 };
    expect(choose().key).toBe('pantry:take');
    memory.pantry.bread = 0;
    const draw = choose();
    expect(draw).toMatchObject({ key: 'granary:take:wheat', call: { skill: 'chest_take', args: { count: 6 } } });
    expect(recordGrain(memory, draw.call, { ok: true, progress: false, facts: { ...facts, moved: 0, wheat: 0, seeds: 30 } }, 150_100)).toBe(true);
    expect(choose().key).not.toBe('granary:take:wheat');
    obs.inventory = { 'minecraft:bread': 1 };
    memory.farm!.growing = 1;
    expect(choose().key).toBe('granary:take:seeds');
  });

  it('does not visit a barrel at night, while threatened, after damage or at the previous house', () => {
    const { memory, obs, completed, call } = household();
    const move = (change: Partial<Observation> = {}) => grainMove(memory, { ...obs, ...change }, () => false);
    expect(move()).toBeTruthy();
    expect(move({ threats: [{ type: 'minecraft:zombie', distance: 6 }] })).toBeNull();
    expect(move({ time: { ...obs.time, timeOfDay: 18000 } })).toBeNull();
    expect(move({ health: 11 })).toBeNull();
    expect(move({ at: [44, 63, 44] })).toBeNull();
    memory.granary = { at: [5, 65, 1], wheat: 960, seeds: 768, checkedTick: 120_000 };
    expect(move()).toBeNull();
    for (const changed of [{ additions: completed.additions.slice(1) }, { houseBlocks: [] },
      { additions: [...completed.additions.slice(0, 3), [6, 3, 2, 5, 'glass']] }])
      expect(recordRenovation(memory, call, { ok: true, facts: { ...completed, ...changed } }, 151_000)).toBe(false);
    memory.home.survey!.additions[0]![4] = 'chest';
    expect(granaryPosition(memory)).toBeUndefined();
    memory.home.survey!.additions[0]![4] = 'barrel';
    memory.home.origin = [1, 63, 0];
    expect(granaryPosition(memory)).toBeUndefined();
    expect(grainStock(memory)).toBeUndefined();
  });
});
