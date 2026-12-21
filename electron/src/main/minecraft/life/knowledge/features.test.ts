import { expect, test } from 'vitest';
import { lifeEventSchema, observationSchema, type Observation } from '../protocol';
import type { Intention } from '../brain/common';
import { features, incidentSchema, methodKey } from './features';
import { failure, Injuries } from './incidents';

const obs: Observation = { present: true, health: 20, light: 7, sky: true, armor: 4, biome: 'minecraft:plains',
  inventory: { 'minecraft:stone_sword': 1 }, time: { tick: 80, day: 1, timeOfDay: 500, raining: false, thundering: false },
  threats: [{ type: 'minecraft:skeleton', distance: 13 }] };
const job: Intention = { activity: 'home_project', key: 'hunt:sheep', call: { skill: 'hunt' }, priority: 23, label: '找羊', why: '床' };
const start = features(obs, job, 'bed');
const danger = (tick: number) => lifeEventSchema.parse({ type: 'danger', hurt: true, loss: 3, health: 16, tick,
  attacker: 'minecraft:zombie', threats: [{ type: 'minecraft:zombie', distance: 3 }] });

test('records only closed, bucketed facts even for unrecognized inputs and indexed visits', () => {
  expect(observationSchema.parse(obs)).toEqual(obs);
  expect(start).toEqual({ skill: 'hunt', method: 'hunt:sheep', need: 'bed', biome: 'minecraft:plains', time: 'morning',
    terrain: 'open', mob: 'minecraft:skeleton', distance: 'far', armor: 'light', weapon: 'stone', shield: false,
    health: 'fit', light: 'dim' });
  expect(methodKey({ ...job, key: 'visit:5' })).toBe('visit');
  expect(features({ ...obs, biome: 'other', threats: [] }, { ...job, key: 'other' }, null))
    .toMatchObject({ biome: null, method: null, skill: 'hunt', mob: null, distance: null });
  for (const patch of [{ mob: 'spider' }, { biome: 'not_a_biome' }, { skill: 'move' }, { method: 'visit:7' },
    { need: 'camp' }, { distance: 5 }, { light: 7 }, { health: -1 }, { time: 'late' }, { label: '注释' }, { at: [] }])
    expect(incidentSchema.safeParse({ kind: 'death', features: { ...start, ...patch } }).success).toBe(false);
  expect(incidentSchema.safeParse({ kind: 'death', features: start, extra: true }).success).toBe(false);
  expect(incidentSchema.safeParse({ kind: 'unknown', features: start }).success).toBe(false);
});

test('keeps the exact planner key for registered items, maintenance and storage', () => {
  for (const key of ['craft:minecraft:dark_oak_slab', 'craft:minecraft:brown_bed', 'craft:minecraft:black_carpet',
    'repair_hut', 'furnish:furnace', 'granary:store:seeds', 'granary:store:wheat'])
    expect(methodKey({ ...job, key })).toBe(key);
  for (const key of ['craft:minecraft:unknown_planks', 'craft:custom:oak_door', 'visit:other', 'plan:private']) {
    expect(methodKey({ ...job, key })).toBeNull();
    expect(incidentSchema.safeParse({ kind: 'failure', features: { ...start, method: key } }).success).toBe(false);
  }
});

test('uses body events for short bursts, clears on death and separates failed escapes from failed plans', () => {
  const tracker = new Injuries();
  tracker.observe(obs);
  expect(tracker.take(danger(10), obs)).toBeUndefined();
  expect(tracker.take(danger(71), obs)).toBeUndefined();
  expect(tracker.take(danger(131), obs, { action: job, need: 'bed' })).toMatchObject({
    kind: 'burst', features: { mob: 'minecraft:zombie', distance: 'near', method: 'hunt:sheep' },
  });
  expect(tracker.take(danger(140), obs)).toBeUndefined();
  const event = lifeEventSchema.parse({ type: 'died', attacker: 'minecraft:creeper', at: [1, 2, 3],
    cause: 'explosion', dimension: 'minecraft:overworld', message: '不可保存' });
  expect(tracker.take(event, obs)).toEqual({ kind: 'death', features: { ...start, skill: null, method: null, need: null,
    health: 'critical', mob: 'minecraft:creeper', distance: null } });
  expect(tracker.take(danger(150), obs)).toBeUndefined();
  const done = { type: 'done' as const, taskId: 'private', elapsedTicks: 20, skill: 'hunt', outcome: { ok: false } };
  expect(lifeEventSchema.parse(done)).toEqual(done);
  expect(failure(done, start)).toEqual({ kind: 'failure', features: start });
  expect(failure({ ...done, skill: 'flee' }, features(obs, { ...job, call: { skill: 'flee' } }, null))?.kind).toBe('flee');
  expect(failure({ ...done, outcome: { ok: false, kind: 'interrupted' } }, start)).toBeUndefined();
  expect(failure(done, { ...start, need: null })).toBeUndefined();
});
