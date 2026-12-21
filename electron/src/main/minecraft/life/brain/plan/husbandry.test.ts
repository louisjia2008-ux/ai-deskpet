// @vitest-environment node
import { expect, test } from 'vitest';
import { freshMemory } from '../../memory';
import { notePatrol } from '../../pastures';
import { type Livestock, type Observation, observationSchema } from '../../protocol';
import type { BrainInput } from '../common';
import { context } from '../context';
import { decide, withSearch } from '../search';
import { estimate } from './estimate';
import { ledger, type Need } from './ledger';
import { methods } from './methods';
import { plan } from './planner';
import { veto } from './shield';

function farmstead(): BrainInput {
  const memory = freshMemory('world');
  memory.home = { ...memory.home, builtAt: 'today', inside: [0, 64, 0], origin: [0, 63, 0], facing: 'north',
    chest: [1, 64, 2], craftingTable: [1, 64, 1], furnace: [1, 64, 0], bed: [-1, 64, 0] };
  memory.farm = { centre: [6, 63, 4], growing: 12, tendedDay: 2, lastHarvest: 1 };
  return { memory, now: 500, request: null, ownerFresh: false, obs: {
    present: true, health: 20, food: 20, at: [0, 64, 0], bed: [-1, 64, 0], penCapacity: 10,
    inventory: { 'minecraft:bread': 9, 'minecraft:stone_sword': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:oak_log': 24 },
    time: { tick: 1200, day: 2, timeOfDay: 1200, raining: false, thundering: false },
  } };
}

type Pen = NonNullable<Observation['pen']>;
function enclosed(adults = 0, ready = adults): Pen {
  return { gate: [10, 64, 0], inward: 'east', closed: true, gateMissing: false, missing: 0,
    herds: adults ? [{ type: 'minecraft:sheep', adults, ready, young: 0, wool: true }] : [] };
}
function offers(input: BrainInput, id: Need['id'], type?: Livestock) {
  const c = context(input);
  return ledger(c).filter(n => n.id === id && (!type || n.animal === type)).flatMap(n => methods(c, n));
}

test('provides a real sequence of steps for a complete kit, including mixed wood and a partially paid site', () => {
  const i = farmstead();
  const first = () => offers(i, 'pen')[0]?.action.call;
  expect(first()).toMatchObject({ skill: 'craft', args: { item: 'minecraft:oak_planks' } });
  i.obs.inventory = {};
  expect(first()?.skill).toBe('chop_tree');
  const pack = { 'minecraft:birch_planks': 27, 'minecraft:oak_planks': 7 };
  i.obs.inventory = pack;
  expect(first()?.args).toMatchObject({ item: 'minecraft:stick', count: 16 });
  i.obs.inventory = { 'minecraft:oak_planks': 2, 'minecraft:birch_planks': 24, 'minecraft:stick': 16 };
  expect(first()?.args).toMatchObject({ item: 'minecraft:birch_fence', count: 17 });
  i.obs.inventory = { 'minecraft:oak_planks': 2, 'minecraft:birch_fence': 18, 'minecraft:stick': 4 };
  expect(first()?.args).toMatchObject({ item: 'minecraft:oak_fence_gate', count: 1 });
  i.obs.inventory = { 'minecraft:oak_fence': 5, 'minecraft:spruce_fence': 12, 'minecraft:birch_fence_gate': 1 };
  // The bed goes along: a new pen keeps out of the ground where a penned monster would stop her sleeping.
  expect(first()).toEqual({ skill: 'build_pen', args: { x: 0, y: 64, z: 0, bed: [-1, 64, 0] } });
  i.obs.pen = { ...enclosed(), closed: false, missing: 2 };
  i.obs.inventory = { 'minecraft:birch_fence': 2 };
  expect(first()?.skill).toBe('build_pen');
  i.obs.pen = { gate: [10, 64, 0], inward: 'east' };
  expect(ledger(context(i)).some(n => ['pen', 'lure', 'breed'].includes(n.id))).toBe(false);
  delete i.obs.pen;
  delete i.obs.penCapacity;
  expect(first()).toBeUndefined();
});

test('a local wood miss leads to a single directed morning trip, never a blind walk in rain or on cooldown', () => {
  const i = farmstead();
  delete i.obs.inventory!['minecraft:oak_log'];
  i.obs.freeSlots = 4;
  i.obs.threats = [];
  i.memory.blocked.chop_tree = { until: i.now + 800, count: 1 };
  const timber = () => withSearch(i, () => offers(i, 'pen')[0]?.action);
  expect(timber()).toMatchObject({ key: 'explore', call: { skill: 'explore', args: { seekTrees: true } } });
  i.memory.home.timberDay = i.obs.time.day;
  expect(timber()).toBeUndefined();
  delete i.memory.home.timberDay;
  i.obs.time.raining = true;
  expect(timber()).toBeUndefined();
  i.obs.time.raining = false;
  i.memory.blocked.explore = { until: i.now + 800, count: 1 };
  expect(timber()).toBeUndefined();
  delete i.memory.blocked.explore;
  i.obs.time.timeOfDay = 7200;
  expect(timber()).toBeUndefined();
});

test('uses the outward journey to gather timber at the surveyed stand before walking home', () => {
  const i = farmstead();
  delete i.obs.inventory!['minecraft:oak_log'];
  i.obs.at = [76, 65, 0];
  i.obs.threats = [];
  i.obs.freeSlots = 4;
  i.memory.blocked['stock:wood'] = { until: i.now + 800, count: 2 };
  i.memory.explore = { yaw: 270, trips: 1, at: i.obs.at };
  expect(offers(i, 'pen')).toEqual([]);
  i.memory.home.timberDay = i.obs.time.day;
  expect(decide(i).call.skill).toBe('chop_tree');
  i.obs.inventory!['minecraft:oak_log'] = 5;
  expect(offers(i, 'pen')).toEqual([]);
  delete i.obs.inventory!['minecraft:oak_log'];
  i.obs.threats = [{ type: 'minecraft:creeper', distance: 6 }];
  expect(offers(i, 'pen')).toEqual([]);
  i.obs.threats = [];
  i.obs.at = [56, 65, 0];
  expect(offers(i, 'pen')).toEqual([]);
});

test('observes the current fence and adult deficits, prioritising sheep then cows without counting young', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  const order = () => ledger(context(i)).filter(n => n.id === 'lure').sort((a, b) => b.urgency - a.urgency);
  expect(order().map(n => n.animal)).toEqual(['minecraft:sheep', 'minecraft:cow', 'minecraft:pig', 'minecraft:chicken']);
  const urgency = order()[0]!.urgency;
  i.obs.pen = enclosed(1);
  i.obs.pen.herds![0]!.young = 1;
  expect(observationSchema.parse(i.obs).pen).toEqual(i.obs.pen);
  expect(order().find(n => n.animal === 'minecraft:sheep')).toMatchObject({ missing: 1, urgency: urgency / 2 });
  expect(offers(i, 'breed')).toEqual([]);
  i.obs.pen = enclosed(2, 1);
  expect(order().map(n => n.animal)).not.toContain('minecraft:sheep');
  expect(offers(i, 'breed')).toEqual([]);
  i.obs.pen = enclosed(2);
  i.obs.inventory!['minecraft:wheat'] = 1;
  expect(offers(i, 'breed')).toEqual([]);
  i.obs.inventory!['minecraft:wheat'] = 2;
  expect(offers(i, 'breed')[0]?.action.call).toMatchObject({ skill: 'breed', args: { animal: 'minecraft:sheep' } });
  i.obs.pen.herds![0]!.young = 8;
  expect(offers(i, 'breed')).toEqual([]);
});

