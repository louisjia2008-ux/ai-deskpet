// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decide, needs, requestStep, watchDoor } from './brain';
import { farmHoeStep, nextStep } from './items';
import { freshMemory, lifeMemorySchema } from './memory';
import { mineSummary, nextPassage, recordMine, SHIFTS } from './mining';
import type { LifeMemory } from './memory';
import { observationSchema, type Observation } from './protocol';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const obs = (over: Partial<Observation> = {}): Observation => ({
  present: true, alive: true, time: { tick: 1000, day: 3, timeOfDay: 3000, raining: false, thundering: false },
  at: [0, 64, 0], dimension: 'minecraft:overworld', health: 20, food: 20, sky: true, inventory: {}, freeSlots: 30, threats: [], ...over,
});
const memory = (change: (value: LifeMemory) => void = () => undefined): LifeMemory => { const value = freshMemory('w'); change(value); return value; };
const ctx = { tableNearby: false, canPlaceTable: true, blocked: () => false };

const wandPlan: NonNullable<Observation['plan']> = {
  planId: '11111111-1111-4111-8111-111111111111', revision: 1, template: 'starter_house', status: 'confirmed',
  completed: 0, total: 12, violations: 0, misplacements: 0, siteChanges: 0, lateAttempts: 0, started: false,
};

