// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decide } from './brain';
import { freshMemory, lifeMemorySchema } from './memory';
import { homeSummary, recordHouseBlocks, recordLight, recordRenovation, recordRug, renovationStep, ShelterWatch } from './renovation';
import type { Observation, SkillCall } from './protocol';

function stable() {
  const memory = freshMemory('hillside');
  memory.home = { builtAt: 'today', origin: [0, 63, 0], door: [0, 64, 0], inside: [0, 64, 2],
    facing: 'north', craftingTable: [1, 64, 2], furnace: [1, 64, 1], chest: [1, 64, 3], bed: [-1, 64, 3], checkedTick: 99_900 };
  memory.stats = { ...memory.stats, nights: 2, harvests: 1, built: 1 };
  memory.farm = { centre: [9, 63, 7], tendedDay: 6, lastHarvest: 6, growing: 5 };
  const obs: Observation = { present: true, health: 20, food: 17, freeSlots: 10, at: [0, 64, 2], bed: [-1, 64, 3],
    time: { day: 6, tick: 100_000, timeOfDay: 2400, raining: false, thundering: false },
    inventory: { 'minecraft:bread': 3, 'minecraft:birch_log': 16, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_axe': 1,
      'minecraft:stone_sword': 1, 'minecraft:cobblestone': 23, 'minecraft:torch': 10 } };
  const ctx = { tableNearby: true, canPlaceTable: true, blocked: () => false };
  const step = (change: Partial<Observation> = {}) => renovationStep(memory, { ...obs, ...change }, ctx);
  const call: SkillCall = { skill: 'renovate', args: { x: 0, y: 63, z: 0, phase: 2, style: 'hip', facing: 'north' } };
  const facts = { site: [0, 63, 0], style: 'hip', span: 0, wing: '', target: 2, stage: 2, placed: 14, total: 20, needs: {} };
  return { memory, obs, step, call, facts };
}