test('leaves room for the other breeding pairs when one species arrives first', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  const group = { type: 'minecraft:chicken' as const, adults: 2, ready: 2, wool: false, young: 1 };
  i.obs.pen.herds!.push(group);
  i.obs.inventory!['minecraft:wheat_seeds'] = 12;
  i.obs.inventory!['minecraft:wheat'] = 2;
  i.obs.sightings = [{ type: 'minecraft:cow', at: [10, 64, 9], count: 2 }];
  expect(offers(i, 'breed')).toHaveLength(1);
  group.young++;
  expect(offers(i, 'breed')).toHaveLength(0);
  expect(offers(i, 'lure', 'minecraft:cow')[0]?.action.call.skill).toBe('lure');
  group.adults++;
  group.young--;
  i.obs.freeSlots = 4;
  expect(offers(i, 'meat')).toHaveLength(1);
  group.adults--;
  expect(offers(i, 'breed')).toHaveLength(1);
});

test('counts the walk to the animal, back to the gate, then home and honours hazards at the gate', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  i.obs.sightings = [{ type: 'minecraft:sheep', at: [40, 64, 0], count: 2 }];
  expect(offers(i, 'lure')).toHaveLength(0);
  i.obs.inventory!['minecraft:wheat'] = 1;
  const m = offers(i, 'lure', 'minecraft:sheep')[0]!;
  expect(m.action.call).toMatchObject({ skill: 'lure', args: { animal: 'minecraft:sheep', x: 40 } });
  expect(m.trip).toMatchObject({ outward: 70, back: 10, trail: [[10, 64, 0]] });
  expect(estimate(context(i), m).utility).toBeGreaterThan(0);
  expect(veto(context(i), m.action)).toBeNull();
  i.obs.at = [52, 64, 0];
  i.obs.sightings[0]!.at = [97, 64, 0];
  expect(offers(i, 'lure', 'minecraft:sheep')[0]?.trip.outward).toBe(132);
  i.obs.at = [0, 64, 0];
  i.memory.patrolGuard = [{ at: i.obs.pen.gate, tick: i.obs.time.tick }];
  expect(veto(context(i), m.action)).toBeTruthy();
  i.ownerFresh = true;
  expect(offers(i, 'lure')).toEqual([]);
});

