// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decide } from './brain';
import { fieldTripPaused, noteFieldRetreat, noteSeedPatch, recordCompost, recordFieldSurvey, recordTerrace, wildFoodStep } from './field';
import { freshMemory, lifeMemorySchema } from './memory';
import { observationSchema, type Observation } from './protocol';

function household() {
  const memory = freshMemory('plateau');
  memory.home = { ...memory.home, builtAt: 'today', inside: [0, 65, 2], origin: [0, 64, 0],
    craftingTable: [1, 65, 1], facing: 'north', door: [0, 65, 0], checkedTick: 150_000 };
  const frame: Observation = { present: true, health: 20, food: 12, inventory: {}, at: [0, 65, 2],
    time: { tick: 152_000, timeOfDay: 2300, day: 10, thundering: false, raining: false }, threats: [] };
  const step = (extra: Partial<Observation> = {}) => decide({ obs: { ...frame, ...extra }, memory,
    now: 10_000, ownerFresh: false, request: null });
  return { memory, step, frame };
}

describe('home food supply', () => {
  it('uses fallen leaves on a checked seedless ridge and never treats nearby enemies as safe by height alone', () => {
    const { memory, step, frame } = household();
    memory.farm = { centre: [8, 46, -10], tendedDay: 6, lastHarvest: 6, growing: 0, checkedTick: 126_000 };
    const pack = { 'minecraft:oak_log': 9, 'minecraft:wheat': 1, 'minecraft:leaf_litter': 20, 'minecraft:wooden_hoe': 1 };
    const below = { type: 'minecraft:zombie', distance: 11, at: [4, 55, -3] as [number, number, number],
      hidden: true, terrainScreen: true };
    Object.assign(frame, { dimension: 'minecraft:overworld', health: 1, food: 0, freeSlots: 12, inventory: pack,
      threats: [below], forage: { seeds: false, turf: [2, 64, 15] } });
    expect(step().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:oak_planks', stationary: true } });
    expect(step({ forage: { seeds: false, turf: [2, 64, 15], reusableBin: true } }).key).toBe('compost:leaves');
    const empty = { 'minecraft:wooden_hoe': 1 };
    expect(step({ inventory: empty, forage: { seeds: false, turf: [2, 64, 15], reusableBin: true } }).call)
      .toMatchObject({ skill: 'compost', args: { budget: 0 } });
    expect(step({ inventory: empty }).call.skill).not.toBe('compost');
    expect(step({ inventory: { ...empty, 'minecraft:bone_meal': 1 } }).call).toEqual({
      skill: 'gather_seeds', args: { x: 0, y: 65, z: 2, turf: { x: 2, y: 64, z: 15 } } });
    expect(step({ inventory: { ...empty, 'minecraft:bone': 1 } }).call)
      .toMatchObject({ skill: 'craft', args: { item: 'minecraft:bone_meal', stationary: true } });
    expect(step({ inventory: { ...empty, 'minecraft:bone_meal': 1 }, threats: [{ ...below, targeting: true }] }).call.skill)
      .not.toBe('gather_seeds');
    const inventory = { ...pack, 'minecraft:composter': 1 };
    frame.inventory = inventory;
    expect(step()).toMatchObject({ key: 'compost:leaves', call: { skill: 'compost', args: {
      x: 0, y: 65, z: 2, turf: { x: 2, y: 64, z: 15 }, budget: 20 } } });
    for (const threat of [{ ...below, targeting: true }, { ...below, hidden: false },
      { ...below, terrainScreen: false }, { ...below, type: 'minecraft:creeper' }])
      expect(step({ threats: [threat] }).call.skill).not.toBe('compost');
    expect(step({ inventory: { ...inventory, 'minecraft:wheat_seeds': 1 } }).key).not.toBe('compost:leaves');
    expect(step({ time: { ...frame.time, raining: true } }).key).not.toBe('compost:leaves');
    expect(step({ forage: { seeds: true } }).key).not.toBe('compost:leaves');
    const freshGrass = { seeds: true, grass: [2, 65, 15] as [number, number, number] };
    expect(step({ forage: freshGrass, inventory: { 'minecraft:wooden_hoe': 1 } }).call).toEqual({
      skill: 'gather_seeds', args: { x: 0, y: 65, z: 2, plant: { x: 2, y: 65, z: 15 } } });
    expect(step({ forage: { ...freshGrass, grass: [2, 60, 15] } }).call.skill).not.toBe('gather_seeds');
    expect(step({ forage: freshGrass, threats: [{ ...below, targeting: true }] }).call.skill).not.toBe('gather_seeds');
    expect(step({ forage: freshGrass, inventory: { ...inventory, 'minecraft:bread': 1 } }).call.skill).toBe('eat');
    memory.farm.growing = 1;
    expect(step().key).not.toBe('compost:leaves');
    memory.farm.growing = 0;
    memory.grassDay = frame.time.day;
    expect(step().key).not.toBe('compost:leaves');
  });

  it('limits famine relief to a checked ridge round trip when the old field has been exhausted', () => {
    const { memory, step, frame } = household();
    const below = { type: 'minecraft:skeleton', distance: 12, at: [2, 54, -1] as [number, number, number],
      hidden: true, terrainScreen: true };
    const inventory = { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 1 };
    memory.farm = { centre: [8, 46, -10], tendedDay: 6, lastHarvest: 6, growing: 0, checkedTick: 126_000 };
    Object.assign(frame, { dimension: 'minecraft:overworld', health: 1, food: 0, freeSlots: 12, inventory, threats: [below] });
    const home = { x: 0, y: 65, z: 2 };
    expect(step()).toMatchObject({ key: 'farm:terrace', call: { skill: 'farm', args: {
      x: 0, y: 64, z: 2, localPlot: true, till: 8, returnHome: home } } });
    for (const threat of [{ ...below, targeting: true }, { ...below, hidden: false }, { ...below, distance: 6 },
      { ...below, terrainScreen: false }, { ...below, type: 'minecraft:creeper' }])
      expect(step({ threats: [threat] }).call.skill).not.toBe('farm');
    expect(step({ time: { ...frame.time, raining: true } }).call.skill).not.toBe('farm');
    expect(step({ inventory: { ...inventory, 'minecraft:bread': 1 } }).call.skill).toBe('eat');
    memory.farm.growing = 1;
    expect(step().call.skill).not.toBe('farm');
    memory.farm.centre = [9, 64, 8];
    frame.inventory = { 'minecraft:wooden_hoe': 1 };
    expect(step()).toMatchObject({ key: 'farm', call: { skill: 'farm', args: { x: 9, y: 64, z: 8, returnHome: home } } });
    memory.grassDay = frame.time.day;
    expect(step().call.skill).not.toBe('farm');
    delete memory.grassDay;
    memory.farm.tendedDay = frame.time.day;
    expect(step().call.skill).not.toBe('farm');
  });

  it('limits a verified cliff exception to starving returns to a known plot, never a fresh expedition', () => {
    const { memory, step, frame } = household();
    const low = { type: 'minecraft:creeper', distance: 11, at: [-4, 55, -1] as [number, number, number],
      hidden: true, ledgeBelow: true };
    const inv = { 'minecraft:wooden_hoe': 1, 'minecraft:wheat': 1 };
    memory.farm = { centre: [3, 64, 9], tendedDay: 6, lastHarvest: 6, growing: 1, checkedTick: 126_000 };
    Object.assign(frame, { dimension: 'minecraft:overworld', health: 1, food: 0, freeSlots: 8, inventory: inv,
      threats: observationSchema.parse({ ...frame, threats: [low] }).threats });
    expect(step()).toMatchObject({ key: 'farm', call: { args: { x: 3, z: 9, returnHome: { x: 0, y: 65, z: 2 } } } });
    for (const threat of [{ ...low, ledgeBelow: false }, { ...low, targeting: true }, { ...low, hidden: false },
      { ...low, distance: 9 }, { ...low, at: [-4, 56, -1] as [number, number, number] }, { ...low, type: 'minecraft:pillager' }])
      expect(step({ threats: [threat] }).call.skill).not.toBe('farm');
    expect(step({ food: 12 }).call.skill).not.toBe('farm');
    memory.farm = { ...memory.farm, growing: 0, centre: [8, 46, -10] };
    expect(step({ inventory: { ...inv, 'minecraft:wheat_seeds': 1 } }).call.skill).not.toBe('farm');
  });

  it('keeps the old garden if the hillside is bare, the receipt is stale or the new soil is too far away', () => {
    const { memory, step, frame } = household();
    memory.farm = { centre: [8, 46, -10], tendedDay: 6, lastHarvest: 6, growing: 0, checkedTick: 126_000 };
    frame.inventory = { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 4 };
    const trip = step();
    expect(trip.key).toBe('farm:terrace');
    expect(step({ time: { ...frame.time, raining: true } }).call.skill).not.toBe('farm');
    expect(step({ inventory: { 'minecraft:wooden_hoe': 1 }, food: 0, health: 1 }).call.skill).not.toBe('farm');
    memory.farm.terraceDay = frame.time.day;
    expect(step().call.skill).not.toBe('farm');
    const facts = { sown: 2, firstSown: [4, 65, 7], growing: 2 };
    for (const bad of [{ firstSown: [8, 46, -10] }, { firstSown: [30, 64, 2] }, { firstSown: [7, 64, 2.5] },
      { firstSown: undefined }, { sown: 0 }, { growing: 0 }, { sown: 20 }]) {
      recordTerrace(memory, trip.call, { ...facts, ...bad }, frame.time);
    }
    recordTerrace(memory, trip.call, facts, { ...frame.time, day: 11 });
    expect(memory.farm.centre).toEqual([8, 46, -10]);
    memory.farm.growing = 1;
    recordTerrace(memory, trip.call, facts, frame.time);
    expect(memory.farm.centre).toEqual([8, 46, -10]);
    expect(step().call.args?.y).toBe(46);
  });

  it('limits repeat trips after danger without delaying food, the next day or a real harvest', () => {
    const { memory, step, frame } = household();
    memory.farm = { centre: [8, 47, -10], tendedDay: 9, lastHarvest: 0, growing: 1 };
    const field = memory.farm;
    const at = (ticks: number) => ({ ...frame.time, tick: frame.time.tick + ticks });
    expect(step().call.skill).toBe('farm');
    noteFieldRetreat(field, at(0));
    expect(fieldTripPaused(lifeMemorySchema.parse(memory).farm, at(1199))).toBe(true);
    expect(fieldTripPaused(field, at(-1))).toBe(false);
    expect(step({ time: at(100) }).call.skill).not.toBe('farm');
    expect(step({ time: at(100), food: 3, inventory: { 'minecraft:bread': 1 } }).call.skill).toBe('eat');
    expect(step({ time: at(1200) }).call.skill).toBe('farm');
    noteFieldRetreat(field, at(1210));
    expect(fieldTripPaused(field, at(4809))).toBe(true);
    expect(fieldTripPaused(field, at(4810))).toBe(false);
    noteFieldRetreat(field, at(4811));
    expect(step({ time: at(11800), food: 18 }).call.skill).not.toBe('farm');
    expect(fieldTripPaused(field, { ...at(15000), day: 11 })).toBe(false);
    recordFieldSurvey(field, { growing: 1, cropAge: 7, skipped: 1 }, at(12000).tick);
    expect(fieldTripPaused(field, at(12100))).toBe(true);
    recordFieldSurvey(field, { growing: 1, cropAge: 0, harvested: 1, sown: 1, skipped: 0 }, at(12100).tick);
    expect(field.retreat).toBeUndefined();
  });

  it('waits at one heart even if an unconfined creeper briefly drops five blocks below the door (1904769886)', () => {
    const { memory, step, frame } = household();
    memory.farm = { centre: [8, 61, -9], tendedDay: 9, lastHarvest: 8, growing: 4 };
    frame.health = 2;
    frame.food = 15;
    frame.inventory = { 'minecraft:wheat': 2, 'minecraft:wooden_hoe': 1 };
    const mob = { type: 'minecraft:creeper', hidden: true, distance: 12.9, at: [-12, 60, 1] as [number, number, number] };
    expect(step({ threats: [mob] }).key).toBe('wait_inside');
    expect(step({ threats: [mob], inventory: { 'minecraft:wheat': 3 } }).call.args?.item).toBe('minecraft:bread');
    expect(step({ threats: [] }).call.skill).toBe('farm');
    memory.farm.guardedTick = frame.time.tick;
    expect(lifeMemorySchema.parse(memory).farm?.guardedTick).toBe(frame.time.tick);
    expect(step({ threats: [] }).key).toBe('farm:guarded');
    expect(step({ threats: [], time: { ...frame.time, tick: frame.time.tick + 201 } }).call.skill).toBe('farm');
    expect(step({ threats: [], time: { ...frame.time, tick: frame.time.tick - 500 } }).call.skill).toBe('farm');
  });

  it('can get white dye for mixed fleece without composting the seed stock or the last saplings', () => {
    const { memory, step, frame } = household();
    frame.dimension = 'minecraft:overworld';
    frame.at = [5, 65, 2];
    frame.penCapacity = 10;
    const stock = { 'minecraft:wheat_seeds': 6, 'minecraft:leaf_litter': 4, 'minecraft:oak_sapling': 7,
      'minecraft:birch_sapling': 4, 'minecraft:white_wool': 2, 'minecraft:gray_wool': 1, 'minecraft:bread': 4 };
    memory.farm = { centre: [7, 64, 2], tendedDay: 10, lastHarvest: 8, growing: 8, checkedTick: 151_980 };
    const next = (extra = {}) => step({ inventory: { ...stock, ...extra } });
    expect(next({ 'minecraft:composter': 1 }).call.skill).toBe('eat');
    frame.food = 20;
    expect(next({ 'minecraft:composter': 1, 'minecraft:oak_sapling': 6 }).key).not.toBe('compost');
    expect(next({ 'minecraft:composter': 1 }).call).toMatchObject({ skill: 'compost', args: { budget: 0 } });
    memory.farm.bin = [11, 65, 0];
    expect(next().call).toMatchObject({ skill: 'compost', args: { trimmings: true, budget: 7 } });
    expect(next({ 'minecraft:bread': 1 }).key).not.toBe('compost');
    expect(step({ inventory: stock, penCapacity: undefined }).key).not.toBe('compost');
    expect(next({ 'minecraft:oak_sapling': 4, 'minecraft:leaf_litter': 0 }).key).not.toBe('compost');
    expect(next({ 'minecraft:white_wool': 3 }).key).not.toBe('compost');
    expect(next({ 'minecraft:bone_meal': 1 }).key).not.toBe('compost');
    expect(step({ inventory: stock, threats: [{ type: 'minecraft:skeleton', distance: 9 }] }).key).not.toBe('compost');
    memory.farm.compostDay = 10;
    expect(next().key).not.toBe('compost');
  });

  it('uses a surplus at her own wheat field, with a reserve for next year and at most one batch per day', () => {
    const { memory, step, frame } = household();
    frame.dimension = 'minecraft:overworld';
    frame.at = [5, 65, 2];
    memory.farm = { centre: [7, 64, 2], tendedDay: 10, lastHarvest: 8, growing: 8, checkedTick: 151_980 };
    const field = memory.farm;
    const stock = { 'minecraft:wheat_seeds': 48, 'minecraft:oak_log': 5 };
    const next = (extra = {}) => step({ inventory: { ...stock, ...extra } });
    expect(next()).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:oak_planks', count: 8 } } });
    expect(next({ 'minecraft:oak_planks': 8 })).toMatchObject({ call: { args: { item: 'minecraft:oak_slab', count: 7 } } });
    expect(next({ 'minecraft:oak_slab': 6, 'minecraft:birch_slab': 1 })).toMatchObject({ call: { args: { item: 'minecraft:composter' } } });
    expect(next({ 'minecraft:composter': 1 })).toMatchObject({ key: 'compost', call: { args: { x: 7, y: 64, z: 2, budget: 0 } } });
    const placement = next({ 'minecraft:composter': 1 }).call;
    const receipt = { ok: true, progress: true, facts: { installed: true, at: [11, 65, 0] } };
    const bogus = { ...field };
    recordCompost(bogus, placement, { ...receipt, facts: { ...receipt.facts, at: [20, 65, 0] } }, frame.time);
    expect(bogus.bin).toBeUndefined();
    recordCompost(field, placement, receipt, frame.time);
    expect(next()).toMatchObject({ key: 'compost', call: { args: { bin: { x: 11, y: 65, z: 0 }, budget: 32 } } });
    expect(next({ 'minecraft:wheat_seeds': 47 }).key).not.toBe('compost');
    expect(next({ 'minecraft:wheat': 3 }).key).toBe('craft:minecraft:bread');
    expect(step({ inventory: stock, threats: [{ type: 'minecraft:zombie', distance: 6 }] }).key).not.toBe('compost');
    expect(step({ inventory: stock, time: { ...frame.time, timeOfDay: 10_500 } }).key).not.toBe('compost');
    const attempt = next().call;
    const interrupted = { ...field };
    recordCompost(interrupted, attempt, { ok: false, kind: 'interrupted' }, frame.time);
    expect(interrupted.compostDay).toBe(10);
    expect(interrupted.compostTick).toBeUndefined();
    recordCompost(field, attempt, { ok: true, progress: true, facts: { at: [11, 65, 0], used: 18, boneMeal: 1 } }, frame.time);
    expect(next().key).not.toBe('compost');
    expect(next({ 'minecraft:bone_meal': 1 })).toMatchObject({ key: 'farm', call: { args: { fertilize: true } } });
    expect(lifeMemorySchema.parse(memory).farm).toMatchObject({ bin: [11, 65, 0], compostDay: 10 });
    recordFieldSurvey(field, { growing: 8, cropAge: 28 }, 152_018);
    expect(field.compostTick).toBeUndefined();
  });

  it('keeps the three bed planks and does not spend the home repair reserve on an optional bin', () => {
    const { memory, step, frame } = household();
    frame.dimension = 'minecraft:overworld';
    memory.farm = { centre: [7, 64, 2], tendedDay: 10, lastHarvest: 8, growing: 8, checkedTick: 151_980 };
    const kit = { 'minecraft:wheat_seeds': 88, 'minecraft:oak_planks': 6, 'minecraft:bread': 2,
      'minecraft:white_wool': 2, 'minecraft:brown_wool': 1 };
    expect(step({ inventory: kit, food: 19 }).call.args?.item).not.toBe('minecraft:oak_slab');
    expect(step({ inventory: { ...kit, 'minecraft:oak_log': 6 }, food: 19 }).call.args?.item).toBe('minecraft:oak_slab');
    expect(step({ inventory: { ...kit, 'minecraft:oak_log': 6, 'minecraft:bone_meal': 1 }, food: 19 }).call.args?.item).toBe('minecraft:white_dye');
  });
  it('gathers on the road before making a hoe, then uses available wood at home before looking for stone (346148959)', () => {
    const { step, frame } = household();
    const onRoad: Partial<Observation> = { at: [44, 65, 146], food: 14, health: 16.2, freeSlots: 12,
      forage: { seeds: true }, time: { ...frame.time, timeOfDay: 7340 } };
    const kit = { 'minecraft:wooden_pickaxe': 1, 'minecraft:stick': 4 };
    expect(step({ ...onRoad, inventory: kit }).key).toBe('mine:grass');
    const supplies = { ...kit, 'minecraft:oak_planks': 2, 'minecraft:wheat_seeds': 1 };
    for (const food of [10, 14, 19]) {
      expect(step({ inventory: supplies, food }).key).toBe('craft:minecraft:wooden_hoe');
    }
    expect(step({ inventory: { ...supplies, 'minecraft:wooden_hoe': 1 }, food: 15,
      time: { ...frame.time, timeOfDay: 7400 } }).key).toBe('farm:new');
    expect(step({ ...onRoad, inventory: kit, threats: [{ type: 'minecraft:zombie', distance: 5 }] }).key).not.toBe('mine:grass');
  });

  it('remembers a patch passed on the way home, retries it by daylight and never infers a seed (753289885)', () => {
    const { memory, frame, step } = household();
    const passed: Observation = { ...frame, at: [-85, 42, -47], forage: { seeds: true }, time: { ...frame.time, timeOfDay: 10475 } };
    noteSeedPatch(memory, passed);
    const gear = { inventory: { 'minecraft:wooden_hoe': 1 }, freeSlots: 7, food: 16 };
    const nextMorning = { ...frame.time, day: 11, tick: frame.time.tick + 16000 };
    expect(step({ ...gear, time: nextMorning })).toMatchObject({ key: 'seeds:revisit',
      call: { skill: 'go_to', args: { x: -85, y: 42, z: -47 } } });
    expect(step({ ...gear, time: { ...nextMorning, timeOfDay: 7400 } }).key).not.toBe('seeds:revisit');
    expect(step({ ...gear, time: nextMorning, food: 3 }).key).not.toBe('seeds:revisit');
    expect(step({ ...gear, time: { ...nextMorning, tick: frame.time.tick + 100_000 } }).key).not.toBe('seeds:revisit');
    const restored = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
    expect(restored.seedPatch?.at).toEqual(passed.at);
    expect(restored.farm).toBeNull();
    memory.seedPatch!.triedDay = nextMorning.day;
    expect(step({ ...gear, time: nextMorning }).key).not.toBe('seeds:revisit');
    noteSeedPatch(memory, { ...passed, at: [113, 65, 1], time: nextMorning });
    expect(memory.seedPatch).toMatchObject({ at: [113, 65, 1], triedDay: nextMorning.day });
    noteSeedPatch(memory, { ...passed, at: [38, 65, 1], time: nextMorning });
    expect(memory.seedPatch).toMatchObject({ at: [38, 65, 1], triedDay: nextMorning.day });
    expect(step({ ...gear, time: nextMorning }).key).not.toBe('seeds:revisit');
  });

  it('does not keep turning back empty-handed when the farm still needs timber', () => {
    const { memory, frame } = household();
    const kit = { 'minecraft:wheat_seeds': 2, 'minecraft:stick': 2 };
    const ctx = { tableNearby: false, canPlaceTable: false, blocked: () => false };
    const road: Observation = { ...frame, at: [-62, 64, 61], inventory: kit };
    expect(wildFoodStep(memory, road, ctx)).toBeNull();
    for (const item of ['oak_planks', 'cobblestone', 'spruce_log', 'stone_hoe']) {
      expect(wildFoodStep(memory, { ...road, inventory: { ...kit, ['minecraft:' + item]: 2 } }, ctx))
        .toMatchObject({ call: { skill: 'go_to' } });
    }
  });

  it('steers a hungry scout towards a new patch only when she can use it and get back', () => {
    const { memory, frame, step } = household();
    memory.blocked['hunt:food'] = { count: 1, until: 600_000 };
    memory.explore = { yaw: 65, trips: 1, base: [0, 65, 2] };
    const here = { freeSlots: 9, forage: { seeds: false }, food: 11, inventory: { 'minecraft:wooden_hoe': 1 } };
    expect(step(here).call).toMatchObject({ skill: 'explore', args: { seekForage: true } });
    expect(step({ ...here, inventory: { 'minecraft:wheat_seeds': 3 } }).call.args?.seekForage).toBeUndefined();
    expect(step({ ...here, time: { ...frame.time, timeOfDay: 9100 } }).call.args?.seekForage).toBeUndefined();
    expect(step({ ...here, freeSlots: 0 }).call.args?.seekForage).toBeUndefined();
    expect(step({ ...here, forage: undefined }).call.args?.seekForage).toBeUndefined();
  });

  it('secures the first hoe with a single morning timber trip before upgrading a pick on terracotta (346148959)', () => {
    const { memory, step, frame } = household();
    const inventory = { 'minecraft:wooden_pickaxe': 1, 'minecraft:wheat_seeds': 2, 'minecraft:stick': 4 };
    const kit = { inventory, freeSlots: 6, food: 18, forage: { seeds: false } };
    expect(step(kit).call.skill).toBe('chop_tree');
    memory.blocked.chop_tree = { count: 1, until: 600_000 };
    expect(step(kit).call).toMatchObject({ skill: 'explore', args: { seekTrees: true } });
    expect(step({ ...kit, food: 13, health: 20 }).call).toMatchObject({ skill: 'explore', args: { seekTrees: true } });
    expect(step({ ...kit, food: 13, health: 15 }).call.args?.seekTrees).toBeUndefined();
    expect(step({ ...kit, food: 6 }).call.args?.seekTrees).toBeUndefined();
    expect(step({ ...kit, time: { ...frame.time, timeOfDay: 8200 } }).call.args?.seekTrees).toBeUndefined();
    memory.home.timberDay = frame.time.day;
    expect(step(kit).call.args?.seekTrees).toBeUndefined();
    delete memory.blocked.chop_tree;
    expect(step({ ...kit, at: [76, 65, 12] }).call.skill).toBe('chop_tree');
    expect(step({ ...kit, at: [76, 65, 12], food: 11 }).call.skill).toBe('chop_tree');
    expect(step({ ...kit, at: [76, 65, 12], inventory: { ...inventory, 'minecraft:oak_log': 1 } })
      .call).toMatchObject({ skill: 'go_to', args: { x: 0, z: 2 } });
    const stocked = { ...inventory, 'minecraft:oak_planks': 2, 'minecraft:rabbit': 3 };
    expect(step({ ...kit, inventory: stocked }).key).toBe('craft:minecraft:wooden_hoe');
    expect(step({ ...kit, inventory: { ...stocked, 'minecraft:wooden_hoe': 1 } }).key).toBe('farm:new');
  });

  it('distinguishes unchanged, advancing, blocked and bare rows', () => {
    const { memory } = household();
    memory.farm = { centre: [13, 63, 5], tendedDay: 10, lastHarvest: 0 };
    const field = memory.farm;
    recordFieldSurvey(field, { growing: 3, cropAge: 3 }, 100);
    recordFieldSurvey(field, { growing: 3, cropAge: 3 }, 9000);
    expect(field).toMatchObject({ checkedTick: 9000, growth: { advancedAt: 100 } });
    recordFieldSurvey(field, { growing: 3, cropAge: 4 }, 10_000);
    expect(field.growth?.advancedAt).toBe(10_000);
    recordFieldSurvey(field, { growing: 2, cropAge: 7, skipped: 1 }, 10_100);
    expect(field.checkedTick).toBeUndefined();
    recordFieldSurvey(field, { growing: 0, cropAge: 0 }, 10_200);
    expect(field.growth).toBeUndefined();
  });

  it('uses real bone meal when desperate and tries an alternative way home at dusk', () => {
    const { memory, step, frame } = household();
    memory.farm = { centre: [15, 59, 7], tendedDay: 9, lastHarvest: 8, growing: 4 };
    expect(step({ inventory: { 'minecraft:bone': 1 } }).call.args?.item).toBe('minecraft:bone_meal');
    expect(step({ inventory: { 'minecraft:bone_meal': 3 } }).call.args?.fertilize).toBe(true);
    memory.blocked.go_home = { count: 1, until: 50_000 };
    expect(step({ at: [15, 60, 8], time: { ...frame.time, timeOfDay: 11700 } })).toMatchObject({
      key: 'shelter:hut', call: { args: { x: 0, y: 65, z: 2, reach: 0 } },
    });
  });
  it('plants the first seeds even when the last meal is gone, without losing the evening shelter window', () => {
    const { step, frame, memory } = household();
    const inventory = { 'minecraft:stone_hoe': 1, 'minecraft:wheat_seeds': 2 };
    expect(step({ inventory })).toMatchObject({ key: 'farm:new', call: { args: { findShore: true } } });
    expect(step({ inventory, time: { ...frame.time, timeOfDay: 11800 } }).call.skill).toBe('rest');
    memory.home.repair = { need: 'minecraft:cobblestone', count: 1 };
    expect(step({ inventory }).key).not.toBe('farm:new');
  });

  it('keeps the first growing crop loaded before starvation, ignoring distant tracks but following nearby food', () => {
    const { step, memory } = household();
    memory.farm = { centre: [13, 63, 5], tendedDay: 10, lastHarvest: 0, growing: 4, checkedTick: 151_000,
      growth: { age: 6, advancedAt: 150_000 } };
    memory.sightings = [{ type: 'minecraft:pig', tick: 140_000, count: 1, at: [111, 64, 2] }];
    expect(step().key).toBe('farm:wait');
    expect(step({ at: [12, 64, 4] })).toMatchObject({ key: 'go_home', call: { args: { reach: 0 } } });
    expect(step({ sightings: [{ type: 'minecraft:cow', at: [15, 64, 0], count: 1 }] }).call.skill).toBe('hunt');
    expect(step({ inventory: { 'minecraft:wheat': 3 } }).call.args?.item).toBe('minecraft:bread');
    expect(lifeMemorySchema.parse(memory).farm?.growth?.age).toBe(6);
    memory.farm.growth!.advancedAt = 2_000;
    expect(step().key).not.toBe('farm:wait');
  });

  it('can replant an empty field before attempting to reach distant animals', () => {
    const { memory, step } = household();
    memory.farm = { centre: [11, 63, 9], tendedDay: 9, lastHarvest: 7, growing: 0, checkedTick: 138_000 };
    const inventory = { 'minecraft:stone_hoe': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:oak_planks': 5 };
    expect(step({ inventory }).key).toBe('mine:grass');
    expect(step({ inventory: { ...inventory, 'minecraft:wheat_seeds': 2 } }).key).toBe('farm');
    expect(step({ food: 2, health: 2, inventory }).key).not.toBe('mine:grass');
  });
});