describe('home improvements', () => {
  it('rebuilds a missing workbench from the pack in a repaired hut before outings', () => {
    const { memory, obs } = stable();
    memory.home.craftingTable = null;
    memory.home.bed = null;
    const frame = { ...obs, dimension: 'minecraft:overworld', bed: undefined, threats: [],
      inventory: { 'minecraft:spruce_planks': 11, 'minecraft:bread': 1 } };
    const next = (extra: Partial<Observation> = {}) => decide({ obs: { ...frame, ...extra }, memory,
      now: 10_000, ownerFresh: false, request: null });
    memory.home.spots = { craftingTable: [1, 64, 2] };
    expect(next().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:crafting_table', stationary: true } });
    expect(next({ inventory: { ...frame.inventory, 'minecraft:crafting_table': 1 } })).toMatchObject({
      key: 'repair_hut', call: { skill: 'build_hut', args: { x: 0, y: 63, z: 0, facing: 'north' } } });
    expect(next({ food: 8 }).call.skill).toBe('eat');
    expect(next({ at: [6, 64, 6] }).label).not.toBe('补做屋里的工作台');
    expect(next({ threats: [{ type: 'minecraft:creeper', distance: 4 }] }).call.skill).not.toBe('craft');
  });

  it('accepts only block light measured in this hut with a surviving workbench wall torch', () => {
    const { memory } = stable();
    const call: SkillCall = { skill: 'light_hut', args: { x: 0, y: 63, z: 0, facing: 'north' } };
    const facts = { site: [0, 63, 0], checked: 6, minBlockLight: 10, houseBlocks: [[3, 2, 2, 1, 'wall_torch']] };
    for (const update of [{ checked: 0 }, { minBlockLight: 0 }, { minBlockLight: 16 },
      { site: [0, 64, 0] }, { houseBlocks: [[4, 2, 2, 1, 'wall_torch']] }])
      expect(recordLight(memory, call, { ok: true, progress: true, facts: { ...facts, ...update } })).toBe(false);
    expect(memory.home.survey).toBeUndefined();
    expect(recordLight(memory, call, { ok: true, progress: true, facts })).toBe(true);
    expect(memory.home.survey?.base).toEqual(facts.houseBlocks);
  });

  it('lights the first shelter from local surplus before the next outing even without a bed', () => {
    const { memory, obs } = stable();
    memory.home.bed = null;
    const frame = { ...obs, dimension: 'minecraft:overworld', bed: undefined, threats: [] };
    const next = (extra: Partial<Observation> = {}) => decide({ obs: { ...frame, ...extra }, memory,
      now: 10_000, ownerFresh: false, request: null });
    recordHouseBlocks(memory, { origin: [0, 63, 0], houseBlocks: [[4, 2, 2, 1, 'oak_planks'], [3, 1, 2, 1, 'crafting_table']] });
    expect(next().call).toEqual({ skill: 'light_hut', args: { x: 0, y: 63, z: 0, facing: 'north' } });
    const fuel = { 'minecraft:oak_log': 4, 'minecraft:oak_planks': 6, 'minecraft:stick': 2 };
    expect(next({ inventory: fuel }).call).toMatchObject({ skill: 'smelt', args: { items: ['#minecraft:logs_that_burn'], count: 1 } });
    expect(next({ inventory: { ...fuel, 'minecraft:charcoal': 1 } }).call).toMatchObject({
      skill: 'craft', args: { item: 'minecraft:torch', stationary: true } });
    expect(next({ inventory: { ...fuel, 'minecraft:oak_log': 1, 'minecraft:oak_planks': 1 } }).call.skill).not.toBe('smelt');
    expect(next({ health: 5, food: 5 }).call.skill).toBe('eat');
    expect(next({ threats: [{ type: 'minecraft:creeper', distance: 5 }] }).call.skill).not.toBe('light_hut');
    expect(next({ at: [3, 64, 1] }).call.skill).not.toBe('light_hut');
    recordHouseBlocks(memory, { origin: [0, 63, 0], houseBlocks: [[3, 2, 2, 1, 'wall_torch']] });
    expect(next().call.skill).not.toBe('light_hut');
  });

  it('uses only spare matching wool for a short rug after the roof, and resumes from a real partial placement', () => {
    const { memory, obs, step, call, facts } = stable();
    memory.stats.nights = 9;
    memory.stats.harvests = 7;
    const room = [[1, 1, 2, 1, 'white_bed'], [1, 1, 3, 1, 'white_bed'], [2, 0, 1, 1, 'dirt'],
      [2, 0, 2, 1, 'grass_block'], [2, 0, 3, 1, 'oak_planks']];
    const rug = [2, 1, 1, 1, 'brown_carpet'];
    const inspect = (...more: (string | number)[][]) => recordHouseBlocks(memory,
      { site: memory.home.origin, houseBlocks: [...room, ...more] });
    const withWool = { inventory: { ...obs.inventory, 'minecraft:brown_wool': 2 }, threats: [], dimension: 'minecraft:overworld' };
    const item = (extra: Partial<Observation> = {}) => {
      const next = step({ ...withWool, ...extra });
      return next && 'call' in next ? next.call : null;
    };
    expect(recordRenovation(memory, call, { ok: true, facts }, 50_000)).toBe(true);
    inspect();
    expect(item()?.args?.item).not.toBe('minecraft:brown_carpet');
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 3 } },
      { ok: true, facts: { ...facts, stage: 3, target: 3 } }, 60_000)).toBe(true);
    expect(item()).toMatchObject({ skill: 'craft', args: { item: 'minecraft:brown_carpet', count: 3, stationary: true } });
    expect(item({ inventory: { ...obs.inventory, 'minecraft:brown_wool': 1, 'minecraft:white_wool': 1 } })?.args?.item)
      .not.toBe('minecraft:brown_carpet');
    expect(item({ food: 9 })).toBeNull();
    expect(item({ threats: [{ type: 'minecraft:creeper', distance: 5 }] })).toBeNull();
    const ready = { inventory: { ...obs.inventory, 'minecraft:brown_carpet': 3 } };
    const lay = item(ready)!;
    expect(lay).toMatchObject({ skill: 'lay_rug', args: { x: 0, y: 63, z: 0, facing: 'north', item: 'minecraft:brown_carpet' } });
    const report = { site: memory.home.origin, houseBlocks: [...room, rug, [2, 1, 2, 1, 'brown_carpet']] };
    expect(recordRug(memory, lay, { ok: true, facts: { ...report, site: [1, 63, 0] } })).toBe(false);
    expect(recordRug(memory, lay, { ok: true, facts: { placed: 2 } })).toBe(false);
    expect(recordRug(memory, lay, { ok: false, facts: report })).toBe(false);
    expect(memory.home.survey?.rugStage).toBeUndefined();
    inspect(rug);
    expect(item({ inventory: { ...obs.inventory, 'minecraft:brown_carpet': 1 } })?.skill).toBe('lay_rug');
    expect(item({ inventory: { ...obs.inventory, 'minecraft:green_carpet': 3 } })?.skill).not.toBe('lay_rug');
    expect(recordRug(memory, lay, { ok: true, facts: report })).toBe(true);
    expect(item(ready)?.skill).not.toBe('lay_rug');
    expect(homeSummary(memory, ready.inventory)?.blocks).toContainEqual([2, 1, 2, 3, 'brown_carpet']);
    const later = lifeMemorySchema.parse(memory);
    later.home.renovation!.stage = 5;
    recordHouseBlocks(later, report);
    expect(homeSummary(later, ready.inventory)?.blocks).toContainEqual([2, 1, 2, 3, 'brown_carpet']);
    inspect([2, 1, 2, 1, 'chest']);
    expect(item(ready)?.skill).not.toBe('lay_rug');
    inspect();
    memory.home.bed = null;
    expect(item(ready)?.skill).not.toBe('lay_rug');
    expect(item()?.args?.item).not.toBe('minecraft:brown_carpet');
  });

  it('uses enough leftover terracotta for a flat roof, then keeps that choice on repair', () => {
    const { memory, obs, step, call, facts } = stable();
    const inventory = { ...obs.inventory, 'minecraft:terracotta': 12, 'minecraft:orange_terracotta': 15,
      'minecraft:red_glazed_terracotta': 64 };
    expect(step({ inventory })).toMatchObject({ call: { args: { style: 'hip' } } });
    inventory['minecraft:orange_terracotta']++;
    expect(step({ inventory })).toMatchObject({ call: { args: { style: 'terrace' } } });
    expect(step({ inventory: { ...inventory, 'minecraft:bread': 0 } })).toBeNull();
    const chosen = { ...call, args: { ...call.args, style: 'terrace' } };
    expect(recordRenovation(memory, chosen, { ok: true, facts: { ...facts, style: 'terrace' } }, 1)).toBe(true);
    memory.stats.nights = 6;
    memory.stats.harvests = 4;
    expect(homeSummary(memory, inventory)?.next).toContain('晒台');
    expect(step()).toMatchObject({ label: '搭陶土晒台', call: { args: { style: 'terrace', phase: 3 } } });
    const next = { ...chosen, args: { ...chosen.args, phase: 3 } };
    expect(recordRenovation(memory, next, { ok: false, kind: 'material',
      facts: { ...facts, placed: 0, style: 'terrace', target: 3, needs: { clay: 17 } } }, 2)).toBe(true);
    expect(lifeMemorySchema.parse(memory).home.renovation?.needs.clay).toBe(17);
    expect(step({ inventory: { ...inventory, 'minecraft:orange_terracotta': 3 } })).toMatchObject({
      call: { skill: 'mine', args: { blocks: ['#minecraft:terracotta'], count: 2 } } });
    expect(step({ inventory })).toMatchObject({ call: { skill: 'renovate', args: { phase: 3, style: 'terrace' } } });
  });

  it('remembers an unfinished foundation until the same site passes reinspection', () => {
    const { memory, step, obs } = stable();
    const facts = { origin: memory.home.origin, houseBlocks: [[0, 0, 0, 1, 'red_sand']] };
    recordHouseBlocks(memory, { ...facts, floorHoles: 2 });
    expect(homeSummary(lifeMemorySchema.parse(memory), obs.inventory!)?.next).toContain('地基还缺 2 格');
    expect(step()).toBeNull();
    recordHouseBlocks(memory, { ...facts, floorHoles: 0, origin: [1, 63, 0] });
    expect(step()).toBeNull();
    recordHouseBlocks(memory, { ...facts, floorHoles: 0 });
    expect(step()).toMatchObject({ call: { skill: 'renovate' } });
  });

  it('uses two spare slots to craft the last bench, one to build and more to gather', () => {
    const { memory, obs, step, call, facts } = stable();
    memory.stats.nights = 12;
    memory.stats.harvests = 7;
    const deck = { wing: 'right', span: 1 };
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 4 } }, {
      ok: false, kind: 'material', facts: { ...facts, ...deck, stage: 3, target: 4, placed: 0,
        needs: { plank: 5, log: 4, stone: 3, table: 1, light: 1 } },
    }, 1)).toBe(true);
    const inventory = { ...obs.inventory, 'minecraft:crafting_table': 1, 'minecraft:birch_planks': 8 };
    expect(step({ freeSlots: 2 })).toBeNull();
    const ready = { ...obs.inventory, 'minecraft:birch_planks': 36, 'minecraft:wheat': 295, 'minecraft:wheat_seeds': 545 };
    expect(step({ freeSlots: 2, inventory: ready })).toMatchObject({ call: { skill: 'craft',
      args: { item: 'minecraft:crafting_table', count: 1 } } });
    expect(step({ freeSlots: 1, inventory: ready })).toBeNull();
    expect(step({ freeSlots: 1, inventory })).toMatchObject({ call: { skill: 'renovate', args: { phase: 4, ...deck } } });
    expect(step({ freeSlots: 0, inventory })).toBeNull();
    expect(step({ freeSlots: 1, inventory, at: [0, 64, 23] })).toBeNull();
    expect(step({ freeSlots: 2, inventory })).toMatchObject({ call: { skill: 'renovate', args: { phase: 4, ...deck } } });
  });

  it('reserves full stone batches for the missing slabs and supplies both porch lights', () => {
    const { memory, obs, step, call, facts } = stable();
    memory.stats.nights = 7;
    memory.stats.harvests = 5;
    const needs = { slab: 12, stone: 4, light: 2 };
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 3 } },
      { ok: false, kind: 'material', facts: { ...facts, placed: 0, target: 3, needs } }, 1)).toBe(true);
    const inv = { ...obs.inventory, 'minecraft:torch': 1, 'minecraft:stick': 3, 'minecraft:coal': 1,
      'minecraft:cobblestone': 9, 'minecraft:cobblestone_slab': 5 };
    expect(step({ inventory: inv })).toMatchObject({ call: { skill: 'mine', args: { count: 3 } } });
    inv['minecraft:cobblestone']++;
    expect(step({ inventory: inv })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:cobblestone_slab', count: 7 } } });
    inv['minecraft:cobblestone_slab'] = 12;
    inv['minecraft:cobblestone'] = 4;
    expect(step({ inventory: inv })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:torch' } } });
    inv['minecraft:torch']++;
    expect(step({ inventory: inv })).toMatchObject({ call: { skill: 'renovate', args: { phase: 3 } } });
  });

  it('returns to the original workshop after fixing a roof and restarting', () => {
    const { memory, call, step, facts } = stable();
    memory.stats.nights = 12;
    memory.stats.harvests = 10;
    const deck = { wing: 'left', span: 3 };
    const stage4 = { ...call, args: { ...call.args, phase: 4 } };
    expect(recordRenovation(memory, stage4, { ok: true, facts: { ...facts, ...deck, target: 4, stage: 4 } }, 1)).toBe(true);
    expect(recordRenovation(memory, stage4, { ok: false, kind: 'target', reason: 'earlier_phase_missing',
      facts: { ...facts, target: 4, placed: 0, needs: { slab: 2 } } }, 16_000)).toBe(true);
    expect(step()).toMatchObject({ call: { args: { phase: 3 } } });
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 3 } },
      { ok: true, facts: { ...facts, target: 3, stage: 3 } }, 25_000)).toBe(true);
    memory.home = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory))).home;
    expect(step()).toMatchObject({ call: { args: { phase: 4, ...deck } } });
    expect(recordRenovation(memory, stage4, { ok: true,
      facts: { ...facts, ...deck, wing: 'right', target: 4, stage: 4 } }, 60_000)).toBe(false);
  });

  it('preserves the measured exterior when the interior is checked and rejects unrelated blocks', () => {
    const { memory, call, facts } = stable();
    const houseBlocks = [[2, 1, 0, 1, 'oak_door']];
    const additions = [[4, 2, -1, 2, 'birch_log']];
    expect(recordRenovation(memory, call, { ok: true, facts: { ...facts, houseBlocks, additions } }, 1)).toBe(true);
    recordHouseBlocks(memory, { origin: facts.site, houseBlocks: [[4, 3, 0, 1, 'oak_planks']] });
    recordHouseBlocks(memory, { origin: facts.site, houseBlocks: [[6, 2, 0, 1, 'stone']] });
    recordHouseBlocks(memory, { origin: [50, 63, 0], houseBlocks });
    const loaded = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
    expect(homeSummary(loaded, {})?.blocks).toEqual([[4, 3, 0, 1, 'oak_planks'], ...additions]);
    loaded.home.origin = [8, 63, 4];
    expect(homeSummary(loaded, {})?.blocks).toBeUndefined();
  });

  it('counts an observed night in the hut separately from sleep, ignoring visits, gaps and skipped time', () => {
    const { memory, obs } = stable();
    memory.home.bed = null;
    const watch = new ShelterWatch();
    function stay(day: number, change: Partial<Observation> = {}, gap = false, fast = false) {
      for (let t = 13_000; t <= 22_000; t += 500) {
        if (gap && t >= 16_000 && t <= 19_000) continue;
        const seen = watch.observe(memory, { ...obs, bed: undefined, dimension: 'minecraft:overworld', sky: false,
          time: { ...obs.time, day, timeOfDay: t, tick: day * 24_000 + (fast ? t / 10 : t) },
          ...(t === 18_000 ? change : {}) });
        if (seen) memory.home.residence = seen;
      }
    }
    stay(1); stay(1);
    expect(memory.home.residence).toEqual({ site: memory.home.origin, nights: 1, day: 1 });
    stay(2, { at: [0, 64, 0] });
    stay(3, { sleeping: true });
    stay(4, { sky: true });
    stay(5, { dimension: 'minecraft:the_nether' });
    stay(6, {}, true);
    stay(7, {}, false, true);
    stay(8);
    expect(lifeMemorySchema.parse(memory).home.residence).toEqual({ site: memory.home.origin, nights: 2, day: 8 });
    memory.home.origin = [1, 63, 1];
    stay(9);
    expect(memory.home.residence?.nights).toBe(1);
  });

  it('can add a porch and roof on a thriving woolless farm while reserving the workshop for a real bed', () => {
    const { memory, obs, step, call, facts } = stable();
    memory.home.bed = null;
    memory.stats.nights = 0;
    memory.stats.harvests = 9;
    memory.farm!.growing = 12;
    memory.pantry = { at: memory.home.chest!, bread: 6 };
    obs.bed = undefined;
    obs.threats = [];
    obs.fibres = { sheep: false, spider: false, loose: false };
    memory.home.residence = { site: memory.home.origin!, nights: 5, day: 5 };
    const choose = (extra: Partial<Observation> = {}) => decide({ obs: { ...obs, ...extra }, memory, now: 10_000,
      ownerFresh: false, request: null });
    expect(choose().call.args?.seekPasture).toBe(true);
    memory.home.residence.nights = 6;
    expect(choose().call.args?.seekPasture).toBe(true);
    memory.blocked.explore = { count: 1, until: 20_000 };
    expect(choose().call).toMatchObject({ skill: 'renovate', args: { phase: 2, reserveBed: true } });
    expect(choose({ inventory: { ...obs.inventory, 'minecraft:white_wool': 3 } }).call.skill).toBe('craft');
    expect(choose({ fibres: { sheep: true, spider: false, loose: false } }).key).toBe('hunt:sheep');
    expect(step({ inventory: { 'minecraft:bread': 1 } })).toBeNull();
    expect(step({ at: [20, 64, 2] })).toBeNull();
    expect(recordRenovation(memory, call, { ok: true, facts }, 50_000)).toBe(true);
    delete memory.blocked.explore;
    expect(choose().call.args?.seekPasture).toBe(true);
    memory.home.residence.nights = 12;
    expect(step()).toMatchObject({ call: { skill: 'renovate', args: { phase: 3, reserveBed: true } } });
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 3 } },
      { ok: true, facts: { ...facts, target: 3, stage: 3 } }, 70_000)).toBe(true);
    memory.home.residence.nights = 12;
    expect(homeSummary(memory, obs.inventory!)?.next).toBe('先安好床');
    expect(step()).toBeNull();
    expect(memory.stats.nights).toBe(0);
  });

  it('waits for a bed, meals, harvests and daylight, and gives field work precedence', () => {
    const { memory, obs, step } = stable();
    const choose = () => decide({ obs, memory, now: 10_000, ownerFresh: false, request: null });
    expect(choose().call).toMatchObject({ skill: 'renovate', args: { phase: 2, style: 'hip' } });
    for (const condition of [{ food: 12 }, { health: 10 }, { freeSlots: 1 }, { inventory: { 'minecraft:bread': 1 } },
      { time: { ...obs.time, timeOfDay: 8900 } }, { threats: [{ type: 'minecraft:creeper', distance: 11 }] }]) {
      expect(step(condition)).toBeNull();
    }
    memory.farm!.tendedDay--;
    expect(choose().call.skill).toBe('farm');
    memory.farm!.tendedDay++;
    memory.stats.nights--;
    expect(step()).toBeNull();
    memory.stats.nights++;
    memory.stats.harvests--;
    expect(step()).toBeNull();
    memory.stats.harvests++;
    memory.home.bed = null;
    expect(step()).toBeNull();
  });

  it('rechecks a stone bill with spare clay and gathers only nearby timber for lights without a bed', () => {
    const { memory, obs, step, call, facts } = stable();
    memory.stats.harvests = 6;
    memory.home.bed = null;
    memory.home.residence = { site: memory.home.origin!, nights: 12, day: 5 };
    memory.farm!.growing = 15;
    memory.pantry = { at: memory.home.chest!, bread: 8 };
    obs.bed = undefined;
    obs.fibres = { sheep: false, spider: false, loose: false };
    obs.threats = [];
    obs.inventory = { 'minecraft:oak_log': 2, 'minecraft:oak_planks': 4, 'minecraft:bread': 3,
      'minecraft:orange_terracotta': 74, 'minecraft:cobblestone': 1 };
    const terrace = { ...call, args: { ...call.args, style: 'terrace' } };
    expect(recordRenovation(memory, terrace, { ok: false, kind: 'material', facts: {
      ...facts, placed: 0, stage: 1, style: 'terrace', needs: { stone: 4, log: 4, clay: 2, plank: 2 } } }, 1)).toBe(true);
    expect(step()).toMatchObject({ call: { skill: 'renovate', args: { style: 'terrace', reserveBed: true } } });
    const noPlanks = { ...obs.inventory, 'minecraft:oak_planks': 0 };
    expect(step({ inventory: noPlanks })).toMatchObject({ call: { skill: 'renovate', args: { phase: 2, style: 'terrace' } } });
    expect(step({ inventory: { ...noPlanks, 'minecraft:orange_terracotta': 10 } }))
      .toMatchObject({ call: { skill: 'chop_tree', args: { radius: 24 } } });
    const roof = { ...terrace, args: { ...terrace.args, phase: 3 } };
    expect(recordRenovation(memory, roof, { ok: false, kind: 'material', facts: {
      ...facts, placed: 0, target: 3, total: 46, style: 'terrace', needs: { light: 4, clay: 21 } } }, 5)).toBe(true);
    expect(step()).toMatchObject({ call: { skill: 'chop_tree', args: { radius: 24 } } });
    expect(step({ time: { ...obs.time, timeOfDay: 4500 } })).toBeNull();
    expect(step({ fibres: { sheep: true, spider: false, loose: false } })).toBeNull();
    expect(step({ at: [25, 64, 0] })).toBeNull();
    memory.home.localTimberDay = obs.time.day - 1;
    expect(step()).toBeNull();
    const inventory = { ...obs.inventory, 'minecraft:oak_log': 6, 'minecraft:stick': 4 };
    expect(step({ inventory })).toMatchObject({ call: { skill: 'smelt', args: { x: 1, y: 64, z: 1, count: 1 } } });
    expect(step({ inventory, at: [6, 64, 2] })).toBeNull();
  });

  it('keeps a whole log for the bed and uses a nearby bush for the torch sticks on a clay roof', () => {
    const { memory, obs, step, call, facts } = stable();
    memory.stats.harvests = 6;
    memory.home.bed = null;
    memory.home.residence = { site: memory.home.origin!, nights: 14, day: 5 };
    memory.farm!.growing = 12;
    memory.pantry = { at: memory.home.chest!, bread: 12 };
    obs.bed = undefined;
    obs.fibres = { sheep: false, spider: false, loose: false };
    obs.threats = [];
    const inventory: Record<string, number> = { 'minecraft:bread': 6, 'minecraft:oak_log': 2, 'minecraft:oak_planks': 2,
      'minecraft:oak_door': 2, 'minecraft:orange_terracotta': 63, 'minecraft:white_wool': 2 };
    const roof = { ...call, args: { ...call.args, style: 'terrace', phase: 3 } };
    expect(recordRenovation(memory, roof, { ok: false, kind: 'material', facts: { ...facts,
      placed: 0, stage: 2, target: 3, style: 'terrace', total: 46, needs: { light: 4, clay: 21 } } }, 5)).toBe(true);
    expect(step({ inventory })).toMatchObject({ call: { skill: 'mine', args: { kindling: true } } });
    expect(step({ inventory, time: { ...obs.time, timeOfDay: 4500 } })).toBeNull();
    expect(step({ inventory: { ...inventory, 'minecraft:oak_door': 0 } })).toMatchObject({ call: { skill: 'chop_tree' } });
    expect(step({ inventory: { ...inventory, 'minecraft:orange_terracotta': 25 } })).toMatchObject({ call: { skill: 'chop_tree' } });
    inventory['minecraft:stick'] = 1;
    expect(step({ inventory })).toMatchObject({ call: { skill: 'smelt', args: { count: 1 } } });
    inventory['minecraft:oak_log'] = 1;
    inventory['minecraft:oak_planks'] = 1;
    expect(step({ inventory })).toMatchObject({ call: { skill: 'chop_tree' } });
    inventory['minecraft:charcoal'] = 1;
    expect(step({ inventory })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:torch' } } });
    delete inventory['minecraft:charcoal'];
    delete inventory['minecraft:stick'];
    inventory['minecraft:torch'] = 4;
    expect(step({ inventory })).toMatchObject({ call: { skill: 'renovate', args: { phase: 3, reserveBed: true } } });
  });

  it('uses a server bill, locks in the style and waits between stages even after restart', () => {
    const { memory, obs, step, call, facts } = stable();
    const report = { ok: false, kind: 'material' as const, facts: { ...facts, placed: 0, stage: 1, needs: { plank: 10, stone: 4, log: 4 } } };
    expect(recordRenovation(memory, call, report, obs.time.tick)).toBe(true);
    const inv = { ...obs.inventory, 'minecraft:oak_log': 32 };
    expect(step({ inventory: inv })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:oak_planks', count: 12 } } });
    expect(step({ inventory: { ...inv, 'minecraft:oak_planks': 12 } })).toMatchObject({ call });
    expect(homeSummary(memory, inv)).toMatchObject({ stage: 1, width: 5, depth: 5 });
    expect(recordRenovation(memory, call, { ok: true, facts }, obs.time.tick)).toBe(true);
    memory.stats.nights = 9;
    memory.stats.harvests = 8;
    expect(step()).toBeNull();
    memory.home = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory))).home;
    expect(homeSummary(memory, inv)).toMatchObject({ stage: 2, style: 'hip', width: 5, depth: 7 });
    obs.time.tick += 15_000;
    expect(step({ inventory: inv })).toMatchObject({ call: { args: { phase: 3, style: 'hip' } } });
  });

  it('does not credit a different site, interrupted work or a partial roof', () => {
    const { memory, call, facts } = stable();
    expect(recordRenovation(memory, call, { ok: true, facts: { ...facts, site: [1, 63, 0] } }, 1)).toBe(false);
    expect(recordRenovation(memory, call, { kind: 'interrupted', facts }, 2)).toBe(false);
    expect(recordRenovation(memory, call, { ok: true, progress: true, facts: { ...facts, needs: { plank: 1 } } }, 3)).toBe(false);
    expect(recordRenovation(memory, call, { ok: true, progress: true, facts: { ...facts, stage: 4 } }, 4)).toBe(false);
    expect(memory.home.renovation).toBeUndefined();
  });

  it('allows only one well-provisioned timber trip per day and checks supplies before coming home', () => {
    const { memory, obs, call, facts } = stable();
    const report = { ok: false, kind: 'material' as const, facts: { ...facts, placed: 0, stage: 1, needs: { log: 4 } } };
    expect(recordRenovation(memory, call, report, obs.time.tick)).toBe(true);
    const ctx = { tableNearby: false, canPlaceTable: true, blocked: (key: string) => key === 'chop_tree' };
    const here = { ...obs, inventory: { 'minecraft:bread': 3 } };
    memory.explore = { yaw: -63, trips: 17, at: [48, 67, 23] };
    expect(renovationStep(memory, here, ctx)).toMatchObject({ call: { skill: 'explore', args: { distance: 96, seekTrees: true } } });
    memory.home.timberDay = obs.time.day;
    expect(renovationStep(memory, here, ctx)).toBeNull();
    const there: Observation = { ...here, at: [60, 67, 16] };
    expect(renovationStep(memory, there, { ...ctx, blocked: () => false })).toMatchObject({ call: { skill: 'chop_tree' } });
    expect(renovationStep(memory, { ...there, at: [92, 67, 12] }, { ...ctx, blocked: () => false }))
      .toMatchObject({ call: { skill: 'chop_tree', args: { radius: 40 } } });
    expect(renovationStep(memory, there, ctx)).toMatchObject({ call: { skill: 'go_to', args: { reach: 0, x: 0, z: 2 } } });
  });

  it('reflects the actual span and side of the covered deck, then forgets it at a new address', () => {
    const { memory, call, facts } = stable();
    const finished = { ...facts, wing: 'back', span: 2, target: 4, stage: 4, placed: 29, total: 63 };
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 4 } }, { ok: true, facts: finished }, 11)).toBe(true);
    expect(homeSummary(memory, {})).toMatchObject({ width: 5, depth: 9, wing: 'back', stage: 4, progress: null });
    memory.home.origin = [10, 63, 10];
    expect(homeSummary(memory, {})).toMatchObject({ width: 5, depth: 5, stage: 1, style: null });
  });

  it('keeps a one-block gallery between a hill and a house across a restart', () => {
    const { memory, call, facts } = stable();
    const phase4 = { ...call, args: { ...call.args, phase: 4 } };
    const finished = { ...facts, wing: 'right', span: 1, target: 4, stage: 4, placed: 16, total: 64 };
    expect(recordRenovation(memory, phase4, { ok: true, facts: finished }, 44)).toBe(true);
    const loaded = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
    expect(homeSummary(loaded, {})).toMatchObject({ width: 6, depth: 7, wing: 'right', stage: 4 });
    expect(recordRenovation(memory, phase4, { ok: true, facts: { ...finished, span: 0 } }, 45)).toBe(false);
  });

  it('keeps the existing workshop footprint and waits for the farm to support a granary', () => {
    const { memory, obs, call, facts, step } = stable();
    const deck = { wing: 'left', span: 4 };
    const ready = { ...facts, ...deck, target: 4, stage: 4, placed: 51, total: 97 };
    expect(recordRenovation(memory, { ...call, args: { ...call.args, phase: 4 } }, { ok: true, facts: ready }, 80_000)).toBe(true);
    memory.stats.nights = 12;
    memory.stats.harvests = 9;
    memory.pantry = { at: memory.home.chest!, bread: 12 };
    expect(step()).toBeNull();
    memory.stats.harvests++;
    const survey = { ...call, args: { ...call.args, ...deck, phase: 5 } };
    expect(step()).toMatchObject({ call: survey });
    const needs = { ...ready, target: 5, total: 101, placed: 0, needs: { barrel: 1, window: 3 } };
    expect(recordRenovation(memory, survey, { ok: false, kind: 'material', facts: needs }, obs.time.tick)).toBe(true);
    const kit = { ...obs.inventory, 'minecraft:birch_planks': 16, 'minecraft:stick': 3 };
    expect(step({ inventory: kit })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:birch_slab' } } });
    expect(step({ inventory: { ...kit, 'minecraft:birch_slab': 6 } }))
      .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:barrel' } } });
    const supplies = { ...kit, 'minecraft:barrel': 1 };
    expect(step({ inventory: supplies })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:birch_fence' } } });
    // Day 197 in 870032930. A stock of 574 seeds left just two slots.
    const packed = { ...supplies, 'minecraft:birch_planks': 3, 'minecraft:oak_log': 10, 'minecraft:birch_log': 9,
      'minecraft:stick': 2, 'minecraft:wheat_seeds': 574, 'minecraft:hay_block': 22 };
    const boards = { ...packed, 'minecraft:birch_planks': 7 };
    const finished = { ...packed, 'minecraft:birch_fence': 3, 'minecraft:stick': 0 };
    expect(step({ freeSlots: 2, inventory: packed })).toMatchObject({ call: { skill: 'craft',
      args: { item: 'minecraft:birch_planks', count: 4 } } });
    expect(step({ freeSlots: 2, inventory: boards })).toMatchObject({ call: { skill: 'craft',
      args: { item: 'minecraft:birch_fence', count: 3 } } });
    expect(step({ freeSlots: 2, inventory: { ...packed, 'minecraft:birch_log': 0 } })).toBeNull();
    expect(step({ freeSlots: 1, inventory: packed })).toBeNull();
    expect(step({ freeSlots: 1, inventory: finished })).toMatchObject({ call: survey });
    expect(step({ freeSlots: 0, inventory: finished })).toBeNull();
    expect(step({ freeSlots: 2, inventory: boards, at: [0, 64, 36] })).toBeNull();
    expect(step({ freeSlots: 2, inventory: { ...packed, 'minecraft:red_sand': 9 } })).toBeNull();
    expect(step({ inventory: { ...supplies, 'minecraft:red_sand': 5 } }))
      .toMatchObject({ call: { skill: 'smelt', args: { items: ['minecraft:red_sand'], count: 3 } } });
    expect(step({ inventory: { ...supplies, 'minecraft:glass': 3 } })).toMatchObject({ call: survey });
    expect(step({ inventory: { ...supplies, 'minecraft:spruce_fence': 3 } })).toMatchObject({ call: survey });
    expect(step({ threats: [{ type: 'minecraft:zombie', distance: 6 }] })).toBeNull();
    expect(homeSummary(memory, supplies)).toMatchObject({ width: 9, depth: 7, stage: 4, target: 5, wing: 'left' });
    const fake = { ...needs, stage: 5, placed: 4, needs: {} };
    expect(recordRenovation(memory, survey, { ok: true, facts: fake }, 120_000)).toBe(false);
    expect(recordRenovation(memory, survey, { ok: true, facts: { ...fake, wing: 'right' } }, 120_000)).toBe(false);
  });
});