test('makes local fleece and surplus meat available, leaving unmated adults untouched', () => {
  const i = farmstead();
  i.obs.inventory!['minecraft:bread'] = 3;
  i.obs.inventory!['minecraft:shears'] = 1;
  i.obs.pen = enclosed(2);
  expect(offers(i, 'food').some(m => m.action.key === 'pen:meat')).toBe(false);
  expect(offers(i, 'bedding')[0]?.action.key).toBe('pen:shear');
  i.obs.inventory!['minecraft:white_wool'] = 3;
  expect(offers(i, 'bedding')[0]?.action.call.args?.item).toBe('minecraft:oak_planks');
  i.obs.inventory!['minecraft:oak_planks'] = 3;
  expect(offers(i, 'bedding')[0]?.action.call.args?.item).toBe('minecraft:white_bed');
  i.obs.inventory!['minecraft:white_bed'] = 1;
  expect(offers(i, 'bedding')).toHaveLength(0);
  i.obs.pen = enclosed(3);
  expect(offers(i, 'food')[0]?.action.call).toMatchObject({ skill: 'hunt', args: { herd: true, count: 1 } });
  i.memory.home.bed = null;
  delete i.obs.bed;
  delete i.obs.inventory!['minecraft:white_wool'];
  delete i.obs.inventory!['minecraft:white_bed'];
  expect(offers(i, 'bed')[0]?.action.key).toBe('pen:shear');
  i.obs.pen.closed = false;
  expect(offers(i, 'bed').some(m => m.action.key === 'pen:shear')).toBe(false);
});

test('only counts fleece that has grown back for a bed, keeping surplus meat available', () => {
  const i = farmstead();
  i.obs.pen = enclosed(3);
  i.obs.inventory!['minecraft:bread'] = 3;
  expect(offers(i, 'bedding')[0]?.action.call.args?.wool).toBe(true);
  i.obs.pen.herds![0]!.wool = false;
  expect(offers(i, 'bedding')).toHaveLength(0);
  expect(offers(i, 'food')[0]?.action.key).toBe('pen:meat');
  expect(offers(i, 'food')[0]?.action.call.args?.wool).toBeUndefined();
});

test('matches wool already on hand for the second bed before taking another fleece', () => {
  const i = farmstead();
  i.obs.pen = enclosed(3);
  Object.assign(i.obs.inventory!, { 'minecraft:shears': 1, 'minecraft:white_wool': 2, 'minecraft:brown_wool': 1 });
  const backup = () => offers(i, 'bedding')[0]?.action.call;
  expect(backup()?.skill).toBe('shear');
  i.obs.inventory!['minecraft:bone_meal'] = 1;
  expect(backup()?.args).toMatchObject({ item: 'minecraft:white_dye', count: 1 });
  i.obs.inventory!['minecraft:white_dye'] = 1;
  expect(backup()?.args).toMatchObject({ item: 'minecraft:white_wool', count: 1 });
});

test('allows three cooking batches beyond bread reserves without spending the last pair', () => {
  const i = farmstead();
  i.obs.freeSlots = 4;
  i.obs.pen = enclosed(2);
  const meat = () => offers(i, 'meat')[0];
  expect(meat()).toBeUndefined();
  i.obs.pen.herds![0]!.young = 5;
  expect(meat()).toBeUndefined();
  i.obs.pen.herds!.push({ type: 'minecraft:chicken', adults: 3, young: 0, ready: 3, wool: false });
  expect(meat()?.need).toMatchObject({ tier: 3, missing: 18, urgency: 1 });
  expect(meat()?.action.call).toMatchObject({ skill: 'hunt', args: { herd: true, count: 1, animals: ['minecraft:chicken'] } });
  i.memory.pantry = { at: i.memory.home.chest!, bread: 6 };
  i.obs.inventory!['minecraft:porkchop'] = 2;
  expect(meat()?.need.missing).toBe(18);
  i.obs.inventory!['minecraft:cooked_chicken'] = 16;
  expect(meat()?.need).toMatchObject({ missing: 9, urgency: 0.5 });
  i.obs.inventory!['minecraft:cooked_chicken'] = 24;
  expect(meat()?.need.missing).toBe(1);
  i.obs.inventory!['minecraft:chicken'] = 1;
  expect(meat()).toBeUndefined();
  delete i.obs.inventory!['minecraft:chicken'];
  delete i.obs.inventory!['minecraft:cooked_chicken'];
  i.obs.inventory!['minecraft:bread'] = 2;
  delete i.memory.pantry;
  expect(meat()).toBeUndefined();
  expect(offers(i, 'food')[0]?.action.key).toBe('pen:meat');
});