describe('getting things', () => {
  it('works back from a pickaxe to logs one step at a time', () => {
    expect(nextStep('wooden_pickaxe', 1, {}, ctx)).toMatchObject({ call: { skill: 'chop_tree' } });
    expect(nextStep('wooden_pickaxe', 1, { 'minecraft:birch_log': 3 }, ctx)).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:birch_planks' } } });
    expect(nextStep('wooden_pickaxe', 1, { 'minecraft:oak_planks': 9 }, ctx)).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:stick' } } });
    // Three planks for the pickaxe and four more for a table: with only three she needs more wood first.
    expect(nextStep('wooden_pickaxe', 1, { 'minecraft:oak_planks': 3, 'minecraft:stick': 2 }, ctx)).toMatchObject({ call: { skill: 'chop_tree' } });
    expect(nextStep('wooden_pickaxe', 1, { 'minecraft:oak_planks': 7, 'minecraft:stick': 2 }, ctx)).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:crafting_table' } } });
  });

  it('puts a carried table down, then crafts at it', () => {
    const inv = { 'minecraft:oak_planks': 3, 'minecraft:stick': 2, 'minecraft:crafting_table': 1 };
    expect(nextStep('wooden_pickaxe', 1, inv, ctx)).toMatchObject({ call: { skill: 'place', args: { items: ['minecraft:crafting_table'] } } });
    expect(nextStep('wooden_pickaxe', 1, inv, { ...ctx, tableNearby: true })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:wooden_pickaxe' } } });
  });

  it('uses timber in hand for shelter and bounds household stone trips', () => {
    const kit = { 'minecraft:wooden_pickaxe': 1, 'minecraft:oak_log': 4, 'minecraft:oak_planks': 48 };
    expect(nextStep('building', 64, kit, ctx)).toMatchObject({
      call: { skill: 'craft', args: { item: 'minecraft:oak_planks', count: 16 } },
    });
    const tools = { 'minecraft:wooden_pickaxe': 1 };
    expect(nextStep('building', 64, tools, ctx)).toMatchObject({ call: { skill: 'mine', args: { shallow: true } } });
    expect(nextStep('furnace', 1, tools, ctx)).toMatchObject({ call: { skill: 'mine', args: { shallow: true } } });
    expect(nextStep('building', 64, tools, { ...ctx, blocked: key => key === 'mine' }))
      .toMatchObject({ call: { skill: 'chop_tree' } });
  });

  it('uses stone for farm work when wood has run out, keeping exact plan recipes and failed-craft delays', () => {
    const inv = { 'minecraft:cobblestone': 2, 'minecraft:oak_planks': 1, 'minecraft:stick': 3 };
    const nearby = { ...ctx, tableNearby: true };
    expect(farmHoeStep(inv, nearby)).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:stone_hoe' } } });
    expect(farmHoeStep({ ...inv, 'minecraft:crafting_table': 1 }, ctx)).toMatchObject({ call: { skill: 'place' } });
    expect(farmHoeStep({ ...inv, 'minecraft:stone_hoe': 1 }, nearby)).toBeNull();
    expect(farmHoeStep({ ...inv, 'minecraft:oak_planks': 2 }, nearby)).toMatchObject({ call: { args: { item: 'minecraft:wooden_hoe' } } });
    expect(farmHoeStep(inv, { ...nearby, blocked: k => k === 'craft:minecraft:stone_hoe' })).toMatchObject({ call: { skill: 'chop_tree' } });
    expect(nextStep('wooden_hoe', 1, inv, nearby)).toMatchObject({ call: { skill: 'chop_tree' } });
  });

  it('makes wool from string, and hunts spiders for it where sheep are few (seed 20261209)', () => {
    expect(nextStep('bed', 1, { 'minecraft:white_wool': 2, 'minecraft:string': 5 }, ctx)).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:white_wool' } } });
    const noSheep = { ...ctx, blocked: (key: string) => key === 'hunt:sheep' };
    expect(nextStep('bed', 1, { 'minecraft:white_wool': 1, 'minecraft:stone_sword': 1 }, noSheep))
      .toMatchObject({ call: { skill: 'hunt', args: { animals: ['minecraft:spider'] } } });
    // Bare-handed, or spiders gone too: look further afield for sheep.
    expect(nextStep('bed', 1, { 'minecraft:white_wool': 1 }, noSheep)).toEqual({ blocked: 'no_sheep' });
    expect(nextStep('bed', 1, { 'minecraft:white_wool': 1, 'minecraft:stone_sword': 1 }, { ...ctx, blocked: key => key.startsWith('hunt:') })).toEqual({ blocked: 'no_sheep' });
  });

  it('dyes a complete mixed set with carried bones, without wasting them on a short or matching set', () => {
    const mixed = { 'minecraft:white_wool': 1, 'minecraft:light_gray_wool': 2 };
    expect(nextStep('bed', 1, { ...mixed, 'minecraft:bone': 1 }, ctx)).toMatchObject({ call: { args: { item: 'minecraft:bone_meal', count: 3 } } });
    expect(nextStep('bed', 1, { ...mixed, 'minecraft:bone_meal': 3, 'minecraft:white_dye': 1 }, ctx)).toMatchObject({ call: { args: { item: 'minecraft:white_dye', count: 1 } } });
    expect(nextStep('bed', 1, { ...mixed, 'minecraft:white_dye': 3 }, ctx)).toMatchObject({ call: { args: { item: 'minecraft:white_wool', count: 2 } } });
    expect(nextStep('bed', 1, { 'minecraft:black_wool': 2, 'minecraft:bone': 1 }, ctx)).toMatchObject({ call: { skill: 'hunt' } });
    expect(nextStep('bed', 1, { ...mixed, 'minecraft:white_dye': 2 }, { ...ctx, blocked: k => k === 'craft:minecraft:white_wool' })).toMatchObject({ call: { skill: 'hunt' } });
    expect(nextStep('bed', 1, { 'minecraft:black_wool': 3, 'minecraft:bone': 1, 'minecraft:oak_planks': 3 }, { ...ctx, tableNearby: true })).toMatchObject({ call: { args: { item: 'minecraft:black_bed' } } });
  });

  it('gets wool of one colour for a bed and stops when there are no trees', () => {
    expect(nextStep('bed', 1, { 'minecraft:white_wool': 2, 'minecraft:black_wool': 1 }, ctx)).toMatchObject({ call: { skill: 'hunt', args: { animals: ['minecraft:sheep'] } } });
    expect(nextStep('bed', 1, { 'minecraft:white_wool': 3, 'minecraft:oak_planks': 3 }, { ...ctx, tableNearby: true })).toMatchObject({ call: { args: { item: 'minecraft:white_bed' } } });
    expect(nextStep('log', 4, {}, { ...ctx, blocked: key => key === 'chop_tree' })).toEqual({ blocked: 'no_trees' });
    expect(nextStep('log', 4, { 'minecraft:oak_log': 4 }, ctx)).toBeNull();
  });
});

describe('deciding', () => {
  it('builds an approved wand plan before her own home and resumes it after danger', () => {
    const home = memory(value => { value.home.chest = [4, 64, 3]; });
    const ready = obs({ plan: wandPlan });
    const input = { obs: ready, memory: home, now: NOW, request: null, ownerFresh: false };
    expect(decide(input)).toMatchObject({ activity: 'plan', call: { skill: 'build_plan', args: { planId: wandPlan.planId, chest: [4, 64, 3] } } });
    expect(decide({ ...input, obs: { ...ready, threats: [{ type: 'minecraft:creeper', distance: 3 }] } })).toMatchObject({ activity: 'flee' });
    expect(decide(input).call.skill).toBe('build_plan');
  });

  it('eats, finds food, and sleeps before working on an approved plan', () => {
    const home = memory(value => { value.home.bed = [0, 64, 2]; });
    const input = { memory: home, now: NOW, request: null, ownerFresh: false };
    expect(decide({ ...input, obs: obs({ plan: wandPlan, food: 13, inventory: { 'minecraft:bread': 1 } }) }).call.skill).toBe('eat');
    expect(decide({ ...input, obs: obs({ plan: wandPlan, food: 10 }) }).call.skill).toBe('hunt');
    expect(decide({ ...input, obs: obs({ plan: wandPlan, time: { tick: 1, day: 1, timeOfDay: 15_000, raining: false, thundering: false } }) }).call.skill).toBe('sleep');
  });

  it('stays home at dusk instead of repeatedly setting out for an unfinished roof', () => {
    const home = memory(value => { value.home.bed = [0, 64, 2]; });
    const dusk = obs({ plan: wandPlan, time: { ...obs().time, timeOfDay: 11_800 } });
    const input = { memory: home, now: NOW, request: null, ownerFresh: false };
    expect(decide({ ...input, obs: { ...dusk, at: [30, 64, 0] } }).activity).toBe('go_home');
    expect(decide({ ...input, obs: dusk }).call.skill).toBe('rest');
    expect(decide({ ...input, obs: obs({ plan: wandPlan }) }).call.skill).toBe('build_plan');
  });

  it('rechecks the supply chest even when the last reported shortage is craftable', () => {
    const home = memory(value => { value.blocked[`plan-supplies:${wandPlan.planId}`] = { count: 0, until: NOW - 1 }; });
    const ready = obs({ plan: wandPlan, planMissing: { 'minecraft:oak_planks': 8 }, inventory: { 'minecraft:oak_log': 2 } });
    expect(decide({ obs: ready, memory: home, now: NOW, request: null, ownerFresh: false }).call.skill).toBe('build_plan');
  });

  it('prepares the last furnishings without taking a busy furnace or substituting a grey bed', () => {
    const state = memory(value => {
      value.home.furnace = [1, 64, 0];
      value.home.craftingTable = [1, 64, 1];
    });
    const plan = (id: string, inventory: Record<string, number>) =>
      decide({ memory: state, now: NOW, request: null, ownerFresh: false, obs: obs({ plan: wandPlan, planMissing: { [id]: 1 }, inventory }) }).call;
    const wood = { 'minecraft:oak_log': 1, 'minecraft:stick': 1, 'minecraft:oak_planks': 4 };
    expect(plan('minecraft:torch', wood)).toMatchObject({ skill: 'smelt', args: { x: 1, count: 1 } });
    state.blocked['supply:busy'] = { until: NOW + 5000, count: 1 };
    expect(plan('minecraft:torch', { ...wood, 'minecraft:furnace': 1 })).toMatchObject({ skill: 'place', args: { workshop: true } });
    state.home.charcoalFurnace = [6, 64, 2];
    expect(plan('minecraft:torch', wood)).toMatchObject({ skill: 'smelt', args: { x: 6 } });
    expect(plan('minecraft:torch', { ...wood, 'minecraft:charcoal': 1 })).toMatchObject({ skill: 'craft', args: { item: 'minecraft:torch' } });
    expect(plan('minecraft:red_bed', { ...wood, 'minecraft:gray_wool': 3 })).toMatchObject({ skill: 'craft', args: { item: 'minecraft:gray_bed' } });
    const grey = { 'minecraft:gray_bed': 1 };
    expect(plan('minecraft:red_bed', grey)).toMatchObject({ skill: 'mine', args: { count: 1 } });
    expect(plan('minecraft:red_bed', { ...grey, 'minecraft:poppy': 1 })).toMatchObject({ skill: 'craft', args: { item: 'minecraft:red_dye' } });
    expect(plan('minecraft:red_bed', { ...grey, 'minecraft:red_dye': 1 })).toMatchObject({ skill: 'craft', args: { item: 'minecraft:red_bed' } });
  });

  it('leaves previewed, owner-paused and finished plans alone', () => {
    for (const status of ['previewed', 'paused', 'completed', 'failed', 'cancelled', 'expired'] as const) {
      expect(decide({ obs: obs({ plan: { ...wandPlan, status } }), memory: memory(), now: NOW, request: null, ownerFresh: false }).call.skill).not.toBe('build_plan');
    }
  });

  it('uses her material planner for exact plan supplies and leaves unavailable materials reported', () => {
    const input = { memory: memory(), now: NOW, request: null, ownerFresh: false };
    expect(decide({ ...input, obs: obs({ plan: wandPlan, planMissing: { 'minecraft:oak_planks': 8 }, inventory: { 'minecraft:oak_log': 2, 'minecraft:birch_planks': 40 } }) }))
      .toMatchObject({ activity: 'plan', call: { skill: 'craft', args: { item: 'minecraft:oak_planks', count: 8 } } });
    // Existing birch logs cannot make oak boards: do not cut more birch trees in a loop.
    const checked = memory(value => { value.blocked[`plan-supplies:${wandPlan.planId}`] = { count: 0, until: NOW + 30_000 }; });
    expect(decide({ ...input, memory: checked, obs: obs({ plan: wandPlan, planMissing: { 'minecraft:oak_planks': 8 }, inventory: { 'minecraft:birch_log': 5 } }) }).call).toMatchObject({ skill: 'chop_tree', args: { log: 'minecraft:oak_log' } });
    expect(decide({ ...input, memory: checked, obs: obs({ plan: wandPlan, planMissing: { 'minecraft:diamond_block': 1 } }) })).toMatchObject({ activity: 'plan', label: '等待建筑材料', call: { skill: 'rest' } });
    // Recheck the supply chest after the bounded wait: owner-added materials can unblock an uncraftable item.
    expect(decide({ ...input, obs: obs({ plan: wandPlan, planMissing: { 'minecraft:diamond_block': 1 } }) }).call.skill).toBe('build_plan');
    expect(decide({ ...input, obs: obs({ plan: wandPlan, planMissing: {} }) }).call.skill).toBe('build_plan');
  });

  it('runs from a creeper before anything else, even when hungry or asked for something', () => {
    const intention = decide({ obs: obs({ food: 4, inventory: { 'minecraft:bread': 2 }, threats: [{ type: 'minecraft:creeper', distance: 3 }] }),
      memory: memory(), now: NOW, request: { kind: 'logs', count: 8 }, ownerFresh: false });
    expect(intention).toMatchObject({ activity: 'flee', call: { skill: 'flee' } });
  });

  it('hits a creeper it cannot run from instead of trying to run again and again', () => {
    const cornered = memory(value => { value.blocked.flee = { count: 1, until: NOW + 60_000 }; });
    expect(decide({ obs: obs({ threats: [{ type: 'minecraft:creeper', distance: 3 }] }), memory: cornered, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'fight:creeper', call: { skill: 'fight', args: { creepers: true } } });
    // At 5 it is on her before anything else works (acceptance 3, 33-3): hit it now.
    expect(decide({ obs: obs({ threats: [{ type: 'minecraft:creeper', distance: 5, targeting: true }] }), memory: cornered, now: NOW, request: null, ownerFresh: false }).key).toBe('fight:creeper');
    // Not walking up to one still far off.
    expect(decide({ obs: obs({ threats: [{ type: 'minecraft:creeper', distance: 9 }] }), memory: cornered, now: NOW, request: null, ownerFresh: false }).key).not.toBe('fight:creeper');
    // Hurt too badly to fight and nowhere to run: dig in.
    const spent = memory(value => { value.blocked.flee = { count: 1, until: NOW + 60_000 }; value.blocked.fight = { count: 1, until: NOW + 60_000 }; });
    expect(decide({ obs: obs({ health: 3, threats: [{ type: 'minecraft:zombie', distance: 3 }] }), memory: spent, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'shelter', call: { skill: 'dig_in' } });
  });

  it('fights a zombie with a sword, runs from one without when hurt, and keeps a wider berth after dying to one', () => {
    const zombie = [{ type: 'minecraft:zombie', distance: 5 }];
    expect(decide({ obs: obs({ threats: zombie, inventory: { 'minecraft:stone_sword': 1 } }), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).toBe('fight');
    expect(decide({ obs: obs({ threats: zombie, health: 10 }), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).toBe('flee');
    const scared = memory(value => { value.fears.zombie = 0.8; });
    expect(decide({ obs: obs({ threats: zombie, health: 14, inventory: { 'minecraft:stone_sword': 1 } }), memory: scared, now: NOW, request: null, ownerFresh: false }).activity).toBe('flee');
  });

  it('runs from a skeleton bare-handed even unhurt by day, and fights it once running has failed (seed 33, r24)', () => {
    const skeleton = [{ type: 'minecraft:skeleton', distance: 6 }];
    expect(decide({ obs: obs({ threats: skeleton }), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).toBe('flee');
    const cornered = memory(value => { value.blocked.flee = { count: 1, until: NOW + 60_000 }; });
    expect(decide({ obs: obs({ threats: skeleton }), memory: cornered, now: NOW, request: null, ownerFresh: false }).activity).toBe('fight');
  });

  it('surfaces before resting, eating or chasing phantoms, including after a failed swim (753289885)', () => {
    const m = memory(value => { value.blocked.dig_out = { count: 1, until: NOW + 120_000 }; });
    for (const air of [148, 30, -8]) {
      const here = obs({ at: [-278, 61, 98], time: { ...obs().time, timeOfDay: 15501 }, inWater: true,
        afloat: true, air, health: 6, food: 10, inventory: { 'minecraft:bread': 1 },
        threats: [{ type: 'minecraft:phantom', distance: 5.4, hidden: true }] });
      expect(decide({ obs: here, memory: m, now: NOW, request: null, ownerFresh: false }))
        .toMatchObject({ call: { skill: 'dig_out' }, priority: 101 });
    }
  });

  it('keeps digging at night when only phantoms swoop over an exposed campsite', () => {
    const night = { ...obs().time, timeOfDay: 14054 };
    const phantom = { type: 'minecraft:phantom', distance: 3, targeting: true };
    const choose = (over: Partial<Observation>) => decide({ obs: obs({ time: night, threats: [phantom], ...over }),
      memory: memory(), now: NOW, request: null, ownerFresh: false });
    expect(choose({})).toMatchObject({ key: 'dig_in', call: { skill: 'dig_in' } });
    expect(choose({ task: { taskId: 'a', skill: 'dig_in' }, sky: false })).toMatchObject({ key: 'dig_in' });
    expect(choose({ threats: [phantom, { type: 'minecraft:zombie', distance: 2 }] }).activity).toBe('flee');
    expect(choose({ afloat: true }).activity).toBe('flee');
    expect(choose({ bed: [3, 64, 3] }).activity).toBe('flee');
  });

  it('breaks away locally at four health after a failed shelter, then pauses briefly instead of hunting', () => {
    const cornered = memory(value => {
      for (const key of ['flee', 'fight', 'dig_in']) value.blocked[key] = { count: 1, until: NOW + 5000 };
    });
    const choose = (over: Partial<Observation>) => decide({ obs: obs({ time: { ...obs().time, timeOfDay: 14054 },
      health: 4, food: 15, threats: [{ type: 'minecraft:phantom', targeting: true, distance: 7, hidden: true }], ...over }),
      memory: cornered, now: NOW, request: null, ownerFresh: false });
    expect(choose({})).toMatchObject({ key: 'flee:local', call: { skill: 'flee', args: {} } });
    cornered.blocked['flee:local'] = { count: 1, until: NOW + 2000 };
    expect(choose({})).toMatchObject({ activity: 'rest', call: { args: { ticks: 10 } } });
    expect(choose({ inventory: { 'minecraft:bread': 1 } }).activity).toBe('eat');
    delete cornered.blocked.dig_in;
    delete cornered.blocked.fight;
    expect(choose({ threats: [{ type: 'minecraft:zombie', distance: 4 }] }).call.skill).toBe('dig_in');
  });

  it('lies low until healed when badly hurt and fed, instead of going back to work (seed 33, r24)', () => {
    const hurt = decide({ obs: obs({ health: 3, food: 18, inventory: { 'minecraft:oak_log': 8 } }), memory: memory(), now: NOW, request: null, ownerFresh: false });
    expect(hurt).toMatchObject({ call: { skill: 'dig_in', args: { untilHealth: 14 } } });
    const atHome = memory(value => { value.home.builtAt = '2026-12-09T10:00:00Z'; value.home.inside = [0, 64, 0]; });
    expect(decide({ obs: obs({ health: 3, food: 18 }), memory: atHome, now: NOW, request: null, ownerFresh: false })).toMatchObject({ call: { skill: 'rest' } });
    // Not fed enough to heal: food first.
    expect(decide({ obs: obs({ health: 3, food: 15, inventory: { 'minecraft:bread': 2 } }), memory: memory(), now: NOW, request: null, ownerFresh: false })).toMatchObject({ call: { skill: 'eat' } });
  });

  it('does not try to eat raw chicken or leave the hut in a failed food loop at half a heart', () => {
    const house = memory(value => {
      value.home.builtAt = '2026-12-13T00:00:00Z';
      value.home.inside = [0, 64, 0];
      value.home.craftingTable = [1, 64, 0];
      value.home.spots = { furnace: [1, 64, -1] };
      for (const key of ['hunt:food', 'explore']) value.blocked[key] = { count: 1, until: NOW + 60_000 };
    });
    const inv = { 'minecraft:chicken': 1, 'minecraft:oak_planks': 3 };
    const atHome = (inventory: Record<string, number>) => decide({ obs: obs({ health: 0.36, food: 15, inventory }),
      memory: house, now: NOW, request: null, ownerFresh: false });
    expect(atHome(inv).call.skill).toBe('rest');
    house.blocked.eat = { count: 1, until: NOW + 60_000 };
    expect(atHome(inv).call.skill).toBe('rest');
    expect(atHome({ ...inv, 'minecraft:cobblestone': 8 }).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:furnace' } });
    expect(atHome({ ...inv, 'minecraft:furnace': 1 }).key).toBe('furnish:furnace');
    house.home.furnace = [1, 64, -1];
    expect(atHome(inv).call.skill).toBe('smelt');
    delete house.blocked.eat;
    expect(atHome({ ...inv, 'minecraft:cooked_chicken': 1 }).call.skill).toBe('eat');
  });

  it('changes course when stuck: somewhere new, then digging out, then somewhere new again; not by night', () => {
    const stuck = (level: number) => memory(value => { value.stall = { level, quiet: 0 }; value.explore = { yaw: 0, trips: 1 }; });
    const inv = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 };
    expect(decide({ obs: obs({ inventory: inv }), memory: stuck(1), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'unstick', call: { skill: 'explore', args: { yaw: 90, distance: 96 } } });
    expect(decide({ obs: obs({ inventory: inv }), memory: stuck(2), now: NOW, request: null, ownerFresh: false })).toMatchObject({ key: 'unstick', call: { skill: 'dig_out' } });
    expect(decide({ obs: obs({ inventory: inv }), memory: stuck(3), now: NOW, request: null, ownerFresh: false })).toMatchObject({ call: { skill: 'explore', args: { yaw: 270 } } });
    const night = { tick: 1, day: 3, timeOfDay: 15000, raining: false, thundering: false };
    expect(decide({ obs: obs({ inventory: inv, time: night }), memory: stuck(1), now: NOW, request: null, ownerFresh: false }).key).not.toBe('unstick');
  });

  it('does not turn an idle afternoon into a second expedition after getting home (1904769886)', () => {
    const m = memory(value => {
      value.home = { ...value.home, origin: [295, 64, 66], facing: 'west', inside: [297, 65, 66], door: [295, 65, 66], builtAt: 'x' };
      value.farm = { centre: [296, 64, 73], tendedDay: 47, lastHarvest: 46, growing: 11, checkedTick: 1_108_000 };
      value.pastures = { empty: [], day: 47, legs: 6 };
      value.stall = { level: 1, quiet: 0 };
    });
    const here = obs({ at: [299, 64, 69], food: 19, fibres: { sheep: false, spider: false, loose: false },
      time: { ...obs().time, tick: 1_114_856, day: 47, timeOfDay: 10_856 },
      inventory: { 'minecraft:bread': 3, 'minecraft:wheat_seeds': 96, 'minecraft:oak_log': 24, 'minecraft:wooden_hoe': 1 } });
    const step = () => decide({ obs: here, memory: m, now: NOW, request: null, ownerFresh: false });
    expect(step().key).not.toBe('unstick');
    expect(step().call.skill).not.toBe('explore');
    here.time.timeOfDay = 4200;
    expect(step().key).not.toBe('unstick');
    m.stall!.level = 2;
    expect(step().key).not.toBe('unstick');
    delete m.pastures;
    m.farm = null;
    m.stall!.level = 1;
    here.time.timeOfDay = 9800;
    expect(step().key).not.toBe('unstick');
    here.time.timeOfDay = 2200;
    expect(step().key).toBe('farm:new');
    m.blocked['farm:new'] = { count: 1, until: NOW + 60_000 };
    expect(step().key).toBe('unstick');
  });

  it('eats when hungry and goes to bed at night', () => {
    expect(decide({ obs: obs({ food: 5, inventory: { 'minecraft:bread': 3 } }), memory: memory(), now: NOW, request: null, ownerFresh: false }).call.skill).toBe('eat');
    const night = obs({ time: { tick: 1, day: 3, timeOfDay: 14000, raining: false, thundering: false }, bed: [10, 64, 10] });
    expect(decide({ obs: night, memory: memory(), now: NOW, request: null, ownerFresh: false })).toMatchObject({ activity: 'sleep', call: { skill: 'sleep', args: { x: 10 } } });
  });

  it('allows daylight for several legs back to a bedless hut after a distant food trip', () => {
    const house = memory(value => { value.home.builtAt = '2026-12-13T00:00:00Z'; value.home.inside = [-229, 64, 25]; });
    const input = { memory: house, now: NOW, request: null, ownerFresh: false };
    const far = obs({ at: [-120, 63, -77], time: { ...obs().time, timeOfDay: 9900 }, inventory: { 'minecraft:bread': 1 } });
    expect(decide({ ...input, obs: far })).toMatchObject({ activity: 'go_home', priority: 58, call: { args: { x: -229, z: 25 } } });
    expect(decide({ ...input, obs: { ...far, food: 4 } }).activity).toBe('eat');
  });

  it('comes in before a second timber run can strand her below the ridge (1553755893)', () => {
    const home = memory(value => { value.home = { ...value.home, origin: [307, 105, 220], facing: 'west', inside: [309, 106, 220],
      builtAt: '2026-12-13T00:00:00Z', checkedTick: 9540 }; });
    const choose = (over: Partial<Observation>) => decide({ memory: home, now: NOW, request: null, ownerFresh: false,
      obs: obs({ at: [305, 103, 210], time: { ...obs().time, tick: 10403, timeOfDay: 10403 },
        inventory: { 'minecraft:wooden_pickaxe': 1 }, ...over }) });
    expect(choose({})).toMatchObject({ activity: 'go_home', call: { skill: 'go_to', args: { x: 309, y: 106, z: 220, reach: 0 } } });
    expect(choose({ at: [309, 106, 220] }).activity).toBe('rest');
    expect(choose({ food: 5, inventory: { 'minecraft:bread': 1 } }).activity).toBe('eat');
    expect(choose({ time: obs().time }).activity).not.toBe('go_home');
  });

  it('escapes from below the hut before trying to mend the hole over her head', () => {
    const home = memory(value => { value.home = { ...value.home, origin: [307, 105, 220], facing: 'west', inside: [309, 106, 220],
      builtAt: '2026-12-13T00:00:00Z' }; });
    const under = obs({ at: [308, 103, 220], time: { ...obs().time, tick: 35628, timeOfDay: 11628 },
      sky: false, inventory: { 'minecraft:oak_planks': 10 } });
    expect(decide({ obs: under, memory: home, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'dig_out', call: { args: { x: 307, y: 105, z: 220, pathFailed: true } } });
    home.blocked.dig_out = { count: 1, until: NOW + 1000 };
    expect(decide({ obs: under, memory: home, now: NOW, request: null, ownerFresh: false }).call.skill).not.toBe('build_hut');
  });

  it('walks home at dusk, earlier when afraid of the night', () => {
    const dusk = (tod: number) => obs({ time: { tick: 1, day: 3, timeOfDay: tod, raining: false, thundering: false }, bed: [40, 64, 40] });
    expect(decide({ obs: dusk(11500), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).toBe('go_home');
    expect(decide({ obs: dusk(10500), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).not.toBe('go_home');
    expect(decide({ obs: dusk(10500), memory: memory(value => { value.fears.night = 1; }), now: NOW, request: null, ownerFresh: false }).activity).toBe('go_home');
  });

  it('goes to say hello when the owner arrives, and does what they ask before her own projects', () => {
    const owner = { name: 'owner', mode: 'survival', at: [20, 64, 0] as [number, number, number], dimension: 'minecraft:overworld', distance: 20 };
    expect(decide({ obs: obs({ owner, bed: [5, 64, 5] }), memory: memory(), now: NOW, request: null, ownerFresh: true }).activity).toBe('greet');
    expect(decide({ obs: obs({ owner, bed: [5, 64, 5] }), memory: memory(), now: NOW, request: { kind: 'logs', count: 8 }, ownerFresh: true }))
      .toMatchObject({ activity: 'request', call: { skill: 'chop_tree' } });
  });

  it('without a home, starts gathering for one; with everything, builds it', () => {
    expect(decide({ obs: obs(), memory: memory(), now: NOW, request: null, ownerFresh: false })).toMatchObject({ activity: 'home_project', call: { skill: 'chop_tree' } });
    const ready = { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:white_bed': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1, 'minecraft:wooden_pickaxe': 1 };
    expect(decide({ obs: obs({ inventory: ready }), memory: memory(value => { value.home.craftingTable = [1, 64, 1]; }), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'home_project', call: { skill: 'build_hut' } });
  });

  it('finishes an unfinished hut on the same spot, the same way round, without making another bed', () => {
    const half = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north' }; });
    expect(decide({ obs: obs({ inventory: {} }), memory: half, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'home_project', label: '去砍树' });
    expect(decide({ obs: obs({ inventory: { 'minecraft:oak_planks': 20 } }), memory: half, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ label: '把小屋盖完', call: { skill: 'build_hut', args: { x: 0, y: 64, z: 0, facing: 'north' } } });
    half.home.craftingTable = [0, 65, 0];
    expect(decide({ obs: obs({ inventory: { 'minecraft:oak_planks': 20 } }), memory: half, now: NOW, request: null, ownerFresh: false })
      .call.args?.temporaryTable).toBeUndefined();
    half.home.temporaryTable = [0, 65, 0];
    expect(decide({ obs: obs({ inventory: { 'minecraft:oak_planks': 20 } }), memory: half, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'build_hut', args: { temporaryTable: { x: 0, y: 65, z: 0 } } } });
  });

  it('builds the hut without a bed when there are no sheep anywhere, and spends the night inside', () => {
    const searched = memory(value => { value.explore = { yaw: 0, trips: 5 }; value.blocked['hunt:sheep'] = { count: 3, until: NOW + 600_000 };
      value.blocked.explore = { count: 1, until: NOW + 60_000 }; value.home.craftingTable = [1, 64, 1]; });
    const kit = { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:white_wool': 2, 'minecraft:wooden_pickaxe': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1 };
    expect(decide({ obs: obs({ inventory: kit }), memory: searched, now: NOW, request: null, ownerFresh: false })).toMatchObject({ call: { skill: 'build_hut' } });
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1 }; });
    const night = { tick: 1, day: 3, timeOfDay: 15000, raining: false, thundering: false };
    expect(decide({ obs: obs({ time: night, at: [20, 64, 20] }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'shelter:hut', call: { skill: 'go_to', args: { x: 0, y: 65, z: 2, reach: 0 } } });
    expect(decide({ obs: obs({ time: night, at: [0, 65, 2] }), memory: hut, now: NOW, request: null, ownerFresh: false })).toMatchObject({ label: '在小屋里待着' });
    // With a bed made later, it goes into the hut.
    expect(decide({ obs: obs({ at: [0, 65, 2], inventory: { 'minecraft:white_bed': 1 } }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ label: '把床放进小屋', call: { skill: 'build_hut', args: { facing: 'north' } } });
  });

  it('clears a guard that is still at the door by mid-morning when she can beat it, else goes out armed', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1, bed: [0, 65, 3], door: [0, 65, 0] }; });
    const armed = { 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:bread': 3 };
    // A pillager three blocks below the door, out of sight and locked on to her, as in her own mine stair.
    const pillager = { type: 'minecraft:pillager', distance: 13, at: [7, 62, -10] as [number, number, number], hidden: true, targeting: true };
    const at = (timeOfDay: number, inventory: Record<string, number> = armed, threats = [pillager], value = hut) => decide({
      obs: obs({ time: { tick: 1, day: 15, timeOfDay, raining: false, thundering: false }, at: [0, 65, 2], inventory, threats }),
      memory: value, now: NOW, request: null, ownerFresh: false,
    });
    expect(at(1000).key).toBe('wait_inside');
    expect(at(5000)).toMatchObject({ key: 'fight:sortie', call: { skill: 'fight', args: { radius: 17, giveUp: 10 } } });
    // Unarmed, or a creeper at the door, or badly hurt: keep waiting.
    expect(at(5000, { 'minecraft:bread': 3 }).key).toBe('wait_inside');
    expect(at(5000, armed, [{ ...pillager, type: 'minecraft:creeper', targeting: false }]).key).toBe('wait_inside');
    expect(at(5000, armed, [pillager, { ...pillager, at: [8, 62, -10] }, { ...pillager, at: [9, 62, -10] }]).key).toBe('wait_inside');
    // A creeper off to the side does not hold the door, but it follows her once she is out (blind9 1191325721).
    const aside = { type: 'minecraft:creeper', distance: 15, at: [12, 58, 8] as [number, number, number], hidden: true, targeting: false };
    expect(at(5000, armed, [pillager, aside]).key).not.toBe('fight:sortie');
    // Two failed sorties (nothing in reach): what cannot be reached cannot reach her either.
    const tried = memory(value => { Object.assign(value, structuredClone(hut)); value.blocked['fight:sortie'] = { count: 2, until: NOW + 30_000 }; });
    expect(at(5000, armed, [pillager], tried).key).not.toMatch(/^(wait_inside|fight:sortie)$/);
  });

  it('waits in her hut while monsters are about outside instead of walking out into them (acceptance 3, 22-1, 33-2)', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1, bed: [0, 65, 3] }; });
    const creepers = [{ type: 'minecraft:creeper', distance: 4, hidden: true }, { type: 'minecraft:creeper', distance: 9, hidden: true }];
    const morning = { tick: 1, day: 3, timeOfDay: 1000, raining: false, thundering: false };
    expect(decide({ obs: obs({ time: morning, at: [0, 65, 2], threats: creepers }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'wait_inside', call: { skill: 'rest' } });
    // A distant, screened mob should not lock her indoors permanently (cliff seed 914725405).
    hut.home.door = [-2, 65, 2];
    const check = (threat: NonNullable<Observation['threats']>[number]) => decide({
      obs: obs({ time: morning, at: [0, 65, 2], threats: [threat] }), memory: hut, now: NOW, request: null, ownerFresh: false,
    }).key;
    const far = { type: 'minecraft:creeper', distance: 11.2, at: [-11, 64, 4] as [number, number, number], hidden: true };
    expect(check(far)).toBe('wait_inside');
    const pit = { ...far, at: [-10, 65, 4] as [number, number, number], distance: 10.1, confined: true };
    expect(check(pit)).not.toBe('wait_inside');
    hut.home.facing = 'west';
    expect(check(pit)).toBe('wait_inside');
    expect(check({ ...pit, at: [-14, 65, 4], distance: 14.1 })).not.toBe('wait_inside');
    hut.home.facing = 'north';
    expect(check({ ...pit, targeting: true })).toBe('wait_inside');
    expect(check({ ...pit, hidden: false })).toBe('wait_inside');
    expect(check({ ...pit, at: [-9, 65, 4] })).toBe('wait_inside');
    const covered = { ...pit, distance: 7.3, terrainScreen: true, at: [-8, 63, 2] as [number, number, number] };
    expect(check(covered)).not.toBe('wait_inside');
    expect(check({ ...covered, at: [-7, 63, 2] })).toBe('wait_inside');
    expect(check({ ...covered, distance: 5.9 })).toBe('wait_inside');
    expect(check({ ...covered, confined: false })).toBe('wait_inside');
    expect(check({ ...covered, terrainScreen: false })).toBe('wait_inside');
    expect(check({ ...covered, targeting: true })).toBe('wait_inside');
    expect(check({ ...pit, type: 'minecraft:pillager' })).toBe('wait_inside');
    expect(check({ ...far, targeting: true })).toBe('wait_inside');
    expect(check({ ...far, hidden: false })).toBe('wait_inside');
    expect(check({ ...far, at: [-8, 65, 2], distance: 8 })).toBe('wait_inside');
    expect(check({ ...far, at: [1, 53, 2], distance: 12 })).not.toBe('wait_inside');
    // Gone: out she goes.
    expect(decide({ obs: obs({ time: morning, at: [0, 65, 2], threats: [] }), memory: hut, now: NOW, request: null, ownerFresh: false }).key).not.toBe('wait_inside');
    // Outside the hut the usual rules apply.
    expect(decide({ obs: obs({ time: morning, at: [20, 64, 20], threats: [{ type: 'minecraft:zombie', distance: 14 }] }), memory: hut, now: NOW, request: null, ownerFresh: false }).key).not.toBe('wait_inside');
    // Hunger cannot make an unknown exit safe.
    expect(decide({ obs: obs({ time: morning, at: [0, 65, 2], food: 4, threats: creepers }), memory: hut, now: NOW, request: null, ownerFresh: false }).key).toBe('wait_inside');
  });

  it('requires a full minute of cover past her actual door when a skeleton stays under the hut (1553755893)', () => {
    const door: [number, number, number] = [-680, 104, -689];
    const m = memory(value => {
      value.home = { ...value.home, origin: [-680, 103, -689], facing: 'east', inside: [-682, 104, -689], door, builtAt: 'x' };
      value.farm = { centre: [-682, 103, -682], tendedDay: 64, lastHarvest: 63, growing: 12 };
    });
    const skeleton = { type: 'minecraft:skeleton', distance: 8.2, hidden: true, terrainScreen: true,
      at: [-684, 96, -689] as [number, number, number], screenedDoor: door };
    const here = obs({ at: m.home.inside, health: 20, food: 13, sky: false, threats: [skeleton],
      inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 12 } });
    here.time = { ...here.time, tick: 1_615_200, timeOfDay: 2000, day: 68 };
    let watch = watchDoor(null, here, m);
    const step = () => decide({ obs: here, memory: m, now: NOW, request: null, ownerFresh: false, doorWatch: watch });
    for (let i = 0; i < 12; i++) {
      expect(step().key).toBe('wait_inside');
      here.time.tick += 100;
      watch = watchDoor(watch, here, m);
    }
    expect(step().call.skill).toBe('farm');
    expect(watchDoor(watch, { ...here, at: [-681, 104, -689] }, m)?.since).toBe(watch?.since);
    for (const unsafe of [{ ...skeleton, hidden: false }, { ...skeleton, terrainScreen: false }, { ...skeleton, targeting: true },
      { ...skeleton, screenedDoor: undefined }, { ...skeleton, screenedDoor: [-684, 104, -689] as typeof door },
      { ...skeleton, at: [-678, 96, -689] as typeof door }, { ...skeleton, at: [-684, 99, -689] as typeof door },
      { ...skeleton, type: 'minecraft:creeper' }])
      expect(watchDoor(watch, { ...here, threats: [unsafe] }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, threats: [skeleton, { type: 'minecraft:creeper', distance: 6.8,
      hidden: true, at: [-676, 102, -691] }] }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, health: 11 }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, time: { ...here.time, raining: true } }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, time: { ...here.time, tick: here.time.tick + 500 } }, m)?.since).toBe(here.time.tick + 500);
  });

  it('waits for the real doorway and both rock layers over a patrol under the hut (1553755893)', () => {
    const m = memory(value => {
      value.home = { ...value.home, origin: [287, 102, 349], inside: [287, 103, 351], door: [287, 103, 349], builtAt: 'x' };
      value.farm = { centre: [291, 103, 345], tendedDay: 2, lastHarvest: 0, growing: 2 };
    });
    const mob = { type: 'minecraft:pillager', distance: 7.1, at: [287, 96, 351] as [number, number, number],
      hidden: true, targeting: true, terrainScreen: true, rockLayers: true, screenedDoor: m.home.door! };
    const here = observationSchema.parse(obs({ at: [287, 103, 351], threats: [mob, mob, mob],
      inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8 } }));
    let watch = watchDoor(null, here, m);
    const step = (snapshot: Observation) => decide({ obs: snapshot, memory: m, now: NOW,
      request: null, ownerFresh: false, doorWatch: watch });
    expect(step(here).key).toBe('wait_inside');
    for (let n = 0; n < 12; n++) {
      here.time.tick += 100;
      watch = watchDoor(watch, here, m);
      if (n < 11) expect(step(here).key).toBe('wait_inside');
    }
    expect(step(here).key).not.toBe('wait_inside');
    const walk = { ...here, at: [287, 103, 348] as [number, number, number] };
    expect(step(walk).call.skill).not.toBe('flee');
    for (const danger of [{ ...mob, rockLayers: false }, { ...mob, terrainScreen: false },
      { ...mob, hidden: false }, { ...mob, at: [287, 97, 351] as [number, number, number] },
      { ...mob, screenedDoor: [288, 103, 349] as [number, number, number] }, { ...mob, type: 'minecraft:creeper' }]) {
      expect(watchDoor(watch, { ...here, threats: [mob, mob, danger] }, m)).toBeNull();
    }
    expect(step({ ...walk, threats: [{ ...mob, rockLayers: false }] }).call.skill).toBe('flee');
    expect(watchDoor(watch, { ...here, time: { ...here.time, raining: true } }, m)).toBeNull();
  });

  it('rechecks distant targets below the ridge for a minute and rejects any gap in cover (753289885)', () => {
    const m = memory(value => {
      value.home = { ...value.home, origin: [-90, 74, 216], inside: [-90, 75, 214], door: [-90, 75, 216], builtAt: 'x' };
      value.farm = { centre: [-95, 80, 225], tendedDay: 2, lastHarvest: 0, growing: 0 };
    });
    const mob = { type: 'minecraft:pillager', distance: 13.8, at: [-84, 68, 224] as [number, number, number],
      hidden: true, targeting: true, terrainScreen: true };
    const here = obs({ at: [-90, 75, 214], threats: [mob], inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8 } });
    let watch = watchDoor(null, here, m);
    const step = () => decide({ obs: here, memory: m, now: NOW, request: null, ownerFresh: false, doorWatch: watch });
    expect(step().key).toBe('wait_inside');
    for (let n = 0; n < 12; n++) {
      here.time.tick += 100;
      watch = watchDoor(watch, here, m);
      if (n < 11) expect(step().key).toBe('wait_inside');
    }
    expect(step().key).not.toBe('wait_inside');
    for (const changed of [{ ...mob, hidden: false }, { ...mob, terrainScreen: false }, { ...mob, distance: 8.9 },
      { ...mob, at: [-83, 75, 224] as [number, number, number] }, { ...mob, type: 'minecraft:creeper' }]) {
      expect(watchDoor(watch, { ...here, threats: [changed] }, m)).toBeNull();
    }
    const walk = (threat: typeof mob) => decide({ obs: { ...here, at: [-90, 75, 218], threats: [threat] },
      memory: m, now: NOW, request: null, ownerFresh: false });
    expect(walk(mob).call.skill).not.toBe('flee');
    expect(walk({ ...mob, terrainScreen: false }).call.skill).toBe('flee');
    expect(walk({ ...mob, hidden: false }).call.skill).toBe('flee');
  });

  it('checks the same screened group for a full minute before returning to the farm (mangrove 408060354)', () => {
    const m = memory(value => {
      value.home = { ...value.home, origin: [38, 63, 171], inside: [36, 64, 171], door: [38, 64, 171], builtAt: 'x' };
      value.farm = { centre: [43, 62, 171], tendedDay: 2, lastHarvest: 0, growing: 1 };
    });
    const mob = { type: 'minecraft:zombie', distance: 11, at: [42, 66, 162] as [number, number, number], hidden: true };
    const high = { ...mob, type: 'minecraft:creeper', at: [47, 70, 165] as [number, number, number], distance: 14 };
    const here = obs({ at: [36, 64, 171], food: 12, threats: [mob, mob, high], inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 4 } });
    let watch = watchDoor(null, here, m);
    const step = () => decide({ obs: here, memory: m, now: NOW, request: null, ownerFresh: false, doorWatch: watch });
    expect(step().key).toBe('wait_inside');
    here.threats?.reverse();
    for (let n = 0; n < 12; n++) {
      here.time.tick += 100;
      watch = watchDoor(watch, here, m);
      if (n < 11) expect(step().key).toBe('wait_inside');
    }
    expect(step()).toMatchObject({ key: 'farm', call: { args: { till: 4, x: 43 } } });
    for (const threat of [{ ...mob, hidden: false }, { ...mob, targeting: true }, { ...mob, distance: 9 },
      { ...mob, type: 'minecraft:creeper' }, { ...mob, at: undefined }, { ...mob, at: [46, 64, 171] as [number, number, number] }])
      expect(watchDoor(watch, { ...here, threats: [threat] }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, health: 15 }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, time: { ...here.time, timeOfDay: 15000 } }, m)).toBeNull();
    expect(watchDoor(watch, { ...here, threats: [mob, high] }, m)?.since).toBe(here.time.tick);
    for (const tick of [here.time.tick + 500, 1])
      expect(watchDoor(watch, { ...here, time: { ...here.time, tick } }, m)?.since).toBe(tick);
  });

  it('furnishes a hut built without a bed before going off after sheep again (seed 22, r24)', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1,
      chest: [1, 65, 3], craftingTable: [2, 65, 3], spots: { chest: [1, 65, 3], furnace: [-1, 65, 3] } }; });
    const kit = { 'minecraft:cobblestone': 8, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5, 'minecraft:white_wool': 1 };
    expect(decide({ obs: obs({ at: [0, 65, 2], inventory: kit }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:furnace' } } });
    // Once it is in, back to looking for sheep.
    const furnished = memory(value => { value.home = { ...hut.home, furnace: [-1, 65, 3] }; value.home.spots = hut.home.spots; });
    expect(decide({ obs: obs({ at: [0, 65, 2], inventory: kit }), memory: furnished, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'hunt', args: { animals: ['minecraft:sheep'] } } });
  });

  it('gathers only missing flowers near a finished hut, then dyes wool without searching for more sheep', () => {
    const home = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1 }; });
    const kit = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5,
      'minecraft:black_wool': 1, 'minecraft:white_wool': 2, 'minecraft:dandelion': 1 };
    const input = { obs: obs({ inventory: kit }), memory: home, now: NOW, request: null, ownerFresh: false };
    const search = decide(input);
    expect(search).toMatchObject({ key: 'mine:dye', call: { skill: 'mine', args: { count: 1, blocks: ['minecraft:lily_of_the_valley'], radius: 16 } } });
    expect(search.call.args?.dyeFlowers).toContainEqual({ blocks: ['minecraft:dandelion'], count: 2 });
    expect(nextStep('bed', 1, { ...kit, 'minecraft:dandelion': 3 }, ctx)).toMatchObject({ call: { args: { item: 'minecraft:yellow_dye', count: 3 } } });
    expect(nextStep('bed', 1, { ...kit, 'minecraft:yellow_dye': 3 }, ctx)).toMatchObject({ call: { args: { item: 'minecraft:yellow_wool', count: 3 } } });
    home.blocked['mine:dye'] = { count: 1, until: NOW + 60_000 };
    expect(decide(input).call.skill).toBe('hunt');
    expect(decide({ ...input, obs: obs({ inventory: kit, at: [0, 65, 2], time: { ...obs().time, timeOfDay: 11800 } }) }).key).toBe('home:dusk');
  });

  it('makes a bed with three cocoa beans in the jungle but never spends an incomplete dye set', () => {
    const mixed = { 'minecraft:white_wool': 2, 'minecraft:black_wool': 1, 'minecraft:oak_planks': 3 };
    const beans = { ...mixed, 'minecraft:cocoa_beans': 3 };
    expect(nextStep('bed', 1, beans, ctx)).toMatchObject({ call: { args: { item: 'minecraft:brown_dye', count: 3 } } });
    expect(nextStep('bed', 1, { ...mixed, 'minecraft:cocoa_beans': 2 }, ctx))
      .not.toMatchObject({ call: { args: { item: 'minecraft:brown_dye' } } });
    expect(nextStep('bed', 1, { ...beans, 'minecraft:bone_meal': 1 }, ctx))
      .toMatchObject({ call: { args: { item: 'minecraft:white_dye', count: 1 } } });
    expect(nextStep('bed', 1, { ...mixed, 'minecraft:black_wool': 0, 'minecraft:brown_wool': 1,
      'minecraft:brown_dye': 1, 'minecraft:cocoa_beans': 1 }, ctx))
      .toMatchObject({ call: { args: { item: 'minecraft:brown_dye', count: 1 } } });
  });

  it('matches the smallest complete set already carried and only asks for useful wild flowers', () => {
    const kit = { 'minecraft:blue_wool': 1, 'minecraft:white_wool': 1, 'minecraft:brown_wool': 1 };
    const options = { ...kit, 'minecraft:red_dye': 3, 'minecraft:blue_dye': 2 };
    expect(nextStep('bed', 1, options, ctx)).toMatchObject({ call: { args: { item: 'minecraft:blue_wool', count: 2 } } });
    expect(nextStep('bed', 1, { ...kit, 'minecraft:cornflower': 2 }, ctx))
      .toMatchObject({ call: { args: { item: 'minecraft:blue_dye', count: 2 } } });
    expect(nextStep('bed', 1, { ...kit, 'minecraft:ink_sac': 3 }, ctx))
      .toMatchObject({ call: { args: { item: 'minecraft:black_dye', count: 3 } } });
    expect(nextStep('bed', 1, { ...kit, 'minecraft:oxeye_daisy': 2, 'minecraft:azure_bluet': 1 }, ctx))
      .toMatchObject({ call: { args: { item: 'minecraft:light_gray_dye', count: 3 } } });
    const home = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1 }; });
    const input = { obs: obs({ inventory: { ...kit, 'minecraft:bread': 3, 'minecraft:cornflower': 1 } }),
      memory: home, now: NOW, request: null, ownerFresh: false };
    const step = decide(input);
    expect(step.key).toBe('mine:dye');
    expect(step.call.args?.dyeFlowers).toContainEqual({ blocks: ['minecraft:cornflower'], count: 1 });
    home.blocked['craft:minecraft:blue_wool'] = { count: 1, until: NOW + 60_000 };
    expect(JSON.stringify(decide(input).call.args?.dyeFlowers)).not.toContain('cornflower');
  });

  it('uses harvested wheat to top up a dwindling bread supply', () => {
    expect(nextStep('food', 3, { 'minecraft:bread': 1, 'minecraft:wheat': 6 }, { ...ctx, tableNearby: true }))
      .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:bread', count: 1 } } });
  });

  it('makes the bed once the wool is in hand, before the wood goes in the furnace (acceptance 1, 101-2)', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1,
      chest: [1, 65, 3], craftingTable: [2, 65, 3], furnace: [-1, 65, 3] }; });
    const kit = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5, 'minecraft:white_wool': 3, 'minecraft:oak_log': 2, 'minecraft:beef': 4 };
    expect(decide({ obs: obs({ at: [0, 65, 2], inventory: kit }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:oak_planks' } } });
    // Still short of wool: the meat is cooked as before.
    expect(decide({ obs: obs({ at: [0, 65, 2], inventory: { ...kit, 'minecraft:white_wool': 2 } }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'smelt' } });
  });

  it('hunts the sheep for her bed in reach before turning home, of a morning (acceptance 1, 101-3)', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1,
      chest: [1, 65, 3], craftingTable: [2, 65, 3], furnace: [-1, 65, 3] }; });
    const kit = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5, 'minecraft:white_wool': 2 };
    const far = { at: [175, 70, 0] as [number, number, number], inventory: kit, sightings: [{ type: 'minecraft:sheep' as const, at: [200, 70, 20] as [number, number, number], count: 2 }] };
    expect(decide({ obs: obs(far), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'hunt', args: { animals: ['minecraft:sheep'] } } });
    // Afternoon: home first.
    expect(decide({ obs: obs({ ...far, time: { tick: 1000, day: 3, timeOfDay: 8000, raining: false, thundering: false } }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'go_home' });
  });

  it('builds the hut without a bed when the sheep search is stuck for now, or the afternoon is going', () => {
    const kit = { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:white_wool': 1, 'minecraft:wooden_pickaxe': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1 };
    // Two trips out, no sheep near, and every way onward failed just now (seed 33, round 20: she wandered the whole first day without a roof).
    const stuck = memory(value => { value.explore = { yaw: 0, trips: 2 }; value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000 };
      value.blocked.explore = { count: 1, until: NOW + 60_000 }; value.home.craftingTable = [1, 64, 1]; });
    expect(decide({ obs: obs({ inventory: kit }), memory: stuck, now: NOW, request: null, ownerFresh: false })).toMatchObject({ call: { skill: 'build_hut' } });
    // Still somewhere to look in the morning: she keeps looking.
    const looking = memory(value => { value.explore = { yaw: 0, trips: 2 }; value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000 }; value.home.craftingTable = [1, 64, 1]; });
    const morning = { tick: 1, day: 1, timeOfDay: 2000, raining: false, thundering: false };
    expect(decide({ obs: obs({ time: morning, inventory: kit }), memory: looking, now: NOW, request: null, ownerFresh: false }).call.skill).toBe('explore');
    // The same in the late afternoon: the roof first.
    const afternoon = { ...morning, timeOfDay: 9500 };
    expect(decide({ obs: obs({ time: afternoon, inventory: kit }), memory: memory(), now: NOW, request: null, ownerFresh: false }).call.skill).toBe('build_hut');
    expect(decide({ obs: obs({ time: afternoon, inventory: kit }), memory: looking, now: NOW, request: null, ownerFresh: false })).toMatchObject({ call: { skill: 'build_hut' } });
  });

  it('runs into her hut, not to its doorway, and always from a creaking (seed 33, r22)', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1 }; });
    const creaking = { type: 'minecraft:creaking', distance: 5, targeting: true };
    const sword = { 'minecraft:iron_sword': 1, 'minecraft:bread': 5 };
    expect(decide({ obs: obs({ at: [0, 65, -1], health: 20, inventory: sword, threats: [creaking] }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'flee', args: { x: 0, y: 65, z: 2 } } });
  });

  it('stays shut in her hut while monsters prowl outside, swims ashore, and goes back to the hut to work on it', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1 }; });
    const night = { tick: 1, day: 3, timeOfDay: 15000, raining: false, thundering: false };
    const outside = { type: 'minecraft:zombie', distance: 6, targeting: true, hidden: true };
    expect(decide({ obs: obs({ time: night, at: [0, 65, 2], threats: [outside] }), memory: hut, now: NOW, request: null, ownerFresh: false })).toMatchObject({ label: '在小屋里待着' });
    // One that got in, or one she can see out in the open, is still a danger.
    expect(decide({ obs: obs({ time: night, at: [0, 65, 2], threats: [{ ...outside, hidden: false }] }), memory: hut, now: NOW, request: null, ownerFresh: false }).call.skill).toMatch(/flee|fight/u);
    expect(decide({ obs: obs({ time: night, at: [30, 64, 30], threats: [outside] }), memory: hut, now: NOW, request: null, ownerFresh: false }).call.skill).toMatch(/flee|fight/u);
    expect(decide({ obs: obs({ afloat: true, inWater: true }), memory: hut, now: NOW, request: null, ownerFresh: false })).toMatchObject({ label: '游上岸', call: { skill: 'dig_out' } });
    // Putting the bed in from 100 blocks away: walk back first.
    expect(decide({ obs: obs({ at: [100, 64, 0], inventory: { 'minecraft:white_bed': 1 } }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'go_home:hut', call: { skill: 'go_to', args: { x: 0, y: 65, z: 2 } } });
  });

  it('looks her hut over when she gets in for the night, and gathers what it takes to mend it', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x', checkedTick: 1000 }; });
    const night = { tick: 1000 + 7000, day: 3, timeOfDay: 15000, raining: false, thundering: false };
    expect(decide({ obs: obs({ time: night, at: [0, 65, 2], inventory: { 'minecraft:oak_planks': 20 } }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'repair_hut', call: { skill: 'build_hut', args: { x: 0, y: 64, z: 0, facing: 'north' } } });
    // Looked over a moment ago: in for the night.
    const looked = memory(value => { value.home = { ...hut.home, checkedTick: 7500 }; });
    expect(decide({ obs: obs({ time: night, at: [0, 65, 2] }), memory: looked, now: NOW, request: null, ownerFresh: false })).toMatchObject({ label: '在小屋里待着' });
    // At dusk, before going in.
    const dusk = { ...night, timeOfDay: 12000 };
    expect(decide({ obs: obs({ time: dusk, at: [3, 64, 3] }), memory: hut, now: NOW, request: null, ownerFresh: false })).toMatchObject({ key: 'repair_hut' });
    // A blown-in wall needs 12 more blocks than she carries: by day she gets wood for it.
    const broken = memory(value => { value.home = { ...hut.home, repair: { need: '#minecraft:planks', count: 12 } }; });
    const day = obs({ at: [3, 64, 3], inventory: { 'minecraft:oak_planks': 2, 'minecraft:wooden_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 }, bed: [1, 65, 1] });
    const step = decide({ obs: day, memory: broken, now: NOW, request: null, ownerFresh: false });
    expect(step.why).toBe('小屋坏了，要修');
    expect(['chop_tree', 'mine', 'craft']).toContain(step.call.skill);
    expect(decide({ obs: { ...day, at: [58, 65, 3], inventory: { ...day.inventory, 'minecraft:oak_planks': 20 } },
      memory: broken, now: NOW, request: null, ownerFresh: false }).key).toBe('go_home:repair');
    expect(decide({ obs: obs({ time: night, at: [0, 65, 2] }), memory: broken, now: NOW, request: null, ownerFresh: false }).label)
      .not.toBe('在小屋里待着');
    expect(decide({ obs: { ...day, inventory: { 'minecraft:terracotta': 6, 'minecraft:orange_terracotta': 6 } },
      memory: broken, now: NOW, request: null, ownerFresh: false }).key).toBe('repair_hut');
    expect(nextStep('building', 6, { 'minecraft:sand': 12, 'minecraft:red_sand': 3 }, ctx)).not.toBeNull();
    // Enough now: mend it.
    expect(decide({ obs: { ...day, inventory: { ...day.inventory, 'minecraft:oak_planks': 20 } }, memory: broken, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'repair_hut', label: '修小屋' });
  });

  it('tries something else after a dead end instead of repeating it', () => {
    const stuck = memory(value => { value.blocked.chop_tree = { count: 2, until: NOW + 60_000 }; });
    expect(decide({ obs: obs(), memory: stuck, now: NOW, request: null, ownerFresh: false }).call.skill).not.toBe('chop_tree');
  });

  it('visits a place the god made, once', () => {
    const made = memory(value => { value.home.bed = [0, 64, 0]; value.places.push({ kind: 'village_plains', at: [80, 64, 0], madeAt: '', visited: false }); });
    const tools = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:wooden_hoe': 1, 'minecraft:bread': 5, 'minecraft:wheat_seeds': 8 };
    made.farm = { centre: [0, 63, 0], tendedDay: 3, lastHarvest: 0 };
    expect(decide({ obs: obs({ inventory: tools, bed: [0, 64, 0] }), memory: made, now: NOW, request: null, ownerFresh: false })).toMatchObject({ activity: 'visit', label: '去看看新出现的村庄' });
    made.places[0]!.visited = true;
    expect(decide({ obs: obs({ inventory: tools, bed: [0, 64, 0] }), memory: made, now: NOW, request: null, ownerFresh: false }).activity).toBe('wander');
  });

  it('uses a nearby high departure point for a sunlit ravine before settling, never a distant one', () => {
    const trapped = memory(value => {
      value.blocked.trapped = { count: 1, until: NOW + 60_000 };
      value.explore = { yaw: 254, trips: 2, base: [0, 66, -25] };
    });
    const escape = (x: number) => decide({ obs: obs({ at: [x, 44, -10] }), memory: trapped, now: NOW, request: null, ownerFresh: false });
    expect(escape(49).call).toEqual({ skill: 'dig_out', args: { x: 0, y: 66, z: -25 } });
    expect(escape(95).call.args).toEqual({});
    expect(trapped.home.origin).toBeNull();
  });

  it('checks the doorway after failed return trips but never while unsafe or deep underground (738761165)', () => {
    const state = memory(value => {
      value.home = { ...value.home, origin: [196, 65, -99], door: [196, 66, -99], facing: 'west',
        inside: [198, 66, -99], bed: [199, 66, -98], builtAt: 'today' };
      value.blocked.trapped = { count: 1, until: NOW + 60_000 };
    });
    const choose = (extra: Partial<Observation> = {}) => decide({ obs: obs({ at: [228, 63, -72], ...extra }),
      memory: state, now: NOW, request: null, ownerFresh: false });
    expect(choose().key).toBe('dig_out');
    state.blocked['home:no_path'] = { count: 1, until: NOW + 60_000 };
    expect(choose().call).toMatchObject({ skill: 'reopen_path', args: { x: 196, y: 66, z: -99, facing: 'west' } });
    expect(choose({ sky: false, surface: true }).call.skill).toBe('dig_out');
    expect(choose({ threats: [{ type: 'minecraft:creeper', distance: 5 }] }).key).toBe('flee');
    expect(choose({ at: [228, 45, -72] }).key).toBe('dig_out');
    expect(choose({ time: { ...obs().time, timeOfDay: 14500 } }).key).not.toBe('reopen_path');
    state.blocked.reopen_path = { count: 1, until: NOW + 60_000 };
    expect(choose().key).toBe('dig_out');
  });

  it('eats and heals before following a failed route back into danger, unless actually suffocating (959424276)', () => {
    const trapped = memory(value => { value.blocked.trapped = { count: 1, until: NOW + 60_000 }; });
    const here = obs({ sky: false, health: 0.2, food: 17, inventory: { 'minecraft:bread': 1 },
      threats: [{ type: 'minecraft:creeper', distance: 12, hidden: true }] });
    const choose = (cause: string) => decide({ obs: here, memory: trapped, now: NOW,
      request: null, ownerFresh: false, recentHurt: { at: NOW - 1200, cause } });
    expect(choose('explosion.player').key).toBe('eat');
    here.food = 20;
    expect(choose('explosion.player').key).toBe('recover:covered');
    expect(choose('inWall').key).toBe('dig_out');
    here.health = 16;
    expect(choose('explosion.player').key).toBe('dig_out');
  });

  it('digs out when trapped, underground or down an open pit, before anything but danger', () => {
    const trapped = memory(value => { value.blocked.trapped = { count: 1, until: NOW + 60_000 }; value.home.bed = [0, 70, 0]; });
    expect(decide({ obs: obs({ sky: false, at: [5, 40, 5], food: 10, inventory: { 'minecraft:bread': 1 } }), memory: trapped, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'dig_out', call: { skill: 'dig_out', args: { x: 0, y: 70, z: 0 } } });
    expect(decide({ obs: obs({ sky: true, at: [5, 66, 5] }), memory: trapped, now: NOW, request: null, ownerFresh: false })).toMatchObject({ activity: 'dig_out', label: '从坑里挖出去' });
    expect(decide({ obs: obs({ sky: true }), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).not.toBe('dig_out');
  });

  it('stands and fights when running has just failed, and ignores nothing that is shooting at her', () => {
    const zombies = [{ type: 'minecraft:zombie', distance: 3 }];
    const cornered = memory(value => { value.blocked.flee = { count: 1, until: NOW + 60_000 }; });
    expect(decide({ obs: obs({ threats: zombies, health: 7 }), memory: cornered, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'fight', why: '跑不掉了，只能打' });
    // The native fight skill refuses at or below giveUp, so it cannot help at six.
    expect(decide({ obs: obs({ threats: zombies, health: 6 }), memory: cornered, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'shelter', call: { skill: 'dig_in', args: { untilHealth: 14 } } });
    const night = { tick: 1, day: 3, timeOfDay: 15000, raining: false, thundering: false };
    const skeleton = [{ type: 'minecraft:skeleton', distance: 18, targeting: true }];
    expect(decide({ obs: obs({ time: night, threats: skeleton }), memory: memory(), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'shelter', call: { skill: 'dig_in' } });
    expect(decide({ obs: obs({ threats: skeleton }), memory: memory(), now: NOW, request: null, ownerFresh: false })).toMatchObject({ activity: 'flee' });
    // One that has not noticed her is no reason to drop everything.
    expect(decide({ obs: obs({ threats: [{ type: 'minecraft:skeleton', distance: 18 }] }), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).not.toBe('flee');
  });

  it('keeps within reach of home, walks home instead of idling far off, and never ignores a monster shooting at her', () => {
    const hut = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x' }; });
    const tools = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 };
    // Back at world spawn after dying, 230 blocks from her bedless hut: home first, not a stroll at spawn.
    expect(decide({ obs: obs({ at: [230, 64, 0], inventory: tools }), memory: hut, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'go_home', call: { skill: 'go_to', args: { x: 0, y: 65, z: 2 } } });
    const settled = memory(value => { value.home.bed = [0, 64, 0]; value.farm = { centre: [0, 63, 0], tendedDay: 3, lastHarvest: 0 }; });
    const all = { ...tools, 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8 };
    expect(decide({ obs: obs({ at: [80, 64, 0], inventory: all, bed: [0, 64, 0] }), memory: settled, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'go_home', label: '回家' });
    expect(decide({ obs: obs({ at: [10, 64, 0], inventory: all, bed: [0, 64, 0] }), memory: settled, now: NOW, request: null, ownerFresh: false }).activity).toBe('wander');
    // Searching for sheep 200 blocks out from a hut: the search turns back toward home.
    const searching = memory(value => { value.home = { ...value.home, origin: [0, 64, 0], facing: 'north', inside: [0, 65, 2], builtAt: 'x' };
      value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000, reason: 'no_sheep' } as never; value.explore = { yaw: 0, base: [0, 64, 0] } as never; });
    const out = decide({ obs: obs({ at: [0, 64, 200], inventory: { ...tools, 'minecraft:oak_planks': 20 } }), memory: searching, now: NOW, request: null, ownerFresh: false });
    if (out.call.skill === 'explore') expect(Math.abs((((out.call.args!.yaw as number) - 180) % 360 + 540) % 360 - 180)).toBeLessThanOrEqual(60);
    // A witch throwing potions from 10 blocks while running away just failed: fight it or wall herself in, never stroll on.
    const cornered = memory(value => { value.blocked.flee = { count: 1, until: NOW + 60_000 }; });
    const witch = [{ type: 'minecraft:witch', distance: 10, targeting: true }];
    expect(decide({ obs: obs({ threats: witch, health: 12 }), memory: cornered, now: NOW, request: null, ownerFresh: false }).call.skill).toMatch(/fight|dig_in/u);
    cornered.blocked.fight = { count: 1, until: NOW + 60_000 };
    expect(decide({ obs: obs({ threats: witch, health: 12 }), memory: cornered, now: NOW, request: null, ownerFresh: false }).call.skill).toBe('dig_in');
  });

  it('furnishes the empty spot in her hut, then puts some wood by', () => {
    const home = memory(value => {
      value.home = { ...value.home, bed: [0, 64, 0], chest: [2, 64, 0], builtAt: 'x', spots: { furnace: [2, 64, -1] } };
      value.farm = { centre: [0, 63, 4], tendedDay: 3, lastHarvest: 0 };
    });
    const tools = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:wooden_hoe': 1, 'minecraft:bread': 5 };
    expect(decide({ obs: obs({ inventory: tools, bed: [0, 64, 0] }), memory: home, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'home_project', call: { skill: 'mine' } });
    expect(decide({ obs: obs({ inventory: { ...tools, 'minecraft:furnace': 1 }, bed: [0, 64, 0] }), memory: home, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'furnish:furnace', call: { skill: 'place', args: { x: 2, y: 64, z: -1 } } });
    home.home.furnace = [2, 64, -1];
    expect(decide({ obs: obs({ inventory: tools, bed: [0, 64, 0] }), memory: home, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ key: 'stock:wood', call: { skill: 'chop_tree' } });
    expect(decide({ obs: obs({ inventory: { ...tools, 'minecraft:oak_log': 20 }, bed: [0, 64, 0] }), memory: home, now: NOW, request: null, ownerFresh: false }).key).not.toBe('stock:wood');
  });

  it('runs from a polar bear even with a sword, and eats to heal when hurt', () => {
    const sword = { 'minecraft:stone_sword': 1, 'minecraft:bread': 3 };
    expect(decide({ obs: obs({ inventory: sword, threats: [{ type: 'minecraft:polar_bear', distance: 4, targeting: true }] }), memory: memory(), now: NOW, request: null, ownerFresh: false }).activity).toBe('flee');
    expect(decide({ obs: obs({ inventory: sword, health: 7, food: 16 }), memory: memory(), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'eat' }, label: '吃东西回血' });
    expect(decide({ obs: obs({ inventory: sword, health: 7, food: 19 }), memory: memory(), now: NOW, request: null, ownerFresh: false }).call.skill).not.toBe('eat');
  });

  it('looks for food first when hurt with nothing to eat, and does not set off exploring badly hurt for anything else', () => {
    expect(decide({ obs: obs({ health: 9, food: 15, inventory: {} }), memory: memory(), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'get_food', call: { skill: 'hunt' } });
    // Fed, but no sheep near: no trip out for wool while badly hurt.
    const noSheep = memory(value => { value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000 }; });
    const kit = { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:bread': 5 };
    expect(decide({ obs: obs({ health: 9, food: 20, inventory: kit }), memory: noSheep, now: NOW, request: null, ownerFresh: false }).call.skill).not.toBe('explore');
  });

  it('stays by a productive field while hurt but still follows food leads when the crop fails (575133519)', () => {
    const m = memory(value => {
      value.home = { ...value.home, builtAt: 'x', inside: [0, 64, 0], origin: [0, 63, 2], facing: 'south' };
      value.farm = { centre: [15, 59, 8], tendedDay: 25, lastHarvest: 24, growing: 6, checkedTick: 577_000 };
      value.sightings = [{ type: 'minecraft:cow', at: [21, 36, 74], count: 2, tick: 575_000 }];
      value.blocked['hunt:food'] = { count: 1, until: NOW + 60_000 };
    });
    const here = obs({ health: 12, food: 11, time: { ...obs().time, day: 25, tick: 577_545, timeOfDay: 1545 } });
    const next = (o: Partial<Observation> = {}) => decide({ obs: { ...here, ...o }, memory: m, now: NOW, request: null, ownerFresh: false });
    expect(next().key).toBe('farm:wait');
    expect(next({ food: 10, health: 1 }).key).toBe('farm:wait');
    expect(next({ health: 20 }).key).toBe('goto:sighting:minecraft:cow');
    expect(next({ time: { ...here.time, tick: 581_000 } }).call.skill).toBe('farm');
    m.farm!.lastHarvest = 21;
    expect(next().key).toBe('goto:sighting:minecraft:cow');
    m.farm!.lastHarvest = 24;
    m.farm!.growing = 0;
    expect(next().key).toBe('goto:sighting:minecraft:cow');
  });

  it('keeps a live field loaded instead of repeating empty long walks while starving (575133519)', () => {
    const m = memory(value => {
      value.home = { ...value.home, builtAt: 'x', inside: [0, 64, 0], origin: [0, 63, 2], facing: 'south', checkedTick: 9500 };
      value.farm = { centre: [15, 59, 8], tendedDay: 3, lastHarvest: 0, growing: 2, checkedTick: 6500 };
      value.blocked['hunt:food'] = { count: 1, until: NOW + 60_000 };
    });
    const here = obs({ food: 5, inventory: { 'minecraft:wooden_hoe': 1 } });
    here.time.tick = 10_000;
    const next = (o: Partial<Observation> = {}) => decide({ obs: { ...here, ...o }, memory: m, now: NOW, request: null, ownerFresh: false });
    expect(next().key).toBe('farm:wait');
    expect(next({ at: [10, 64, 4] }).key).toBe('go_home');
    m.blocked.go_home = { count: 1, until: NOW + 5000 };
    expect(next({ at: [15, 59, 9], health: 1, food: 0 })).toMatchObject({ key: 'farm:wait', call: { skill: 'rest' } });
    delete m.blocked.go_home;
    expect(next({ food: 10 }).call.skill).toBe('explore');
    expect(next({ inventory: { 'minecraft:bread': 1 } }).call.skill).toBe('eat');
    expect(next({ at: [180, 64, 0] }).key).not.toBe('farm:wait');
    here.time.tick = 10_500;
    expect(next()).toMatchObject({ key: 'farm', call: { args: { till: 4 } } });
    m.farm!.growing = 0;
    expect(next().call.skill).toBe('explore');
    m.farm!.growing = 2;
    m.blocked.farm = { count: 1, until: NOW + 6000 };
    expect(next().call.skill).toBe('explore');
  });

  it('replaces a missing hoe with supplies at home before expanding a six-row subsistence field', () => {
    const m = memory(value => {
      value.home = { ...value.home, builtAt: 'x', inside: [0, 64, 0], origin: [0, 63, 2], facing: 'south',
        craftingTable: [1, 64, 1], checkedTick: 950 };
      value.farm = { centre: [0, 63, -7], tendedDay: 2, lastHarvest: 2, growing: 6 };
    });
    const kit = { 'minecraft:oak_planks': 6, 'minecraft:stick': 2, 'minecraft:wheat_seeds': 18 };
    const next = (extra: Partial<Observation> = {}) => decide({ obs: obs({ health: 17, food: 17, sky: false, inventory: kit, ...extra }),
      memory: m, now: NOW, request: null, ownerFresh: false });
    expect(next().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:wooden_hoe' } });
    expect(next({ inventory: { ...kit, 'minecraft:wooden_hoe': 1 } }).call).toMatchObject({ skill: 'farm', args: { till: 4 } });
    expect(next({ food: 7, health: 5 }).call.skill).toBe('farm');
    expect(next({ inventory: { 'minecraft:wheat_seeds': 18 } }).call.skill).toBe('farm');
    expect(next({ inventory: { ...kit, 'minecraft:wheat_seeds': 2 } }).call.skill).toBe('farm');
    m.blocked['craft:minecraft:wooden_hoe'] = { count: 1, until: NOW + 60_000 };
    expect(next().call.skill).toBe('farm');
    delete m.blocked['craft:minecraft:wooden_hoe'];
    m.farm!.growing = 12;
    expect(next().call.skill).toBe('farm');
  });

  it('looks for seed for a sparse field while healthy even when the last meal is gone', () => {
    const m = memory(value => {
      value.home = { ...value.home, builtAt: 'x', inside: [0, 64, 0], origin: [0, 63, 2], facing: 'south', checkedTick: 950 };
      value.farm = { centre: [15, 59, 8], tendedDay: 2, lastHarvest: 0, growing: 2 };
    });
    const kit = { 'minecraft:wooden_hoe': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:stone_axe': 1 };
    const next = (food: number) => decide({ obs: obs({ food, inventory: kit }), memory: m, now: NOW, request: null, ownerFresh: false });
    expect(next(17)).toMatchObject({ key: 'mine:grass', call: { skill: 'mine', args: {
      blocks: ['minecraft:short_grass', 'minecraft:tall_grass', 'minecraft:fern', 'minecraft:large_fern'],
    } } });
    expect(next(7).key).toBe('farm');
    m.blocked['mine:grass'] = { count: 1, until: NOW + 60_000 };
    expect(next(17).key).toBe('farm');
  });

  it('goes further afield for food when hurt with nothing to eat, but only by daylight', () => {
    // Seed 22, r21: at 6 health, no food and no animals near, she carried on her day and never healed.
    const hungry = memory(value => { value.blocked['hunt:food'] = { count: 1, until: NOW + 60_000 }; });
    expect(decide({ obs: obs({ health: 6, food: 15, inventory: {} }), memory: hungry, now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ call: { skill: 'explore' }, label: '去远一点的地方找吃的' });
    const evening = { tick: 1, day: 3, timeOfDay: 11_800, raining: false, thundering: false };
    expect(decide({ obs: obs({ health: 6, food: 15, inventory: {}, time: evening }), memory: hungry, now: NOW, request: null, ownerFresh: false }).call.skill).not.toBe('explore');
  });

  it('looks for wool at the nearest remembered sheep, and explores if the trip is blocked or too far', () => {
    const wool = obs({ inventory: { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:white_wool': 2 } });
    const searching = memory(value => { value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000 }; });
    searching.sightings = [
      { type: 'minecraft:cow', at: [50, 64, 0], count: 1, tick: 900 },
      { type: 'minecraft:sheep', at: [180, 64, 0], count: 4, tick: 950 },
      { type: 'minecraft:sheep', at: [120, 64, 0], count: 1, tick: 900 },
    ];
    const next = () => decide({ obs: wool, memory: searching, now: NOW, request: null, ownerFresh: false });
    expect(next()).toMatchObject({ key: 'goto:sighting:minecraft:sheep', label: '去之前看到羊的地方',
      call: { skill: 'go_to', args: { x: 120, y: 64, z: 0, reach: 8 } } });
    searching.blocked['goto:sighting:minecraft:sheep'] = { count: 1, until: NOW + 60_000 };
    expect(next().call.skill).toBe('explore');
    delete searching.blocked['goto:sighting:minecraft:sheep'];
    searching.sightings = [{ type: 'minecraft:sheep', at: [300, 64, 0], count: 1, tick: 900 }];
    expect(next().call.skill).toBe('explore');
  });

  it('ignores a buried food memory while still following an open pasture on a slope', () => {
    const hungry = memory(value => {
      value.blocked['hunt:food'] = { count: 1, until: NOW + 60_000 };
      value.home.bed = [98, 67, -963];
      value.sightings = [
        { type: 'minecraft:chicken', at: [102, 23, -922], count: 1, tick: 900 },
        { type: 'minecraft:rabbit', at: [174, 60, -960], count: 1, tick: 900 },
      ];
    });
    const input = { obs: obs({ at: [98, 67, -963], food: 11 }), memory: hungry, now: NOW, request: null, ownerFresh: false };
    expect(decide(input)).toMatchObject({ key: 'goto:sighting:minecraft:rabbit', call: { args: { pasture: true } } });
    hungry.sightings!.pop();
    expect(decide(input).key).not.toBe('goto:sighting:minecraft:chicken');
  });

  it('looks for food at a remembered animal within range of home and keeps the daylight rule when hurt', () => {
    const hungry = memory(value => {
      value.blocked['hunt:food'] = { count: 1, until: NOW + 60_000 };
      value.blocked['goto:sighting:minecraft:pig'] = { count: 1, until: NOW + 60_000 };
      value.home.bed = [0, 64, 0];
      value.sightings = [
        { type: 'minecraft:cow', at: [170, 64, 0], count: 1, tick: 900 },
        { type: 'minecraft:pig', at: [90, 64, 0], count: 2, tick: 900 },
        { type: 'minecraft:rabbit', at: [20, 64, 0], count: 1, tick: 900 },
      ];
    });
    const morning = obs({ at: [130, 64, 0], health: 6, food: 15 });
    const input = { obs: morning, memory: hungry, now: NOW, request: null, ownerFresh: false };
    expect(decide(input)).toMatchObject({ key: 'goto:sighting:minecraft:rabbit', label: '去之前看到兔子的地方',
      call: { skill: 'go_to', args: { x: 20, y: 64, z: 0, reach: 8 } } });
    const dusk = { ...morning, time: { ...morning.time, timeOfDay: 11_800 } };
    expect(decide({ ...input, obs: dusk }).key).toBe('go_home');
  });

  it('can still return to a sheep sighting after an aimless search failed', () => {
    const kit = { 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1, 'minecraft:wooden_pickaxe': 1 };
    const searching = memory(value => {
      value.home.craftingTable = [1, 64, 1];
      value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000 };
      value.blocked.explore = { count: 1, until: NOW + 60_000 };
      value.sightings = [{ type: 'minecraft:sheep', at: [120, 64, 0], count: 1, tick: 900 }];
    });
    const next = () => decide({ obs: obs({ inventory: kit }), memory: searching, now: NOW, request: null, ownerFresh: false });
    expect(next().key).toBe('goto:sighting:minecraft:sheep');
    searching.blocked['goto:sighting:minecraft:sheep'] = { count: 1, until: NOW + 60_000 };
    expect(next().call.skill).toBe('build_hut');
  });

  it('turns back toward her base when she has wandered far looking for things', () => {
    const far = memory(value => { value.blocked['hunt:sheep'] = { count: 1, until: NOW + 60_000 }; value.explore = { yaw: 70, trips: 2, base: [0, 64, 0] };
      value.home.craftingTable = [500, 64, 0]; });
    const wool = { 'minecraft:white_wool': 2, 'minecraft:oak_planks': 64, 'minecraft:oak_door': 1, 'minecraft:wooden_pickaxe': 1 };
    const intention = decide({ obs: obs({ at: [500, 64, 0], inventory: wool }), memory: far, now: NOW, request: null, ownerFresh: false });
    expect(intention.call.skill).toBe('explore');
    // Back toward x = 0 is west, yaw 90 (give or take 60).
    const yaw = Number(intention.call.args?.yaw);
    expect(yaw).toBeGreaterThanOrEqual(30); expect(yaw).toBeLessThanOrEqual(150);
  });

  it('prepares shelter at dusk even with tools but preserves a usable bed', () => {
    const dusk = { ...obs().time, timeOfDay: 11_500 };
    const inventory = { 'minecraft:oak_log': 3, 'minecraft:stone_pickaxe': 1 };
    const input = { memory: memory(), now: NOW, request: null, ownerFresh: false };
    expect(decide({ ...input, obs: obs({ time: dusk, inventory }) }).call.skill).toBe('dig_in');
    expect(decide({ ...input, obs: obs({ time: dusk, inventory: { ...inventory, 'minecraft:white_bed': 1 } }) }).call.skill).not.toBe('dig_in');
  });

  it('hides from a thunderstorm: home to bed when close, otherwise digs in', () => {
    const storm = { tick: 1, day: 3, timeOfDay: 5000, raining: true, thundering: true };
    expect(decide({ obs: obs({ time: storm, bed: [10, 64, 10] }), memory: memory(), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'sleep', label: '回家躲雷' });
    expect(decide({ obs: obs({ time: storm }), memory: memory(), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'shelter', call: { skill: 'dig_in' } });
  });

  it('shelters where she is when home is too far for the night, and heads home by day', () => {
    const night = obs({ time: { tick: 1, day: 3, timeOfDay: 15000, raining: false, thundering: false }, at: [700, 64, 0], bed: [0, 64, 0] });
    expect(decide({ obs: night, memory: memory(), now: NOW, request: null, ownerFresh: false })).toMatchObject({ activity: 'shelter', call: { skill: 'dig_in' } });
    const tools = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:wooden_hoe': 1, 'minecraft:bread': 5 };
    expect(decide({ obs: obs({ at: [700, 64, 0], bed: [0, 64, 0], inventory: tools }), memory: memory(), now: NOW, request: null, ownerFresh: false }))
      .toMatchObject({ activity: 'go_home', call: { skill: 'go_to', args: { x: 0 } } });
  });

  it('reports needs between 0 and 1', () => {
    const value = needs(obs({ food: 10, health: 10, threats: [{ type: 'minecraft:zombie', distance: 4 }] }), memory(), NOW);
    expect(value.hunger).toBeCloseTo(0.5);
    expect(value.safety).toBeGreaterThan(0.5);
    for (const n of Object.values(value)) { expect(n).toBeGreaterThanOrEqual(0); expect(n).toBeLessThanOrEqual(1); }
  });

  it('finishes a log request once she carries enough', () => {
    expect(requestStep({ kind: 'logs', count: 4 }, obs({ inventory: { 'minecraft:oak_log': 5 } }), memory(), NOW)).toBeNull();
    expect(requestStep({ kind: 'logs', count: 4 }, obs({ inventory: { 'minecraft:oak_log': 1 } }), memory(), NOW)).toMatchObject({ call: { skill: 'chop_tree' } });
  });
});

describe('expeditions and collection', () => {
  const hut = memory(v => { v.home = { ...v.home, builtAt: 'today', inside: [0, 64, 0], bed: [1, 64, 1] }; });
  const base = { memory: hut, now: NOW, ownerFresh: false };
  it('keeps home coordinates and sleep out of both other dimensions', () => {
    for (const dimension of ['minecraft:the_nether', 'minecraft:the_end']) {
      const away = obs({ dimension, time: { ...obs().time, timeOfDay: 16000 } });
      expect(decide({ ...base, obs: away, request: null }).call.skill).toBe('rest');
      expect(decide({ ...base, obs: away, request: { kind: 'scout', dimension: 'overworld' } }).call)
        .toEqual({ skill: 'portal_scout', args: { dimension: 'overworld' } });
      expect(requestStep({ kind: 'station', chest: [2, 64, 2] }, away, hut, NOW)).toEqual({ blocked: 'return_first' });
    }
  });
  it('checks readiness for a departure but allows a return', () => {
    expect(requestStep({ kind: 'scout', dimension: 'the_end' }, obs({ health: 14 }), hut, NOW)).toEqual({ blocked: 'not_ready' });
    expect(requestStep({ kind: 'scout', dimension: 'overworld' }, obs(), hut, NOW)).toEqual({ blocked: 'already_home' });
    expect(requestStep({ kind: 'scout', dimension: 'overworld' }, obs({ dimension: 'minecraft:the_nether', health: 10 }), hut, NOW))
      .toMatchObject({ call: { skill: 'portal_scout' } });
  });
  it('uses raw supplies or existing components and rejects insufficient iron', () => {
    const station = { kind: 'station', chest: [2, 64, 2] } as const;
    const step = (inventory: Record<string, number>) => requestStep({ kind: station.kind, chest: [...station.chest] }, obs({ inventory }), hut, NOW);
    expect(step({})).toEqual({ blocked: 'station_iron' });
    expect(step({ 'minecraft:iron_ingot': 5, 'minecraft:oak_planks': 16 })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:chest', count: 2 } } });
    expect(step({ 'minecraft:iron_ingot': 5, 'minecraft:chest': 2 })).toMatchObject({ call: { args: { item: 'minecraft:hopper' } } });
    expect(step({ 'minecraft:chest': 1, 'minecraft:hopper': 1, 'minecraft:lever': 1, 'minecraft:cobblestone': 1 }))
      .toMatchObject({ finishesRequest: true, call: { skill: 'collection_station', args: { x: 2, y: 64, z: 2 } } });
  });
});

it('keeps building after sleeping on a temporary bed, without taking over an existing home', () => {
  const site = memory(v => { v.home.bed = [1, 64, 0]; v.home.campBed = true; });
  const input = { obs: obs({ inventory: { 'minecraft:oak_planks': 100, 'minecraft:oak_door': 1,
    'minecraft:crafting_table': 1, 'minecraft:chest': 1, 'minecraft:bread': 5 } }),
    memory: site, now: NOW, request: null, ownerFresh: false };
  expect(decide(input).call.skill).toBe('build_hut');
  delete site.home.campBed;
  expect(decide(input).call.skill).not.toBe('build_hut');
});

const kit = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:oak_log': 17,
  'minecraft:wooden_hoe': 1, 'minecraft:bread': 3 };
const settled = () => memory(value => {
  value.home = { ...value.home, inside: [0, 64, 0], bed: [1, 64, 1], chest: [1, 64, 0], builtAt: 'today',
    craftingTable: [1, 64, -1], furnace: [0, 64, 1], checkedTick: 900 };
  value.farm = { centre: [5, 63, 3], tendedDay: 3, lastHarvest: 2 };
});
const choose = (value: LifeMemory, inventory: Record<string, number>, extra: Partial<Observation> = {}) =>
  decide({ obs: obs({ inventory, ...extra }), memory: value, now: NOW, request: null, ownerFresh: false });

describe('survival and production after settling down', () => {
  settledSupplies();
  settledForaging();
  settledTools();
  settledShelter();
  settledRearDoor();
  settledBlockade();
  settledCover();
  settledDaylight();
  settledMining();
  settledReturn();
  settledWorkshop();
});

function settledSupplies() {
  it('clears mesa spoil at the chest before making more tools, even after empty general deposits', () => {
    const m = settled();
    m.home.bed = null;
    m.blocked.store = { count: 5, until: NOW + 5000 };
    const full = { 'minecraft:terracotta': 440, 'minecraft:orange_terracotta': 151, 'minecraft:oak_log': 16,
      'minecraft:brown_wool': 1, 'minecraft:string': 3, 'minecraft:bone': 1, 'minecraft:wheat_seeds': 63 };
    expect(choose(m, full, { freeSlots: 0 })).toMatchObject({ key: 'store:clay',
      call: { skill: 'chest_store', args: { items: ['minecraft:terracotta'], count: 128, stationary: true } } });
    expect(choose(m, { ...full, 'minecraft:bread': 1 }, { freeSlots: 0, food: 8 }).call.skill).toBe('eat');
    expect(choose(m, full, { freeSlots: 0, at: [62, 64, 0] }).key).not.toBe('store:clay');
    expect(choose(m, full, { freeSlots: 0, time: { ...obs().time, timeOfDay: 17700 } }).call)
      .toMatchObject({ skill: 'chest_store', args: { stationary: true } });
  });

  it('reserves a stack for the next roof, never puts away glazed tiles or dyes for the first bed', () => {
    const m = settled();
    m.home.bed = null;
    const mixed = { ...kit, 'minecraft:red_terracotta': 64, 'minecraft:white_terracotta': 27,
      'minecraft:white_glazed_terracotta': 82, 'minecraft:bone': 2, 'minecraft:poppy': 2, 'minecraft:string': 2 };
    expect(choose(m, mixed, { freeSlots: 2 }).call)
      .toMatchObject({ skill: 'chest_store', args: { items: ['minecraft:white_terracotta'], count: 27 } });
    const kept = { ...mixed, 'minecraft:white_terracotta': 0 };
    expect(choose(m, kept, { freeSlots: 2 }).call.skill).not.toBe('chest_store');
    expect(choose(m, { ...kept, 'minecraft:leaf_litter': 42 }, { freeSlots: 2 }).call)
      .toMatchObject({ skill: 'chest_store', args: { items: ['minecraft:leaf_litter'] } });
    expect(choose(m, { ...kit, 'minecraft:terracotta': 109 }, { freeSlots: 2 }).call)
      .toMatchObject({ skill: 'chest_store', args: { items: ['minecraft:terracotta'], count: 45 } });
  });

  it('does not start a long food trip just to top up between harvests', () => {
    const farm = settled();
    farm.farm = { centre: [5, 63, 3], tendedDay: 3, lastHarvest: 2, checkedTick: 980,
      growing: 12, growth: { advancedAt: 980, age: 52 } };
    farm.pantry = { at: farm.home.chest!, bread: 1 };
    const bag = { ...kit, 'minecraft:bread': 1, 'minecraft:wheat': 2 };
    expect(choose(farm, bag, { food: 16 }).call.skill).not.toBe('hunt');
    expect(choose(farm, { ...bag, 'minecraft:bread': 0 }, { food: 12 }).key).toBe('pantry:take');
    farm.farm.growing = 0;
    expect(choose(farm, bag, { food: 16 }).call.skill).toBe('hunt');
  });

  it('does not descend seven blocks toward an unseen drowned when a zombie is also following', () => {
    const first = choose(settled(), kit, { at: [-414, 65, -106], sky: false, light: 0, food: 15, threats: [
      { type: 'minecraft:drowned', at: [-413, 58, -104], distance: 7.4, hidden: true },
      { type: 'minecraft:skeleton', at: [-412, 55, -106], distance: 10.1, hidden: true, terrainScreen: true },
      { type: 'minecraft:zombie', at: [-423, 70, -96], distance: 15, targeting: true },
    ] });
    expect(first.call.skill).toBe('flee');
  });

  it('replaces a spent wooden pick before looking for more stone, without changing the observed inventory', () => {
    const inventory = { 'minecraft:wooden_pickaxe': 1, 'minecraft:oak_planks': 7, 'minecraft:oak_log': 12,
      'minecraft:stick': 2, 'minecraft:bread': 4 };
    const spentPicks = { 'minecraft:wooden_pickaxe': 1 };
    expect(choose(settled(), inventory, { spentPicks })).toMatchObject({ call: {
      skill: 'craft', args: { item: 'minecraft:wooden_pickaxe', count: 1 } } });
    expect(inventory['minecraft:wooden_pickaxe']).toBe(1);
    expect(choose(settled(), { ...inventory, 'minecraft:wooden_pickaxe': 2 }, { spentPicks }).call.skill).toBe('mine');
    expect(choose(settled(), inventory).call.skill).toBe('mine');
    expect(choose(settled(), inventory, { spentPicks, food: 9 }).call.skill).toBe('eat');
  });

  it('can start a first shelter at dusk beneath leaves without treating a roof as open country', () => {
    const shelter = (surface: boolean) => decide({ obs: obs({ sky: false, surface, time: { ...obs().time, timeOfDay: 11900 } }),
      memory: memory(), now: NOW, request: null, ownerFresh: false });
    expect(shelter(true).call.skill).toBe('dig_in');
    expect(shelter(false).call.skill).not.toBe('dig_in');
  });
}

function settledForaging() {
  it('uses bone meal once on bare wild turf when the nearby grasses dropped no seeds', () => {
    const m = settled();
    m.home.bed = null;
    m.farm = null;
    const turf: [number, number, number] = [11, 63, 2];
    const land = { forage: { seeds: false, turf } };
    const bag = { ...kit, 'minecraft:bone': 2 };
    const fed = { ...kit, 'minecraft:bone_meal': 3 };
    m.blocked['mine:grass'] = { count: 3, until: NOW + 6000 };
    expect(choose(m, bag, land).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:bone_meal', count: 3 } });
    expect(choose(m, fed, land).call).toEqual({ skill: 'grow_grass', args: { x: 11, y: 63, z: 2 } });
    expect(choose(m, { ...fed, 'minecraft:wheat_seeds': 1 }, land).key).not.toBe('grow_grass');
    expect(choose(m, { ...bag, 'minecraft:bone': 1, 'minecraft:black_wool': 1 }, land).call.args?.item)
      .not.toBe('minecraft:bone_meal');
    expect(choose(m, fed, { ...land, threats: [{ type: 'minecraft:creeper', distance: 4 }] }).key).not.toBe('grow_grass');
    expect(choose(m, fed, { ...land, health: 8 }).key).not.toBe('grow_grass');
    expect(choose(m, fed, { ...land, time: { ...obs().time, timeOfDay: 8500 } }).key).not.toBe('grow_grass');
    expect(choose(m, fed, { ...land, time: { ...obs().time, raining: true } }).key).not.toBe('grow_grass');
    expect(choose(m, fed, { forage: { seeds: false, turf: [77, 64, 0] } }).key).not.toBe('grow_grass');
    m.grassDay = obs().time.day;
    expect(choose(m, fed, land).key).not.toBe('grow_grass');
    delete m.blocked['mine:grass'];
    expect(choose(m, fed, { forage: { seeds: true } }).key).toBe('mine:grass');
  });

  it('takes wild provisions on a food trip and carries the first seeds back before wandering farther', () => {
    const value = settled();
    value.home.bed = null;
    value.farm = null;
    const gear = { 'minecraft:stone_hoe': 1 };
    const at = [65, 64, 6] as const;
    const seen: Partial<Observation> = { at: [...at], forage: { seeds: true, berries: [68, 64, 5] }, food: 10 };
    expect(choose(value, gear, seen).call).toEqual({ skill: 'forage', args: { x: 68, y: 64, z: 5 } });
    value.blocked.forage = { count: 1, until: NOW + 5000 };
    expect(choose(value, gear, seen).key).toBe('mine:grass');
    expect(choose(value, { ...gear, 'minecraft:wheat_seeds': 2 }, seen).call)
      .toMatchObject({ skill: 'go_to', args: { x: 0, y: 64, z: 0 } });
    expect(choose(value, gear, { ...seen, forage: undefined }).call.skill).toBe('hunt');
    expect(choose(value, gear, { ...seen, health: 3 }).key).not.toBe('mine:grass');
    delete value.blocked.forage;
    expect(choose(value, gear, { ...seen, forage: { seeds: false, berries: [165, 64, 6] } }).call.skill).toBe('hunt');
    expect(choose(value, gear, { ...seen, food: 17, forage: { seeds: true } }).key).toBe('mine:grass');
    expect(choose(value, gear, { ...seen, time: { ...obs().time, timeOfDay: 11300 } }).key).toBe('shelter:hut');
  });
}

function settledTools() {
  it('packs a sound pick for a lower clay bench only after a safe farm morning and an empty stone trip', () => {
    const value = settled();
    value.home.furnace = null;
    value.stoneSearchDay = 2;
    value.farm = { centre: [6, 63, 1], growing: 11, tendedDay: 3, lastHarvest: 2 };
    const bag = { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 3, 'minecraft:oak_log': 6,
      'minecraft:wooden_hoe': 1, 'minecraft:oak_planks': 5, 'minecraft:terracotta': 28, 'minecraft:stick': 4 };
    const ready = { stoneUses: 54, freeSlots: 8, health: 20, food: 19 };
    expect(choose(value, bag, ready)).toMatchObject({ key: 'stone:quarry',
      call: { skill: 'mine', args: { quarry: true, x: 0, y: 64, z: 0 } } });
    expect(choose(value, bag, { ...ready, stoneUses: 10 }).call.args).toMatchObject({ item: 'minecraft:wooden_pickaxe' });
    const field = { ...ready, at: [6, 64, 0] as [number, number, number] };
    const deep = { type: 'minecraft:skeleton', distance: 11, at: [6, 53, 0] as [number, number, number],
      hidden: true, terrainScreen: true };
    expect(choose(value, bag, { ...field, threats: [deep] }).key).toBe('stone:quarry');
    for (const hazard of [{ ...deep, targeting: true }, { ...deep, hidden: false }, { ...deep, terrainScreen: false },
      { ...deep, type: 'minecraft:creeper' }, { ...deep, at: [7, 62, 1] as [number, number, number] }])
      expect(choose(value, bag, { ...field, threats: [hazard] }).key).not.toBe('stone:quarry');
    for (const changed of [{ health: 15 }, { freeSlots: 3 }, { food: 15 }, { time: { ...obs().time, raining: true } },
      { at: [55, 64, 0] as [number, number, number] }, { threats: [{ type: 'minecraft:creeper', distance: 11 }] }])
      expect(choose(value, bag, { ...ready, ...changed }).key).not.toBe('stone:quarry');
    expect(choose(value, { ...bag, 'minecraft:bread': 1 }, ready).key).not.toBe('stone:quarry');
    expect(choose(value, { ...bag, 'minecraft:terracotta': 1 }, ready).key).not.toBe('stone:quarry');
    const better = { ...bag, 'minecraft:stone_pickaxe': 1, 'minecraft:cobblestone': 5 };
    expect(choose(value, better, ready).key).toBe('stone:quarry');
    expect(choose(value, { ...better, 'minecraft:cobblestone': 8 }, ready).key).not.toBe('stone:quarry');
    value.farm.tendedDay = 2;
    expect(choose(value, bag, ready).key).toBe('farm');
    value.farm.tendedDay = 3;
    value.quarryDay = 2;
    expect(choose(value, bag, ready).key).not.toBe('stone:quarry');
  });

  it('tends and bakes before upgrading a pick in the badlands (346148959)', () => {
    const hut = settled();
    hut.home.bed = hut.home.furnace = null;
    hut.farm = { centre: [9, 63, 3], growing: 6, tendedDay: 2, lastHarvest: 2 };
    const onHand = { 'minecraft:wooden_pickaxe': 1, 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 5,
      'minecraft:oak_log': 4, 'minecraft:stick': 4 };
    const morning = { health: 16, food: 17, time: { ...obs().time, timeOfDay: 525 } };
    expect(choose(hut, onHand, morning).key).toBe('farm');
    hut.farm.tendedDay = 3;
    expect(choose(hut, { ...onHand, 'minecraft:wheat': 3 }, morning).call.args).toMatchObject({ item: 'minecraft:bread' });
    hut.blocked.mine = { count: 1, until: NOW + 120_000 };
    expect(choose(hut, onHand, morning).call.skill).not.toBe('explore');
    const packed = { ...onHand, 'minecraft:bread': 3 };
    expect(choose(hut, packed, morning).key).toBe('eat');
    const rested = { ...morning, health: 20, food: 20 };
    expect(choose(hut, packed, rested)).toMatchObject({ key: 'stone:scout', call: { skill: 'explore', args: { distance: 64 } } });
    expect(choose(hut, packed, { ...rested, at: [53, 64, 3] }).key).not.toBe('stone:scout');
    hut.stoneSearchDay = 3;
    expect(choose(hut, packed, rested).key).not.toBe('stone:scout');
    delete hut.blocked.mine;
    expect(choose(hut, packed, rested).call.skill).toBe('mine');
  });
}

function settledShelter() {
  it('turns back before another empty food trip strands her after dark (753289885)', () => {
    const value = settled();
    value.home.bed = null;
    value.farm = null;
    value.blocked['hunt:food'] = { count: 3, until: NOW + 60_000 };
    const step = (timeOfDay: number, x: number, food = 0, health = 0.6) => choose(value, {},
      { food, health, time: { ...obs().time, timeOfDay }, at: [x, 64, 0] });
    expect(step(2000, 0).call.skill).toBe('explore');
    expect(step(3500, 132).call).toMatchObject({ skill: 'go_to', args: { x: 0, y: 64, z: 0 } });
    expect(step(7900, 133).key).toBe('shelter:hut');
    expect(step(9259, 68, 12, 11.5).key).toBe('shelter:hut');
    expect(step(8144, 4, 12, 11.5).call.skill).not.toBe('explore');
    expect(step(9500, 195, 10, 16).key).toBe('shelter:hut');
    expect(step(11179, 70).key).toBe('shelter:hut');
    expect(step(11179, 0).call.skill).toBe('rest');
    value.blocked['shelter:hut'] = { count: 1, until: NOW + 60_000 };
    expect(step(11179, 77).call.skill).toBe('dig_in');
    expect(step(11179, 0).call.skill).toBe('rest');
  });

  it('starts a food plot at a bedless hut even if the nearby grass yielded only one seed', () => {
    const value = settled();
    value.home.bed = null;
    value.farm = null;
    value.blocked['mine:grass'] = { count: 2, until: NOW + 5000 };
    expect(choose(value, { ...kit, 'minecraft:wheat_seeds': 1 }).call).toMatchObject({
      skill: 'farm', args: { findShore: true, x: 0, y: 63, z: 0 },
    });
    value.home.repair = { need: 'minecraft:oak_planks', count: 3 };
    expect(choose(value, { ...kit, 'minecraft:wheat_seeds': 1 }).key).not.toBe('farm:new');
  });

  it('seeks fresh food instead of sending her straight back to an immature field when injured', () => {
    const value = settled();
    const low = { food: 15, health: 14 };
    expect(choose(value, {}, low).call.skill).toBe('hunt');
    value.farm!.tendedDay = 2;
    expect(choose(value, {}, low).call.skill).toBe('farm');
    expect(choose(value, { 'minecraft:bread': 1 }, { health: 10, food: 15 }).call.skill).toBe('eat');
  });

  it('waits on a partial floor in a bedless hut but still walks from the doorway', () => {
    const hut = settled();
    hut.home.bed = null;
    const night = { time: { ...obs().time, timeOfDay: 17000 }, sky: false };
    expect(choose(hut, kit, { ...night, at: [0, 63, 0] }).call.skill).toBe('rest');
    expect(choose(hut, kit, { ...night, at: [1, 64, 0] }).key).toBe('shelter:hut');
  });

  it('keeps a sheltered player inside until sunrise and lets her eat while waiting', () => {
    const hut = settled();
    const morning = (timeOfDay: number) => ({ time: { ...obs().time, timeOfDay } });
    for (const time of [23560, 120]) {
      expect(choose(hut, kit, morning(time)).key).toBe('wait_dawn');
      expect(choose(hut, kit, { ...morning(time), health: 12, food: 14 }).call.skill).toBe('eat');
    }
    expect(choose(hut, kit, morning(850)).key).not.toBe('wait_dawn');
  });

  it('turns the iron she carries into the next piece at her own table while waiting for dawn or dark', () => {
    const hut = settled();
    const armed = { ...kit, 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1, 'minecraft:iron_ingot': 3 };
    for (const timeOfDay of [23560, 120]) {
      const d = choose(hut, armed, { time: { ...obs().time, timeOfDay } });
      expect(d).toMatchObject({ activity: 'tools', call: { skill: 'craft', args: { item: 'minecraft:bucket', count: 1, stationary: true } } });
    }
    expect(choose(hut, { ...armed, 'minecraft:iron_ingot': 2 }, { time: { ...obs().time, timeOfDay: 120 } }).key).toBe('wait_dawn');
  });
}

function settledRearDoor() {
  it('can prepare a back door indoors with a skeleton pinned at the front and a screened cave below (1553755893)', () => {
    const hut = settled();
    hut.home.origin = [0, 63, -2];
    hut.home.door = [0, 64, -2];
    hut.home.facing = 'north';
    hut.home.bed = null;
    hut.home.survey = { site: hut.home.origin, base: [[2, 1, 4, 1, 'oak_planks'], [2, 2, 4, 1, 'oak_planks']], additions: [] };
    hut.farm = { centre: [7, 63, 0], tendedDay: 1, lastHarvest: 1, growing: 12 };
    const front = { type: 'minecraft:skeleton', at: hut.home.door, hidden: true, distance: 2.2 };
    const cave: NonNullable<Observation['threats']>[number] = { type: 'minecraft:zombie',
      at: [3, 52, -6], hidden: true, distance: 14.3, terrainScreen: true };
    const here = obs({ sky: false, food: 19, inventory: { 'minecraft:oak_log': 17, 'minecraft:oak_planks': 2 },
      threats: [front, cave, { ...cave, type: 'minecraft:creeper', confined: true }] });
    let watch = watchDoor(null, here, hut);
    const next = (update: Partial<Observation> = {}) => decide({ obs: { ...here, ...update }, memory: hut, doorWatch: watch,
      now: NOW, request: null, ownerFresh: false });
    for (let i = 0; i < 12; i++) {
      expect(next().key).toBe('wait_inside');
      here.time.tick += 400;
      here.time.timeOfDay += 400;
      watch = watchDoor(watch, here, hut);
    }
    expect(next().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:oak_planks', stationary: true } });
    here.inventory = { 'minecraft:oak_planks': 10 };
    expect(next().call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:oak_door', stationary: true } });
    here.inventory = { 'minecraft:oak_door': 3, 'minecraft:oak_planks': 4 };
    expect(next().call).toMatchObject({ skill: 'rear_exit', args: { install: true } });
    for (const unsafe of [{ ...cave, targeting: true }, { ...cave, hidden: false }, { ...cave, terrainScreen: false },
        { ...cave, type: 'minecraft:creeper' }, { ...cave, at: [0, 63, -3] as [number, number, number] }]) {
      expect(next({ threats: [front, unsafe] }).call.skill).not.toBe('rear_exit');
    }
    expect(next({ threats: [{ ...front, targeting: true }] }).key).toBe('wait_inside');
    expect(next({ food: 15 }).key).toBe('wait_inside');
    expect(next({ health: 16 }).key).toBe('wait_inside');
    hut.farm.growing = 0;
    expect(next().key).toBe('wait_inside');
  });

  it('uses the wheat at home when a closed door physically separates the skeleton after returning (1553755893)', () => {
    const hut = settled();
    hut.home.origin = [0, 63, -2];
    hut.home.door = [0, 64, -2];
    hut.home.facing = 'north';
    hut.home.bed = null;
    hut.home.rearTripDay = 3;
    const mob = { type: 'minecraft:skeleton', distance: 1.8, hidden: true, at: hut.home.door, closedDoor: true };
    const next = (threat = mob, extra: Partial<Observation> = {}) => choose(hut, { 'minecraft:wheat': 12 },
      { sky: false, health: 20, food: 19, threats: [threat], ...extra });
    expect(next().call).toMatchObject({ skill: 'craft', args: { stationary: true, item: 'minecraft:bread' } });
    const unsafe = [{ ...mob, closedDoor: false }, { ...mob, targeting: true }, { ...mob, hidden: false },
      { ...mob, at: [0, 64, -1] as [number, number, number] }, { ...mob, type: 'minecraft:creeper' }];
    for (const threat of unsafe) expect(next(threat).call.skill).not.toBe('craft');
    expect(next(mob, { at: [0, 64, -1] }).call.skill).not.toBe('craft');
  });
}

function settledBlockade() {
  it('asks for a checked way out behind the hut when the field has been cut off for days (346148959)', () => {
    const hut = settled();
    hut.home.bed = null;
    hut.home.origin = [0, 63, -2];
    hut.home.door = [0, 64, -2];
    hut.home.facing = 'north';
    hut.home.survey = { site: hut.home.origin, base: [[2, 1, 4, 1, 'oak_planks'], [2, 2, 4, 1, 'oak_planks']], additions: [] };
    hut.farm = { centre: [26, 62, -27], growing: 10, tendedDay: 47, lastHarvest: 47 };
    const guard = { type: 'minecraft:creeper', hidden: true, at: [3, 64, -15] as [number, number, number], distance: 15.3 };
    const here = obs({ time: { ...obs().time, day: 60, tick: 1417000, timeOfDay: 1000 },
      sky: false, health: 17.7, food: 15, threats: [guard], inventory: { 'minecraft:oak_door': 1, 'minecraft:terracotta': 4 } });
    let doorWatch = watchDoor(null, here, hut);
    const next = (extra: Partial<Observation> = {}) => decide({ obs: { ...here, ...extra }, memory: hut, doorWatch, now: NOW,
      request: null, ownerFresh: false });
    for (let i = 0; i < 12; i++) {
      expect(next().key).toBe('wait_inside');
      here.time.tick += 400;
      here.time.timeOfDay += 400;
      doorWatch = watchDoor(doorWatch, here, hut);
    }
    expect(next().call).toMatchObject({ skill: 'rear_exit', args: { install: true, watchAt: { x: 3, y: 64, z: -15 } } });
    for (const change of [{ targeting: true }, { hidden: false }, { distance: 10 },
      { at: [3, 64, -14] as [number, number, number] }, { at: [0, 64, 15] as [number, number, number] }])
      expect(next({ threats: [{ ...guard, ...change }] }).call.skill).not.toBe('rear_exit');
    expect(next({ time: { ...here.time, raining: true } }).key).toBe('wait_inside');
    expect(next({ health: 11 }).call.skill).not.toBe('rear_exit');
    expect(next({ inventory: { 'minecraft:oak_door': 1 } }).key).toBe('wait_inside');
    expect(next({ threats: [guard, guard] }).key).toBe('wait_inside');
    expect(next({ freeSlots: 1 }).call.skill).not.toBe('rear_exit');
    hut.blocked.farm = { count: 1, until: NOW + 60000 };
    expect(next({ inventory: { ...here.inventory, 'minecraft:bread': 5 } }).call.skill).not.toBe('rear_exit');
    delete hut.blocked.farm;
    hut.farm.tendedDay = 59;
    expect(next().key).toBe('wait_inside');
  });

  it('never reads a long blockade as a clear front door and considers a back exit only after a continuous watch (531757748)', () => {
    const hut = settled();
    hut.home.origin = [0, 63, -2];
    hut.home.door = [0, 64, -2];
    hut.home.facing = 'north';
    hut.home.survey = { site: hut.home.origin, base: [[2, 1, 4, 1, 'oak_planks'], [2, 2, 4, 1, 'oak_planks']], additions: [] };
    const here = obs({ at: [0, 64, 1], sky: false, food: 17, health: 18,
      inventory: { 'minecraft:bread': 5, 'minecraft:oak_door': 2, 'minecraft:cobblestone': 5 },
      threats: [{ type: 'minecraft:pillager', at: hut.home.door, hidden: true, distance: 2.6 }] });
    let doorWatch = watchDoor(null, here, hut);
    const check = (extra: Partial<Observation> = {}) => decide({ obs: { ...here, ...extra }, memory: hut, doorWatch, now: NOW,
      request: null, ownerFresh: false });
    const advance = (ticks: number) => {
      here.time.tick += ticks;
      here.time.timeOfDay += ticks;
      doorWatch = watchDoor(doorWatch, here, hut);
    };
    for (let i = 0; i < 12; i++) {
      expect(check().key).toBe('wait_inside');
      advance(400);
    }
    expect(check().call).toMatchObject({ skill: 'rear_exit', args: { x: 0, y: 64, z: -2, facing: 'north' } });
    expect(check({ inventory: { 'minecraft:bread': 5 } }).key).toBe('wait_inside');
    expect(check({ health: 12 }).call.skill).not.toBe('rear_exit');
    expect(check({ owner: { name: 'friend', mode: 'survival', dimension: 'minecraft:overworld', at: [0, 64, 2] } }).key).toBe('wait_inside');
    expect(check({ plan: wandPlan }).key).toBe('wait_inside');
    expect(check({ threats: [...here.threats!, { type: 'minecraft:creeper', hidden: true, distance: 9 }] }).key).toBe('wait_inside');
    hut.home.survey.base = [[2, 1, 4, 1, 'oak_door'], [2, 2, 4, 1, 'oak_door']];
    expect(check({ inventory: { 'minecraft:bread': 5 } }).call.skill).toBe('rear_exit');
    advance(401);
    expect(check().key).toBe('wait_inside');
  });
}

function settledCover() {
  it('does not leave cover for crops while pillagers still target her through the wall (575133519)', () => {
    const hut = settled();
    hut.home.bed = null;
    hut.farm = { centre: [16, 60, 12], tendedDay: 21, lastHarvest: 20, growing: 6, checkedTick: 490_000 };
    const morning = { time: { ...obs().time, tick: 505_293, timeOfDay: 1293, day: 22 }, health: 1, food: 5 };
    const threats = [9, 10, 14].map(distance => ({ type: 'minecraft:pillager', distance, hidden: true, targeting: true }));
    expect(choose(hut, {}, { ...morning, threats })).toMatchObject({ key: 'wait_inside', call: { skill: 'rest' } });
    expect(choose(hut, { 'minecraft:bread': 1 }, { ...morning, threats }).call.skill).toBe('eat');
    expect(choose(hut, {}, { ...morning, threats: [] }).call.skill).toBe('farm');
  });

  it('does not pursue a husk through the door after being hurt at night (1904769886)', () => {
    const hut = settled();
    hut.home.bed = null;
    hut.home.door = [0, 64, 2];
    const night: Partial<Observation> = { sky: false, health: 17, food: 15,
      time: { ...obs().time, tick: 785_327, day: 33, timeOfDay: 17327 },
      threats: [{ type: 'minecraft:husk', at: [0, 64, 2], distance: 1.7, targeting: true },
        { type: 'minecraft:zombie', at: [0, 64, 3], distance: 2.4 }] };
    expect(choose(hut, kit, night).call).toMatchObject({ skill: 'fight', args: { holdInside: true, x: 0, y: 64, z: 2 } });
    expect(choose(hut, kit, { ...night, at: [0, 64, 4] }).call.args?.holdInside).toBeUndefined();
  });

  it('works on the bed without leaving the table while the entrance is guarded', () => {
    const hut = settled();
    hut.home.door = [2, 64, 0];
    hut.home.bed = null;
    const danger = { threats: [{ type: 'minecraft:skeleton', distance: 8.6, hidden: true, at: [1, 63, 9] as [number, number, number] }] };
    const mixed = { 'minecraft:black_wool': 1, 'minecraft:white_wool': 2, 'minecraft:cocoa_beans': 3 };
    expect(choose(hut, mixed, danger).call)
      .toEqual({ skill: 'craft', args: { item: 'minecraft:brown_dye', count: 3, stationary: true } });
    expect(choose(hut, { ...mixed, 'minecraft:wheat': 3 }, danger).call.args)
      .toMatchObject({ item: 'minecraft:bread', stationary: true });
    expect(choose(hut, { 'minecraft:string': 4 }, danger).call.args)
      .toMatchObject({ item: 'minecraft:white_wool', stationary: true });
    expect(choose(hut, { ...mixed, 'minecraft:cocoa_beans': 2 }, danger).key).toBe('wait_inside');
    hut.home.craftingTable = [8, 64, -1];
    expect(choose(hut, mixed, danger).key).toBe('wait_inside');
  });

  it('keeps the door shut even between attacks, can eat her reserve and resumes the field after the danger clears', () => {
    const hut = settled();
    hut.home.door = [2, 64, 0];
    hut.home.bed = null;
    hut.farm = { centre: [15, 59, 10], tendedDay: 19, lastHarvest: 17, growing: 5, checkedTick: 450_000 };
    const morning = { time: { ...obs().time, tick: 456_731, timeOfDay: 731, day: 20 }, health: 1, food: 0 };
    const near = { type: 'minecraft:pillager', distance: 5.9, hidden: true, at: [5, 61, 1] as [number, number, number] };
    const danger = { ...morning, threats: [near] };
    expect(choose(hut, {}, danger)).toMatchObject({ key: 'wait_inside', call: { skill: 'rest', args: { x: 2 } } });
    expect(choose(hut, { 'minecraft:wheat': 3 }, danger).call.args?.stationary).toBe(true);
    expect(choose(hut, {}, { ...danger, task: { skill: 'farm', taskId: 'leaving' } }).priority).toBeGreaterThanOrEqual(80);
    hut.blocked.trapped = { until: NOW + 1000, count: 1 };
    expect(choose(hut, {}, danger).key).toBe('wait_inside');
    delete hut.blocked.trapped;
    hut.pantry = { at: [1, 64, 0], bread: 2 };
    expect(choose(hut, {}, danger)).toMatchObject({ key: 'pantry:take', call: { args: { stationary: true, count: 2 } } });
    hut.pantry.at = [12, 64, 0];
    expect(choose(hut, {}, danger).key).toBe('wait_inside');
    expect(choose(hut, {}, { ...morning, threats: [] }).key).toBe('farm');
  });
}

function settledDaylight() {
  it('waits for daylight before leaving a bedless hut for the field on one health (575133519)', () => {
    const hut = settled();
    hut.home.bed = null;
    hut.farm = { centre: [16, 60, 12], tendedDay: 2, lastHarvest: 0, growing: 6, checkedTick: 500_000 };
    const check = (timeOfDay: number, food = 5) => choose(hut, { 'minecraft:wooden_hoe': 1 }, {
      time: { ...obs().time, day: 21, tick: 504_000 + timeOfDay, timeOfDay }, health: 1, food,
    });
    expect(check(23652).key).toBe('wait_dawn');
    expect(check(120, 0).key).toBe('wait_dawn');
    expect(check(500).call.skill).toBe('farm');
  });

  it('waits out early daylight on one heart before a long food trip and uses the workbench inside (346148959)', () => {
    const hut = settled();
    hut.home.bed = null;
    hut.farm = null;
    hut.sightings = [{ type: 'minecraft:cow', at: [61, 68, 89], count: 1, tick: 1_536_256 }];
    hut.blocked['hunt:food'] = { count: 2, until: NOW + 60_000 };
    const check = (timeOfDay: number, health = 1, inventory = {}) => choose(hut, inventory, {
      health, food: 0, threats: [], time: { ...obs().time, day: 65, tick: 1_536_000 + timeOfDay, timeOfDay },
    });
    expect(check(597).key).toBe('wait_dawn');
    expect(check(597, 1, { 'minecraft:wheat': 3 }).call.args).toMatchObject({ item: 'minecraft:bread', stationary: true });
    expect(check(597, 20).key).toBe('goto:sighting:minecraft:cow');
    expect(check(1800).key).toBe('goto:sighting:minecraft:cow');
    const injury = { health: 1, food: 0, at: [7, 64, 0] as [number, number, number] };
    expect(choose(hut, {}, { ...injury, threats: [{ type: 'minecraft:skeleton', distance: 14 }] }).key).toBe('flee');
    expect(choose(hut, {}, { ...injury, threats: [{ type: 'minecraft:skeleton', distance: 14, hidden: true }] }).key).not.toBe('flee');
  });

  it('lets her look beyond empty spawn but keeps construction sites close, and eats rabbit before searching again', () => {
    const value = memory(m => {
      m.blocked.chop_tree = { count: 1, until: NOW + 10_000 };
      m.explore = { yaw: 0, base: [0, 64, 0], trips: 5 };
    });
    expect(choose(value, {}, { at: [0, 64, 350] }).call).toMatchObject({ skill: 'explore', args: { yaw: 0, distance: 96, seekTrees: true } });
    value.home.origin = [0, 64, 0];
    expect(choose(value, {}, { at: [0, 64, 350] }).call.args?.seekTrees).toBeUndefined();
    expect(choose(value, { 'minecraft:rabbit': 2 }, { food: 14 }).call.skill).toBe('eat');
  });

  it('bakes wheat while other food remains, keeps three and only retrieves her own recorded reserve', () => {
    const value = settled();
    expect(choose(value, { ...kit, 'minecraft:wheat': 7 }).call)
      .toMatchObject({ skill: 'craft', args: { item: 'minecraft:bread', count: 2 } });
    expect(choose(value, { ...kit, 'minecraft:bread': 5 }).call)
      .toMatchObject({ skill: 'chest_store', args: { items: ['minecraft:bread'], count: 2 } });
    value.pantry = { at: [1, 64, 0], bread: 11 };
    expect(choose(value, { ...kit, 'minecraft:bread': 5 }).call.args?.count).toBe(1);
    expect(choose(value, {}, { food: 8 }).call).toMatchObject({ skill: 'chest_take', args: { count: 3 } });
    value.home.chest = [2, 64, 0];
    expect(choose(value, {}, { food: 8 }).call.skill).not.toBe('chest_take');
  });

  it('replaces lost farming equipment when the last field check found a bare plot', () => {
    const value = settled();
    value.farm = { centre: [5, 63, 3], tendedDay: 2, lastHarvest: 0, growing: 0 };
    expect(choose(value, { ...kit, 'minecraft:oak_planks': 5, 'minecraft:stick': 3, 'minecraft:wooden_hoe': 0 }).call)
      .toMatchObject({ skill: 'craft', args: { item: 'minecraft:wooden_hoe' } });
    expect(choose(value, kit)).toMatchObject({ key: 'mine:grass' });
    expect(choose(value, { ...kit, 'minecraft:wheat_seeds': 6 }).call.skill).toBe('farm');
  });
}

function settledMining() {
  it('prepares a working pick and lights before a single daylight descent, and eats across the threshold', () => {
    const value = settled();
    value.ironSearchDay = 3;
    const packed = { ...kit, 'minecraft:torch': 8, 'minecraft:stick': 2, 'minecraft:cobblestone': 8 };
    expect(choose(value, packed, { pickUses: 120 })).toMatchObject({
      key: 'iron:shift', call: { skill: 'prospect_iron', args: { x: 1, y: 64, z: 1, trail: [] } },
    });
    expect(choose(value, packed, { pickUses: 1 }).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:stone_pickaxe' } });
    expect(choose(value, { ...packed, 'minecraft:torch': 2, 'minecraft:coal': 1 }, { pickUses: 120 }).call)
      .toMatchObject({ skill: 'craft', args: { item: 'minecraft:torch' } });
    expect(choose(value, packed, { pickUses: 120, food: 15 }).call.skill).toBe('eat');
    expect(choose(value, packed, { pickUses: 120, food: 17, health: 17.3 }).call.skill).toBe('eat');
    for (const extra of [{ health: 15 }, { time: { ...obs().time, timeOfDay: 8100 } }, { freeSlots: 3 }])
      expect(choose(value, packed, { pickUses: 120, ...extra }).key).not.toBe('iron:shift');
    expect(choose(value, { ...packed, 'minecraft:iron_ingot': 15 }, { pickUses: 120 }).key).not.toBe('iron:shift');
  });

  it('starts an afternoon shift near home but not down a long gallery', () => {
    const value = settled();
    value.ironSearchDay = 3;
    const packed = { ...kit, 'minecraft:torch': 10 };
    const afternoon = (timeOfDay: number) => ({ pickUses: 120, time: { ...obs().time, timeOfDay } });
    expect(choose(value, packed, afternoon(7200)).key).toBe('iron:shift');
    // Down to the iron level and a long gallery back across, inside the walking range.
    const path = [[13, 64, 1]];
    const walk = (dx: number, dy: number, dz: number, k: number) => {
      for (let i = 0; i < k; i++) { const [x, y, z] = path.at(-1)!; path.push([x! + dx, y! + dy, z! + dz]); }
    };
    walk(1, -1, 0, 27); walk(0, -1, 1, 21); walk(-1, 0, 0, 80);
    recordMine(value, { home: value.home.bed, trail: path, steps: 9, raw: 2, lamps: 1, dug: 9, returned: true, why: 'shift' }, 2, true, false);
    expect(value.mine?.last.trail).toHaveLength(129);
    expect(choose(value, packed, afternoon(3000)).key).toBe('iron:shift');
    expect(choose(value, packed, afternoon(7200)).key).not.toBe('iron:shift');
  });

  it('reuses only walked low steps, and stops branching when the bounded search runs out', () => {
    const value = settled();
    const path = Array.from({ length: 49 }, (_, n) => [13 + Math.min(34, n), 64 - n, 1 + Math.max(0, n - 34)]);
    const sample = { home: value.home.bed, trail: path, steps: 9, raw: 0, lamps: 1, dug: 9, returned: true, why: 'unsafe' };
    recordMine(value, sample, 2, true, false);
    value.mine!.rotation = 4;
    const supplies = { ...kit, 'minecraft:torch': 10 };
    const plan = () => choose(value, supplies, { pickUses: 87 });
    expect(plan()).toMatchObject({ key: 'iron:shift', call: { args: { fork: 36, trail: path } } });
    value.mine!.branches = 6;
    expect(plan()).toMatchObject({ key: 'iron:shift', call: { args: { trail: [], avoid: [path[0]] } } });
    expect(nextPassage(value.mine!, false)).toBeNull();
    value.mine!.branches = 0;
    value.mine!.last.why = 'blocked';
    expect(plan()).toMatchObject({ key: 'iron:shift', call: { args: { trail: [], avoid: [path[0]] } } });
    expect(nextPassage(value.mine!, false)).toBeNull();
    expect(choose(value, supplies, { wornPicks: 2, freeSlots: 3 }).call.skill).toBe('repair_picks');
  });

  it('chooses an unused side of an iron-producing passage and remembers the junction across restart', () => {
    const value = settled();
    const path = Array.from({ length: 62 }, (_, i) => [14 + Math.min(30, i), Math.max(16, 64 - i), 1 + Math.max(0, i - 30)]);
    const sample = { home: value.home.bed, trail: path, steps: 10, raw: 4, lamps: 2, dug: 30, returned: true, why: 'unsafe' };
    recordMine(value, sample, 1, true, false);
    const mine = value.mine!;
    mine.branches = 6;
    mine.rotation = 4;
    const passage = nextPassage(mine)!;
    expect(passage).toMatchObject({ fork: 48, side: 1 });
    recordMine(value, { ...sample, branch: true, junction: path[48], raw: 0 }, 2, true, false);
    const reopened = lifeMemorySchema.parse(JSON.parse(JSON.stringify(value))).mine!;
    expect(reopened.junctions).toEqual([path[48]]);
    expect(reopened.branches).toBe(7);
    expect(nextPassage(reopened)?.fork).not.toBe(48);
    reopened.branches = 12;
    expect(nextPassage(reopened)).toMatchObject({ trail: [], avoid: [path[0]] });
    expect(nextPassage(reopened, false)).toBeNull();
  });

  it('takes small piles of rubble and copper home when they leave too few slots for the next shift', () => {
    const value = settled();
    value.ironSearchDay = 3;
    const path = Array.from({ length: 30 }, (_, n) => [13 + n, 64 - n, 1]);
    recordMine(value, { home: value.home.bed, trail: path, steps: 9, raw: 2, lamps: 1, dug: 9, returned: true, why: 'shift' }, 2, true, false);
    const packed = { ...kit, 'minecraft:torch': 10, 'minecraft:raw_copper': 40, 'minecraft:granite': 5, 'minecraft:redstone': 9 };
    expect(choose(value, packed, { pickUses: 120, freeSlots: 3 })).toMatchObject({ key: 'store', call: { skill: 'chest_store',
      args: { items: ['minecraft:granite', 'minecraft:raw_copper', 'minecraft:redstone'] } } });
    expect(choose(value, packed, { pickUses: 120, freeSlots: 8 }).key).toBe('iron:shift');
  });
}

function settledReturn() {
  it('takes the surveyed stairs over chasing an unseen mob after a mine interruption', () => {
    const value = settled();
    const path = Array.from({ length: 21 }, (_, n) => [13 + n, 64 - n, 1]);
    recordMine(value, { home: value.home.bed, trail: path, steps: 20, raw: 0, lamps: 2, dug: 40,
      returned: false, why: 'working' }, 3, false, false);
    const threats = [{ type: 'minecraft:zombie', distance: 6.9, hidden: true }];
    const plan = (extra: Partial<Observation>) => choose(value, kit, { threats, sky: false, at: [33, 44, 1], ...extra });
    expect(plan({})).toMatchObject({ key: 'iron:return', call: { args: { trail: path, returning: true } } });
    expect(plan({ at: [12, 44, 17] }).key).not.toBe('iron:return');
    expect(plan({ threats: [{ type: 'minecraft:creeper', distance: 2, targeting: true }] }).key).not.toBe('iron:return');
    value.blocked['iron:return'] = { count: 1, until: NOW + 5000 };
    expect(plan({}).key).not.toBe('iron:return');
  });

  it('keeps only a continuous walked trail for this home and never counts mid-trip samples twice', () => {
    const value = settled();
    const trail = [[15, 64, 0], [16, 63, 0], [17, 62, 0]];
    const sample = { home: value.home.bed, trail, steps: 2, raw: 2, lamps: 1, dug: 4, returned: false, why: 'working' };
    recordMine(value, { ...sample, trail: [trail[0], trail[2], trail[1]] }, 3, false, false);
    recordMine(value, { ...sample, home: [2, 64, 2] }, 3, false, false);
    expect(value.mine).toBeUndefined();
    for (let i = 0; i < 3; i++) recordMine(value, sample, 3, false, false);
    expect(value.mine).toMatchObject({ trips: 0, found: 0 });
    expect(choose(value, kit, { at: [17, 62, 0] })).toMatchObject({ key: 'iron:return', call: { args: { trail, returning: true } } });
    recordMine(value, { ...sample, returned: true, why: 'shift' }, 3, true, false);
    const reopened = lifeMemorySchema.parse(JSON.parse(JSON.stringify(value)));
    expect(mineSummary(reopened, obs())).toMatchObject({ trips: 1, found: 2, elevations: [64, 63, 62], step: null });
    const packed = { ...kit, 'minecraft:torch': 8 };
    expect(reopened.mine?.today).toBe(1);
    // A second shift may follow the same day; after that the day is done.
    reopened.mine!.today = SHIFTS;
    expect(choose(reopened, packed, { pickUses: 90 }).key).not.toBe('iron:shift');
    // Two early turn-backs with nothing found make one shift between them.
    reopened.mine!.barren = SHIFTS;
    expect(choose(reopened, packed, { pickUses: 90 }).key).toBe('iron:shift');
    reopened.mine!.today = SHIFTS + 1;
    expect(choose(reopened, packed, { pickUses: 90 }).key).not.toBe('iron:shift');
    delete reopened.mine!.barren;
    reopened.farm!.tendedDay = 4;
    expect(choose(reopened, packed, { pickUses: 90, time: { ...obs().time, day: 4 } }).call.args?.trail).toEqual(trail);
    reopened.home.bed = [5, 64, 1];
    expect(mineSummary(reopened, obs())).toBeUndefined();
    expect(lifeMemorySchema.parse({ ...value, mine: { ...value.mine, last: { ...sample, trail: Array(161).fill(trail[0]) } } }))
      .toMatchObject({ home: value.home, mine: undefined });
  });

  it('collects only a receipted furnace batch and lets the original smelt and emergencies finish', () => {
    const chooseStep = (over: Partial<Observation>) => decide({ obs: obs({ furnaceWork: [4, 64, 2], ...over }), memory: memory(),
      now: NOW, request: { kind: 'logs', count: 5 }, ownerFresh: false });
    expect(chooseStep({})).toMatchObject({ key: 'furnace:collect', call: { skill: 'smelt_collect', args: { x: 4, y: 64, z: 2 } } });
    expect(chooseStep({ task: { taskId: 'cook', skill: 'smelt' } }).key).not.toBe('furnace:collect');
    expect(chooseStep({ furnaceWork: [104, 64, 2] }).key).not.toBe('furnace:collect');
    expect(chooseStep({ threats: [{ type: 'minecraft:creeper', distance: 4 }] }).activity).toBe('flee');
  });

  it('keeps the pinned workshop while working her farm after a failed walk', () => {
    const hut = memory(value => {
      value.home = { ...value.home, bed: [3, 64, 3], craftingTable: [3, 64, 4], furnace: [3, 64, 5], builtAt: 'today' };
      value.blocked['station:home'] = { count: 1, until: NOW + 30_000 };
    });
    const job = { kind: 'station' as const, chest: [12, 64, 2] as [number, number, number], automatic: true, smelter: true };
    const farm = obs({ at: [-15, 62, -11], pickUses: 60, inventory: { 'minecraft:iron_ingot': 14 } });
    expect(requestStep(job, farm, hut, NOW)).toEqual({ blocked: 'retry_later' });
    expect(requestStep(job, farm, hut, NOW + 32_000)).toEqual({ blocked: 'retry_later' });
    farm.inventory!['minecraft:iron_ingot'] = 15;
    expect(requestStep(job, farm, hut, NOW)).toEqual({ blocked: 'retry_later' });
    expect(requestStep(job, farm, hut, NOW + 32_000)).toMatchObject({ key: 'station:home' });
  });
}

function settledWorkshop() {
  it('rejects a spent pick on the first survey and climbs out after a long failed trip home', () => {
    const value = settled();
    const inv = { ...kit, 'minecraft:stick': 3, 'minecraft:cobblestone': 6 };
    expect(choose(value, inv, { pickUses: 0 }).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:stone_pickaxe' } });
    value.blocked.go_home = { count: 1, until: NOW + 30000 };
    expect(choose(value, inv, { at: [41, 15, 71], sky: false }).call).toMatchObject({ skill: 'dig_out' });
    expect(choose(value, inv, { at: [41, 15, 71], sky: true }).call.skill).not.toBe('dig_out');
    value.blocked['home:no_path'] = { count: 1, until: NOW + 30_000 };
    expect(choose(value, inv, { at: [204, 32, 85], sky: false }).call)
      .toMatchObject({ skill: 'dig_out', args: { pathFailed: true } });
    expect(choose(value, inv, { at: [204, 32, 85], sky: false, surface: true }).call.skill).not.toBe('dig_out');
    expect(choose(value, inv, { at: [204, 32, 85], sky: true }).call.skill).not.toBe('dig_out');
  });

  it('sets material limits and avoids rechecking the same hillside every tick', () => {
    const value = settled();
    // Her own iron gear is made; what is left is the hopper line.
    const own = { ...kit, 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1, 'minecraft:iron_chestplate': 1, 'minecraft:iron_helmet': 1, 'minecraft:iron_leggings': 1, 'minecraft:iron_boots': 1, 'minecraft:water_bucket': 1 };
    expect(choose(value, own)).toMatchObject({ key: 'iron:mine', call: { args: { count: 5 } } });
    value.ironSearchDay = 3;
    expect(choose(value, own).key).not.toBe('iron:mine');
    expect(choose(value, { ...own, 'minecraft:raw_iron': 5, 'minecraft:iron_ingot': 3 }).call)
      .toMatchObject({ skill: 'smelt', args: { count: 2, items: ['minecraft:raw_iron'] } });
    expect(choose(value, { ...own, 'minecraft:cobblestone': 38 }).call)
      .toMatchObject({ skill: 'chest_store', args: { count: 14, items: ['minecraft:cobblestone'] } });
    expect(choose(value, own, { health: 12 }).key).not.toBe('iron:mine');
    expect(choose(value, own, { at: [9, 64, 2], threats: [{ type: 'minecraft:skeleton', distance: 6, targeting: true }] }).call)
      .toMatchObject({ skill: 'flee', args: { inside: true } });
    expect(decide({ obs: obs({ at: [9, 64, 2], health: 15, inventory: own }), memory: value, now: NOW,
      recentHurt: { at: NOW - 80, cause: 'arrow' }, request: null, ownerFresh: false })).toMatchObject({ key: 'recover:home' });
  });

  it('accounts for all three hoppers and both inlet paths, reusing parts in the bag', () => {
    const value = settled();
    const step = (inventory: Record<string, number>) =>
      requestStep({ kind: 'station', smelter: true, chest: [8, 64, 0] }, obs({ inventory }), value, NOW);
    expect(step({})).toEqual({ blocked: 'smelter_iron' });
    const stock = { 'minecraft:iron_ingot': 15, 'minecraft:oak_planks': 32, 'minecraft:cobblestone': 11 };
    expect(step(stock)).toMatchObject({ call: { args: { item: 'minecraft:chest', count: 4 } } });
    expect(step({ ...stock, 'minecraft:chest': 4 })).toMatchObject({ call: { args: { item: 'minecraft:hopper', count: 3 } } });
    expect(step({ 'minecraft:hopper': 3, 'minecraft:chest': 1, 'minecraft:furnace': 1, 'minecraft:cobblestone': 3 }))
      .toMatchObject({ finishesRequest: true, call: { skill: 'auto_smelter' } });
  });
}

describe('bringing supplies home from unfamiliar terrain', () => {
  const settled = () => memory(v => {
    v.home = { ...v.home, builtAt: 'today', inside: [0, 64, 0], origin: [0, 63, 2], facing: 'south',
      craftingTable: [1, 64, 1], door: [0, 64, 2] };
  });
  const ready = { 'minecraft:oak_planks': 3, 'minecraft:white_wool': 3 };
  const act = (m: LifeMemory, over: Partial<Observation>) => decide({ obs: obs(over), memory: m, now: NOW, request: null, ownerFresh: false });

  it('reserves the last three planks for the bed, including above a buried workbench', () => {
    const hut = settled();
    const inventory = { ...ready, 'minecraft:crafting_table': 1 };
    expect(act(hut, { inventory, at: [90, 64, 2] })).toMatchObject({ key: 'go_home', call: { args: { x: 0, z: 0 } } });
    expect(act(hut, { inventory, at: [1, 75, 1] }).key).toBe('go_home');
    expect(act(hut, { inventory })).toMatchObject({ call: { skill: 'craft', args: { item: 'minecraft:white_bed' } } });
    hut.home.fieldTable = [91, 64, 2];
    expect(act(hut, { inventory, at: [90, 64, 2] }).call.args?.item).toBe('minecraft:white_bed');
    hut.blocked.go_home = { count: 1, until: NOW + 5000 };
    expect(act(hut, { inventory, at: [50, 64, 2] }).key).not.toBe('go_home');
  });

  it('brings wheat home to bake before looking for animals when hungry', () => {
    const hut = settled();
    const meal = { food: 11, inventory: { 'minecraft:wheat': 3 } };
    expect(act(hut, { ...meal, at: [72, 67, 1] }).key).toBe('go_home');
    expect(act(hut, meal).call.args?.item).toBe('minecraft:bread');
    hut.home.craftingTable = null;
    expect(act(hut, { ...meal, at: [72, 67, 1] }).key).not.toBe('go_home');
  });

  it('uses only in-place recipes while the door is unsafe', () => {
    const hut = settled();
    expect(act(hut, { threats: [{ type: 'minecraft:zombie', distance: 5 }], inventory: ready }).call.skill).toBe('flee');
    const guarded = { threats: [{ type: 'minecraft:zombie', distance: 5, hidden: true }], sky: false };
    expect(act(hut, { ...guarded, inventory: ready }).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:white_bed', stationary: true } });
    expect(act(hut, { ...guarded, inventory: { 'minecraft:wheat': 3 } }).call.args).toMatchObject({ item: 'minecraft:bread', stationary: true });
    expect(act(hut, { ...guarded, inventory: { 'minecraft:white_wool': 3 } }).key).toBe('wait_inside');
    hut.home.craftingTable = [10, 64, 1];
    expect(act(hut, { ...guarded, inventory: ready }).key).toBe('wait_inside');
  });

  it('tries a different heading after returning from an empty valley, while keeping actual sightings first', () => {
    const hut = settled();
    hut.explore = { yaw: 0, at: [0, 64, 112], trips: 1 };
    hut.blocked['hunt:food'] = { until: NOW + 5000, count: 1 };
    const meal = { food: 11, inventory: {} };
    expect(act(hut, meal)).toMatchObject({ key: 'explore', call: { args: { yaw: 137 } } });
    expect(act(hut, { ...meal, at: [0, 64, 60] }).call.args?.yaw).toBe(0);
    hut.sightings = [{ type: 'minecraft:sheep', at: [0, 64, 85], count: 1, tick: 996 }];
    expect(act(hut, meal).key).toBe('goto:sighting:minecraft:sheep');
  });
});

describe('wool for a bed', () => {
  it('counts three of one colour (or dyeable), not three of any', async () => {
    const { woolShort } = await import('./items');
    const plain = { tableNearby: false, canPlaceTable: true, blocked: () => false };
    expect(woolShort({ 'minecraft:white_wool': 2, 'minecraft:black_wool': 1 }, plain)).toBe(1);
    expect(woolShort({ 'minecraft:white_wool': 3 }, plain)).toBe(0);
    expect(woolShort({}, plain)).toBe(3);
    expect(woolShort({ 'minecraft:white_wool': 2, 'minecraft:black_wool': 1, 'minecraft:white_dye': 1 }, plain)).toBe(0);
  });
});
