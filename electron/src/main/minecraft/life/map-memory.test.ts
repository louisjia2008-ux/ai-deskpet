// @vitest-environment node
import { expect, it } from 'vitest';
import { confidence, limit, mapSchema, mark, migrate, observeMap, recordResult } from './map-memory';
import { freshMemory, lifeMemorySchema } from './memory';
import { observationSchema } from './protocol';

it('migrates the three collections once and keeps the return journey', () => {
  const old = freshMemory('test');
  const at: [number, number, number] = [-5, 60, 2];
  old.sightings = [{ type: 'minecraft:sheep', at, count: 2, tick: 1 }];
  old.pastures = { day: 1, legs: 2, returning: true, empty: [{ at, tick: 2 }], hazards: [{ at, tick: 3 }] };
  const m = lifeMemorySchema.parse(JSON.parse(JSON.stringify(old)));
  expect(migrate(m)).toBe(true);
  expect(m.map?.map(p => p.type)).toEqual(['minecraft:sheep', 'empty', 'patrol']);
  expect(m.pastures).toEqual({ day: 1, legs: 2, returning: true });
  const loaded = lifeMemorySchema.parse(JSON.parse(JSON.stringify(m)));
  expect(migrate(loaded)).toBe(false);
  expect(loaded).toEqual(m);
});

it('merges observations within a cell and discounts age and missed searches', () => {
  const m = freshMemory('test');
  const obs = observationSchema.parse({ present: true, wanted: true, nameTaken: false,
    time: { tick: 1, day: 1, timeOfDay: 1, raining: false, thundering: false },
    at: [1, 60, 0], sightings: [{ type: 'minecraft:sheep', count: 2, at: [1, 60, 0] }] });
  observeMap(m, obs);
  const once = structuredClone(m);
  observeMap(m, obs);
  expect(m).toEqual(once);
  mark(m, 'minecraft:sheep', [2, 60, 0], 2);
  const p = m.map![0]!;
  expect(p.hits).toBe(2);
  const initial = confidence(p, 2);
  expect(confidence(p, 48_002)).toBeCloseTo(initial / 2);
  obs.time.tick = 3;
  for (let i = 0; i < 2; i++) recordResult(m, obs, { skill: 'hunt', args: { animals: ['minecraft:sheep'] } },
    { ok: false, reason: 'no_animals_nearby' });
  expect(p.misses).toBe(1);
  expect(confidence(p, 3)).toBeLessThan(initial);
});

it('evicts by decayed value at capacity', () => {
  const m = freshMemory('test');
  mark(m, 'death', [0, 60, 0], 1);
  for (let i = 0; i < limit + 5; i++) mark(m, 'grass', [16 * i, 60, 0], i + 2);
  expect(mapSchema.parse(m.map)).toHaveLength(limit);
  expect(m.map![0]!.type).toBe('death');
});

it('reads and rewrites a legacy world file once', async () => {
  const { mkdtemp, readFile, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { LifeMemoryStore } = await import('./memory');
  const dir = await mkdtemp(tmpdir() + '/map-');
  const file = dir + '/world.json';
  await writeFile(file, JSON.stringify({ ...freshMemory('world'),
    sightings: [{ type: 'minecraft:sheep', at: [0, 64, 2], tick: 12, count: 2 }],
    pastures: { day: 1, legs: 1, empty: [], hazards: [] } }));
  const loaded = await new LifeMemoryStore(dir).open('world');
  const bytes = await readFile(file, 'utf8');
  expect(bytes).not.toMatch(/"(sightings|empty|hazards)":/);
  expect(loaded.map?.[0]?.hits).toBe(1);
  expect(await new LifeMemoryStore(dir).open('world')).toEqual(loaded);
  expect(await readFile(file, 'utf8')).toBe(bytes);
});

it('keeps heat emergencies ahead of resting and wandering', async () => {
  const { decide } = await import('./brain');
  const time = { tick: 20, day: 1, timeOfDay: 1000, raining: false, thundering: false };
  for (const flags of [{ inLava: true }, { onFire: true }, { cause: 'lava' }, { cause: 'inFire' }]) {
    const obs = observationSchema.parse({ present: true, at: [0, 64, 0], time, ...flags });
    expect(decide({ obs, now: 100, ownerFresh: false, request: null, memory: freshMemory('heat'),
      recentHurt: flags.cause ? { at: 50, cause: flags.cause } : null }).call.skill).toBe('flee');
  }
});

it('distinguishes a short search from an empty food survey and measures danger en route', async () => {
  const { recentlyBarren, routeEvidence } = await import('./map-memory');
  const m = freshMemory('test');
  const obs = observationSchema.parse({ present: true, at: [0, 64, 0],
    time: { tick: 100, day: 1, timeOfDay: 100, raining: false, thundering: false } });
  const hunt = (radius: number) => recordResult(m, obs, { skill: 'hunt',
    args: { animals: ['minecraft:cow', 'minecraft:pig'], radius } }, { ok: false, reason: 'no_animals_nearby' });
  hunt(8);
  expect(recentlyBarren(m, obs)).toBeFalsy();
  hunt(40);
  expect(recentlyBarren(m, obs)).toBe(true);
  mark(m, 'hurt:arrow', [32, 64, 0], 100);
  expect(routeEvidence(m, 100, [64, 64, 0], obs.at).danger).toBeGreaterThan(0);
  expect(routeEvidence(m, 100, [0, 64, 64], obs.at).danger).toBe(0);
});

it('leaves a dangerous spawn and avoids resting under fire during cooldowns', async () => {
  const { decide } = await import('./brain');
  const memory = freshMemory('danger');
  const time = { tick: 120, day: 1, timeOfDay: 1000, raining: false, thundering: false };
  const obs = observationSchema.parse({ present: true, at: [0,64,0], health: 5, time,
    threats: [{ type: 'minecraft:zombie', distance: 3 }] });
  for (const cause of ['respawn', 'mob', 'arrow']) {
    const choice = decide({ obs, now: 9000, ownerFresh: false, request: null, memory,
      recentHurt: { at: 10, tick: 100, cause } });
    expect(['rest', 'wander', 'sleep']).not.toContain(choice.call.skill);
    if (cause === 'respawn') expect(choice.call.skill).toBe('flee');
  }
});

it('water by place: marks where no water could be reached, remembers where it was found, and allows one look per new place', async () => {
    const { freshMemory } = await import('./memory');
    const { recordResult, untriedForWater } = await import('./map-memory');
    const m = freshMemory('w');
    const at = (x: number, z: number, tick = 100) => ({ present: true, alive: true, at: [x, 90, z] as [number, number, number],
      time: { tick, day: 3, timeOfDay: 3000, raining: false, thundering: false }, dimension: 'minecraft:overworld' }) as Parameters<typeof untriedForWater>[1];
    const fill = { skill: 'fill_bucket', args: { radius: 24, findShore: true } } as Parameters<typeof recordResult>[2];
    expect(untriedForWater(m, at(0, 0))).toBe(true);
    recordResult(m, at(0, 0), fill, { ok: false, kind: 'target', reason: 'no_reachable_water', facts: {} });
    expect(untriedForWater(m, at(5, 5, 200))).toBe(false);
    expect(untriedForWater(m, at(22, 0, 200))).toBe(true);
    recordResult(m, at(22, 0, 300), fill, { ok: true, progress: true, facts: { filled: 1, water: [60, 62, -50] } });
    expect(m.map?.some(p => p.type === 'water' && p.at[0] === 60)).toBe(true);
  });