test('gets fuel before taking meat for later and leaves the pen alone when conditions change', () => {
  const i = farmstead();
  i.obs.freeSlots = 3;
  i.obs.pen = enclosed(3);
  delete i.obs.inventory!['minecraft:oak_log'];
  const meat = () => withSearch(i, () => offers(i, 'meat')[0]?.action.call);
  expect(meat()?.skill).toBe('chop_tree');
  i.obs.food = 15;
  expect(meat()).toBeUndefined();
  i.obs.food = 16;
  i.memory.blocked.chop_tree = { count: 1, until: i.now + 2 };
  expect(meat()?.args?.seekTrees).toBe(true);
  i.obs.inventory!['minecraft:coal'] = 1;
  expect(meat()?.skill).toBe('hunt');
  i.obs.threats = [{ type: 'minecraft:creeper', distance: 6 }];
  expect(meat()).toBeUndefined();
  i.obs.threats = [];
  i.ownerFresh = true;
  expect(meat()).toBeUndefined();
  i.ownerFresh = false;
  i.request = { kind: 'follow', stay: false };
  expect(meat()).toBeUndefined();
  i.request = null;
  i.obs.freeSlots = 1;
  expect(meat()).toBeUndefined();
  i.obs.freeSlots = 3;
  i.obs.pen.closed = false;
  expect(meat()).toBeUndefined();
});

test('expands once with spare seeds after tending, not during a retreat or with a pending owner request', () => {
  const i = farmstead();
  i.obs.inventory!['minecraft:stone_hoe'] = 1;
  i.obs.inventory!['minecraft:wheat_seeds'] = 10;
  expect(offers(i, 'expand')[0]?.action.call).toMatchObject({ skill: 'farm', args: { till: 4, leaveRipe: true, expand: true } });
  i.memory.farm!.expandDay = i.obs.time.day;
  expect(offers(i, 'expand')).toEqual([]);
  delete i.memory.farm!.expandDay;
  i.memory.farm!.tendedDay--;
  expect(offers(i, 'expand')).toEqual([]);
  i.memory.farm!.tendedDay++;
  i.request = { kind: 'follow', stay: false };
  expect(offers(i, 'expand')).toEqual([]);
  expect(offers(i, 'pen')).toEqual([]);
});

test('tops up a small seed reserve from real grass after tending, surveying only with safe conditions', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  i.obs.freeSlots = 3;
  i.obs.inventory!['minecraft:wheat_seeds'] = 2;
  const step = () => offers(i, 'expand')[0]?.action;
  expect(step()).toBeUndefined();
  i.obs.forage = { seeds: true, grass: [9, 64, 4] };
  expect(step()?.key).toBe('mine:grass');
  i.memory.blocked['mine:grass'] = { count: 1, until: i.now + 3 };
  expect(step()).toBeUndefined();
  delete i.memory.blocked['mine:grass'];
  i.obs.forage = { seeds: false };
  expect(step()?.call).toMatchObject({ skill: 'explore', args: { seekForage: true, seekPasture: true, distance: 40 } });
  i.memory.home.scoutTick = i.obs.time.tick;
  expect(step()).toBeUndefined();
  delete i.memory.home.scoutTick;
  i.obs.time.raining = true;
  expect(step()).toBeUndefined();
  i.obs.time.raining = false;
  i.memory.farm!.tendedDay--;
  expect(step()).toBeUndefined();
});

test('scouts for unfound species only with bait, a safe return window, provisions and a fresh route budget', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  i.obs.inventory!['minecraft:wheat_seeds'] = 4;
  const scout = () => offers(i, 'lure', 'minecraft:chicken');
  expect(scout()[0]?.action.call).toMatchObject({ skill: 'explore', args: { herd: 'minecraft:chicken' } });
  i.memory.home.scoutTick = i.obs.time.tick;
  expect(scout()).toHaveLength(0);
  delete i.memory.home.scoutTick;
  i.obs.time.raining = true;
  expect(scout()).toHaveLength(0);
  i.obs.time.raining = false;
  i.obs.food = 10;
  expect(scout()).toHaveLength(0);
  i.obs.food = 20;
  i.obs.time.timeOfDay = 11000;
  expect(scout()).toHaveLength(0);
});

test('can survey a different pasture after a repeated landing, but never retry a failed route', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  i.obs.inventory!['minecraft:wheat_seeds'] = 2;
  const scout = () => offers(i, 'lure', 'minecraft:chicken')[0]?.action.call.args;
  i.memory.blocked.explore = { count: 1, until: i.now + 1 };
  expect(scout()).toBeUndefined();
  i.memory.blocked.explore.revisit = [-57, 65, 0];
  expect(scout()).toMatchObject({ seekPasture: true, distance: 56, avoid: [{ x: -57, y: 65, z: 0 }] });
  i.memory.blocked['herd:scout'] = { count: 1, until: i.now + 1 };
  expect(scout()).toBeUndefined();
});

test('retains a nearby patrol from an animal trip without inventing a long wool journey', () => {
  const i = farmstead();
  i.obs.dimension = 'minecraft:overworld';
  i.obs.pen = enclosed();
  i.obs.inventory!['minecraft:wheat'] = 1;
  const marker = { at: [41, 64, 0], patrol: [38, 64, 2] };
  expect(notePatrol(i.memory, i.obs, marker)).toBe(false);
  expect(notePatrol(i.memory, i.obs, { ...marker, patrol: [740, 64, 2] }, true)).toBe(false);
  expect(notePatrol(i.memory, i.obs, marker, true)).toBe(true);
  expect(i.memory.pastures?.trail).toBeUndefined();
  const order = () => offers(i, 'lure', 'minecraft:sheep')[0]!;
  expect(order().action.call.args?.avoid).toEqual([{ x: 38, y: 64, z: 2 }]);
  i.obs.sightings = [{ type: 'minecraft:sheep', at: [64, 64, 0], count: 1 }];
  expect(order().action.call.args?.avoid).toEqual([{ x: 38, y: 64, z: 2 }]);
  i.obs.sightings[0]!.at = [40, 64, 0];
  expect(veto(context(i), order().action)).toBeTruthy();
});

test('does not let a stocked pen kit overtake a higher tier tool need', () => {
  const i = farmstead();
  Object.assign(i.obs.inventory!, { 'minecraft:oak_fence': 17, 'minecraft:oak_fence_gate': 1,
    'minecraft:stick': 2, 'minecraft:cobblestone': 3 });
  delete i.obs.inventory!['minecraft:stone_pickaxe'];
  expect(plan(context(i))?.call.args?.item).toBe('minecraft:stone_pickaxe');
});

test('can gather seed from observed grass or open her own bale, with no invented bait', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  i.obs.forage = { seeds: true, grass: [4, 64, 1] };
  i.obs.freeSlots = 5;
  const chicken = () => offers(i, 'lure', 'minecraft:chicken')[0]?.action;
  expect(chicken()?.key).toBe('mine:grass');
  i.memory.blocked['mine:grass'] = { until: i.now + 1, count: 1 };
  expect(chicken()).toBeUndefined();
  delete i.memory.blocked['mine:grass'];
  i.obs.inventory!['minecraft:hay_block'] = 1;
  expect(offers(i, 'lure', 'minecraft:sheep')[0]?.action.call.args?.item).toBe('minecraft:wheat');
  i.obs.threats = [{ type: 'minecraft:creeper', distance: 3 }];
  expect(offers(i, 'lure')).toHaveLength(0);
});

test('keeps seed for the field and does not feed away the last day of rations', () => {
  const i = farmstead();
  i.obs.pen = enclosed();
  i.obs.pen.herds = [{ type: 'minecraft:chicken', adults: 2, ready: 2, wool: false, young: 0 }];
  i.obs.inventory!['minecraft:wheat_seeds'] = 3;
  expect(offers(i, 'breed')).toHaveLength(0);
  i.obs.inventory!['minecraft:wheat_seeds']++;
  expect(offers(i, 'breed')[0]?.action.call.skill).toBe('breed');
  i.obs.pen.herds[0]!.type = 'minecraft:pig';
  i.obs.inventory = { 'minecraft:carrot': 1, 'minecraft:potato': 1, 'minecraft:bread': 2 };
  expect(offers(i, 'breed')).toHaveLength(0);
  i.obs.inventory['minecraft:bread'] = 3;
  expect(offers(i, 'breed')[0]?.action.call.skill).toBe('breed');
});
