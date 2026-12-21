// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { migrate } from './map-memory';
import { decide } from './brain';
import { freshMemory, lifeMemorySchema } from './memory';
import { beginPastureReturn, canSearchPasture, finishPastureTrip, notePasture, notePatrol, notePursuit, pastureCourse, pastureReturn, startPastureLeg, woolRange } from './pastures';
import type { Observation, Pos } from './protocol';

const empty = { sheep: false, spider: false, loose: false };
function household() {
  const memory = freshMemory('island');
  memory.home = { ...memory.home, origin: [0, 63, 0], facing: 'north', inside: [0, 64, 2], builtAt: 'today',
    door: [0, 64, 0], craftingTable: [1, 64, 2], chest: [1, 64, 1], furnace: [1, 64, 3], checkedTick: 95_000 };
  memory.farm = { centre: [15, 63, 15], tendedDay: 5, lastHarvest: 4 };
  const obs: Observation = { present: true, at: [0, 64, 2], sky: true, health: 20, food: 18, fibres: empty, sightings: [],
    time: { tick: 96_150, day: 5, timeOfDay: 2000, raining: false, thundering: false },
    inventory: { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:stone_axe': 1,
      'minecraft:oak_planks': 4, 'minecraft:bread': 3, 'minecraft:oak_log': 16 } };
  const choose = (extra: Partial<Observation> = {}) => decide({ memory, obs: { ...obs, ...extra },
    ownerFresh: false, now: 12000, request: null });
  return { memory, obs, choose };
}

describe('sheep in unfamiliar terrain', () => {
  it('takes one day for the farm after three measured empty trips, without losing a real lead', () => {
    const { obs, memory, choose } = household();
    const base = { ...obs, dimension: 'minecraft:overworld', threats: [], inventory: { ...obs.inventory, 'minecraft:white_wool': 2 } };
    const at = (day: number, hours: number, x = 0): Observation => ({ ...base, at: [x, 64, 2],
      time: { ...base.time, tick: (day - 1) * 24_000 + hours, day, timeOfDay: hours } });
    for (let day = 2; day <= 4; day++) {
      expect(canSearchPasture(at(day, 800), memory)).toBe(true);
      startPastureLeg(memory, at(day, 800));
      beginPastureReturn(memory, at(day, 3400, 278));
      finishPastureTrip(memory, at(day, 6000));
    }
    const today = at(5, 1200);
    expect(canSearchPasture(today, lifeMemorySchema.parse(memory))).toBe(false);
    expect(choose(today).call.args?.seekPasture).not.toBe(true);
    expect(canSearchPasture({ ...today, fibres: { ...empty, web: true } }, memory)).toBe(true);
    expect(canSearchPasture({ ...today, sightings: [{ type: 'minecraft:sheep', at: [60, 65, 3], count: 1 }] }, memory)).toBe(true);
    expect(canSearchPasture(at(6, 1200), memory)).toBe(true);
    memory.farm!.tendedDay = 4;
    expect(choose(today).call.skill).toBe('farm');
    const result = memory.pastures!.outings!.at(-1)!;
    expect(result.gainedFibre).toBe(false);
    result.gainedFibre = true;
    expect(canSearchPasture(today, memory)).toBe(true);
    delete result.gainedFibre;
    expect(canSearchPasture(today, memory)).toBe(true);
  });

  it('records actual string gain across restart and does not count recrafting four strings as new wool', () => {
    for (const gained of [true, false]) {
      const { obs, memory } = household();
      const state = { ...obs, dimension: 'minecraft:overworld', inventory: { ...obs.inventory, 'minecraft:string': 4 } };
      startPastureLeg(memory, state);
      const resumed = lifeMemorySchema.parse(memory);
      beginPastureReturn(resumed, { ...state, at: [220, 64, 2] });
      finishPastureTrip(resumed, { ...state, inventory: { 'minecraft:white_wool': 1, 'minecraft:string': gained ? 1 : 0 } });
      expect(resumed.pastures?.outings?.at(-1)?.gainedFibre).toBe(gained);
    }
  });

  it('does not learn a false patrol or credit a patrol retreat as a safe long route', () => {
    const { memory, obs } = household();
    const here = { ...obs, dimension: 'minecraft:overworld', at: [178, 64, 2] as Pos };
    const marker = { at: [204, 65, 2], patrol: [233, 68, 1] };
    expect(notePatrol(memory, here, marker)).toBe(false);
    memory.pastures = { day: 5, legs: 3, empty: [], left: 95_000, trail: [[0, 64, 2], [94, 64, 2], [178, 64, 2]] };
    for (const bad of [{ patrol: null }, { patrol: [233.2, 68, 1] }, { patrol: [970, 68, 1] }, { at: [400, 65, 2] }])
      expect(notePatrol(memory, here, { ...marker, ...bad })).toBe(false);
    expect(notePatrol(memory, { ...here, dimension: 'minecraft:the_nether' }, marker)).toBe(false);
    expect(memory.pastures.returning).toBeUndefined();
    expect(notePatrol(memory, here, marker)).toBe(true);
    expect(pastureCourse(here.at, obs.at!, 270, here, memory).avoid).toEqual([{ x: 233, y: 68, z: 1 }]);
    finishPastureTrip(memory, { ...obs, time: { ...obs.time, tick: 97_300 }, threats: [] });
    expect(memory.pastures.outings?.at(-1)?.safe).toBe(false);
  });

  it('only takes a nearby small tree on a safe, well supplied outbound leg after visiting the field', () => {
    const { obs, memory, choose } = household();
    memory.farm!.growing = 12;
    startPastureLeg(memory, obs);
    const stop: Partial<Observation> = { at: [88, 64, 2], dimension: 'minecraft:overworld', threats: [], freeSlots: 6,
      trailTree: [95, 64, 4], inventory: { ...obs.inventory, 'minecraft:oak_log': 2 } };
    expect(choose(stop)).toMatchObject({ key: 'pasture:wood', call: { skill: 'chop_tree', args: { trail: true, x: 95, y: 64, z: 4 } } });
    const skip = (extra: Partial<Observation>) => expect(choose({ ...stop, ...extra }).key).not.toBe('pasture:wood');
    skip({ trailTree: undefined });
    skip({ trailTree: [108, 64, 4] });
    skip({ at: [93, 69, 4] });
    skip({ health: 15 });
    skip({ food: 13 });
    skip({ inventory: { ...stop.inventory, 'minecraft:bread': 1 } });
    skip({ inventory: obs.inventory });
    skip({ fibres: { ...empty, sheep: true } });
    skip({ fibres: { ...empty, web: true } });
    skip({ time: { ...obs.time, timeOfDay: 3900 } });
    skip({ afloat: true });
    skip({ freeSlots: 2 });
    memory.patrolGuard = [{ at: [102, 61, 4], tick: obs.time.tick - 50 }];
    skip({});
    delete memory.patrolGuard;
    memory.farm!.tendedDay--;
    skip({});
    memory.farm!.tendedDay++;
    memory.home.localTimberDay = obs.time.day;
    skip({});
    delete memory.home.localTimberDay;
    memory.pastures!.returning = true;
    expect(choose(stop).activity).toBe('go_home');
  });

  it('can stop for a visible source of string on the way out, never in danger or after the return starts', () => {
    const { memory, obs, choose } = household();
    const valley = { at: [90, 64, 2] as Pos, inventory: { ...obs.inventory, 'minecraft:white_wool': 2, 'minecraft:string': 3 },
      threats: [], freeSlots: 10, dimension: 'minecraft:overworld', fibres: { ...empty, web: true } };
    memory.pastures = { day: 5, legs: 1, empty: [], trail: [[0, 64, 2]] };
    const found = choose(valley);
    expect(found).toMatchObject({ key: 'wool:web', call: { skill: 'mine', args: { bedString: true } } });
    expect(choose({ ...valley, health: 10 }).key).not.toBe('wool:web');
    expect(choose({ ...valley, food: 11 }).key).not.toBe('wool:web');
    expect(choose({ ...valley, threats: [{ type: 'minecraft:creeper', distance: 8 }] }).activity).toBe('flee');
    expect(choose({ ...valley, time: { ...obs.time, timeOfDay: 9200 } }).key).not.toBe('wool:web');
    expect(choose({ ...valley, inventory: { ...valley.inventory, 'minecraft:string': 4 } }).key).not.toBe('wool:web');
    expect(choose({ ...valley, fibres: { ...valley.fibres, sheep: true } }).key).not.toBe('wool:web');
    expect(choose({ ...valley, fibres: empty }).call.args?.seekWeb).toBe(true);
    memory.pastures.returning = true;
    expect(choose(valley).activity).toBe('go_home');
    expect(choose(valley).call.args?.seekWeb).toBeUndefined();
  });

  it('travels toward a recently seen distant flock one leg at a time, without overruling danger or old observations', () => {
    const { obs, memory, choose } = household();
    const tick = obs.time.tick;
    memory.pastures = { day: 4, legs: 6, empty: Array.from({ length: 9 }, (_, i) =>
      ({ at: [i * 40, 65, 2], tick: tick - 16_000 })) };
    memory.explore = { at: [0, 64, 2], yaw: 90, trips: 5 };
    memory.sightings = [{ type: 'minecraft:sheep', at: [320, 64, 2], tick: tick - 16_000, count: 4 }];
    const setting = { threats: [], dimension: 'minecraft:overworld' };
    expect(choose(setting)).toMatchObject({ call: { skill: 'explore', args: { seekPasture: true, yaw: 270, distance: 96 } } });
    memory.pastures.hazards = [{ at: [70, 67, 3], tick: tick - 100 }];
    expect(choose(setting).call.args?.yaw).not.toBe(270);
    delete memory.pastures.hazards;
    memory.sightings[0]!.tick = tick - 48_001;
    expect(choose(setting).call.args?.yaw).not.toBe(270);
    memory.sightings[0]!.tick = tick + 2;
    expect(choose(setting).call.args?.yaw).not.toBe(270);
    memory.sightings[0]!.tick = tick - 400;
    expect(choose({ ...setting, at: [144, 64, 2] }).call).toMatchObject({ skill: 'explore', args: { distance: 96, yaw: 270 } });
    expect(choose({ ...setting, at: [240, 64, 2] }).call).toMatchObject({ skill: 'go_to', args: { x: 320, pasture: true } });
    expect(choose({ ...setting, time: { ...obs.time, timeOfDay: 8500 } }).call.args?.seekPasture).toBeUndefined();
  });

  it('avoids returning to a fatal valley after thirteen days, even from its high rim (575133519)', () => {
    const { obs, memory } = household();
    const here: Pos = [-449, 120, -79], valley: Pos = [-413, 58, -104];
    memory.home.inside = here;
    const state = { ...obs, at: here, dimension: 'minecraft:overworld',
      time: { ...obs.time, day: 91, tick: 2161600, timeOfDay: 1600 } };
    const loss = { realAt: 'x', at: valley, day: 78, cause: 'mob', attacker: 'minecraft:zombie' };
    const walk = () => pastureCourse(here, here, 289, state, lifeMemorySchema.parse(memory));
    memory.deaths = [loss, { ...loss, dimension: 'minecraft:the_nether' }];
    expect(walk().yaw).toBe(289);
    expect(walk().avoid).toBeUndefined();
    memory.deaths.push({ ...loss, dimension: 'minecraft:overworld' });
    expect(walk().avoid).toEqual([{ x: -413, y: 58, z: -104 }]);
    expect(walk().yaw).not.toBe(289);
    state.time.day += 25;
    expect(walk().avoid).toBeUndefined();
    expect(walk().yaw).toBe(289);
  });

  it('starts the return clock at home when scouting for both stone and wool (1553755893)', () => {
    const { obs, memory, choose } = household();
    delete obs.inventory!['minecraft:stone_pickaxe'];
    obs.inventory!['minecraft:wooden_pickaxe'] = 1;
    memory.blocked.mine = { count: 1, until: 20000 };
    memory.farm!.growing = 12;
    const scout = choose({ threats: [] });
    expect(scout.key).toBe('stone:scout');
    expect(scout.call.args).toMatchObject({ seekPasture: true, seekStone: true, distance: 64 });
    memory.home.bed = [0, 64, 3];
    expect(choose({ threats: [] }).call.args?.seekPasture).toBeUndefined();
    memory.stoneSearchDay = 4;
    expect(choose({ threats: [] }).call.args).toMatchObject({ seekStone: true, distance: 96 });
    expect(choose({ threats: [], food: 14 }).call.args?.distance).not.toBe(96);
    expect(choose({ threats: [], time: { ...obs.time, timeOfDay: 5000 } }).call.args?.distance).not.toBe(96);
    memory.pastures = { day: 4, legs: 6, empty: [], hazards: [{ at: [34, 63, 29], tick: 80000 }] };
    expect(choose({ threats: [] }).call.args).toMatchObject({ seekStone: false, distance: 64 });
  });

  it('takes a fourth loaf only when two safe journeys and a healthy field warrant a longer trip', () => {
    const { obs, memory, choose } = household();
    memory.farm!.growing = 12;
    memory.pantry = { at: memory.home.chest!, bread: 4 };
    memory.pastures = { day: 4, legs: 6, empty: Array.from({ length: 9 }, (_, i) => ({ at: [i * 40, 64, 2], tick: 78000 })),
      outings: [{ day: 3, tick: 55000, safe: true, at: [280, 64, 2] }, { day: 4, tick: 79000, safe: true, at: [0, 64, 286] }] };
    const result = choose({ threats: [] });
    expect(result.key).toBe('pantry:take');
    expect(result.call.args?.count).toBe(1);
    expect(choose({ threats: [], inventory: { ...obs.inventory, 'minecraft:bread': 4 } }).call.args?.seekPasture).toBe(true);
    expect(choose({ threats: [], time: { ...obs.time, raining: true } }).key).not.toBe('pantry:take');
    expect(choose({ threats: [], time: { ...obs.time, timeOfDay: 5300 } }).key).not.toBe('pantry:take');
    memory.pantry.bread = 1;
    expect(choose({ threats: [] }).key).not.toBe('pantry:take');
    memory.pantry.bread = 4;
    memory.blocked.explore = { count: 1, until: 20000 };
    expect(choose({ threats: [] }).key).not.toBe('pantry:take');
    delete memory.blocked.explore;
    memory.pantry.at = [10, 64, 10];
    expect(choose({ threats: [] }).key).not.toBe('pantry:take');
    memory.pantry.at = memory.home.chest!;
    memory.pastures.outings![1]!.safe = false;
    expect(choose({ threats: [] }).key).not.toBe('pantry:take');
  });

  it('can stop for a visible sheep at the turn, but never extends a hurried or dangerous return', () => {
    const { obs, memory, choose } = household();
    memory.pastures = { day: 5, legs: 6, trail: [[0, 64, 2], [82, 64, 2], [168, 64, 2]], empty: [] };
    const edge: Partial<Observation> = { at: [240, 64, 2], freeSlots: 2, threats: [], fibres: { ...empty, sheep: true },
      sightings: [{ type: 'minecraft:sheep', at: [247, 64, 4], count: 1 }] };
    expect(choose(edge).key).toBe('hunt:sheep');
    expect(choose(edge).call.args?.radius).toBeLessThanOrEqual(24);
    expect(choose({ ...edge, inventory: { ...obs.inventory, 'minecraft:shears': 1 } }).call.skill).toBe('shear');
    expect(choose({ ...edge, inventory: { ...obs.inventory, 'minecraft:iron_ingot': 2 } }).call)
      .toMatchObject({ skill: 'craft', args: { item: 'minecraft:shears', stationary: true } });
    expect(choose({ ...edge, freeSlots: 0 }).activity).toBe('go_home');
    expect(choose({ ...edge, sightings: [] }).activity).toBe('go_home');
    expect(choose({ ...edge, health: 15 }).activity).toBe('go_home');
    expect(choose({ ...edge, time: { ...obs.time, timeOfDay: 6900 } }).activity).toBe('go_home');
    memory.pastures.hurt = true;
    expect(choose(edge).activity).toBe('go_home');
    memory.pastures.hurt = false;
    memory.pastures.returning = true;
    expect(choose(edge).activity).toBe('go_home');
  });

  it('records only nearby visible pursuers and bounds the history across restarts', () => {
    const { memory, obs } = household();
    startPastureLeg(memory, obs);
    const at: Pos = [-227, 63, -113];
    const threat = { at: [-222, 64, -107] as Pos, type: 'minecraft:pillager', distance: 7.4, targeting: true };
    const state: Observation = { ...obs, at, dimension: 'minecraft:overworld', threats: [threat] };
    notePursuit(memory, { ...state, dimension: 'minecraft:the_nether' });
    notePursuit(memory, { ...state, threats: [{ ...threat, targeting: false }, { ...threat, hidden: true },
      { ...threat, terrainScreen: true }, { ...threat, at: [42, 88, 17] }] });
    expect(memory.patrolGuard).toBeUndefined();
    notePursuit(memory, state);
    notePursuit(memory, state);
    expect(memory.patrolGuard).toEqual([{ at: threat.at, tick: obs.time.tick }]);
    for (let i = 1; i < 24; i++) notePursuit(memory, { ...state, at: [i * 16, 64, 48],
      threats: [{ ...threat, at: [i * 16, 64, 55] }] });
    expect(lifeMemorySchema.parse(memory).patrolGuard).toHaveLength(12);
  });

  it('does not turn back toward a patrol when a safer waypoint is blocked on the way home', () => {
    const { obs, memory } = household();
    memory.home.inside = [-449, 120, -79];
    memory.pastures = { day: 5, legs: 4, trail: [[-449, 120, -79], [-326, 72, -153], [-237, 63, -123]],
      empty: [], hurt: true, hazards: [{ at: [-222, 64, -107], tick: 96_000 }] };
    const wounded: Observation = { ...obs, at: [-256, 63, -194], health: 14.5, food: 20 };
    const route = (m: typeof memory) => pastureReturn(m, wounded, k => k === 'pasture:back:1');
    expect(pastureReturn(memory, wounded, () => false)).toMatchObject({ at: [-326, 72, -153] });
    expect(route(lifeMemorySchema.parse(memory))).toMatchObject({ key: 'go_home', at: memory.home.inside });
    expect(canSearchPasture(wounded, memory)).toBe(false);
    memory.pastures.returning = true;
    expect(route(memory)).toMatchObject({ key: 'go_home' });
    expect(pastureReturn(memory, { ...wounded, time: { ...wounded.time, tick: 150_000 } },
      k => k === 'pasture:back:1')).toMatchObject({ at: [-237, 63, -123] });
  });

  it('avoids yesterday’s pursuit even halfway across an apparently empty route', () => {
    const { memory, obs } = household();
    memory.pastures = { day: 4, legs: 6, empty: [], hazards: [{ at: [0, 63, 52], tick: 74_000 }] };
    migrate(memory);
    startPastureLeg(memory, obs);
    const course = (tick: number) => pastureCourse(obs.at!, obs.at!, 0, { ...obs, time: { ...obs.time, tick } }, memory);
    expect(course(96_150).yaw).not.toBe(0);
    expect(course(150_000).yaw).toBe(0);
  });

  it('routes a return around a drowned seen in the middle of a river, without blocking the home itself', () => {
    const { memory, obs, choose } = household();
    memory.home.inside = [297, 65, 66];
    memory.pastures = { day: 5, legs: 5, returning: true, empty: [], hurt: true, trail: [
      [297, 65, 66], [207, 63, 60], [126, 64, 56], [57, 63, 57],
    ] };
    const state: Observation = { ...obs, health: 13, food: 19, at: [8, 63, 101], dimension: 'minecraft:overworld',
      threats: [], time: { ...obs.time, timeOfDay: 5237 } };
    notePursuit(memory, { ...state, at: [20, 62, 94], afloat: true, threats: [
      { type: 'minecraft:drowned', targeting: true, distance: 13.2, at: [22, 57, 82] },
    ] });
    expect(choose(state)).toMatchObject({ activity: 'go_home', call: { skill: 'go_to', args: {
      x: 57, z: 57, avoid: [{ x: 22, y: 57, z: 82 }],
    } } });
    expect(choose({ ...state, time: { ...state.time, tick: obs.time.tick + 4801 } }).call.args?.avoid).toBeUndefined();
    memory.pastures.hazards = [{ at: [292, 64, 70], tick: obs.time.tick }];
    const last = choose({ ...state, at: [211, 63, 60] });
    expect(last.key).toBe('pasture:home');
    expect(last.call.args?.avoid).toBeUndefined();
  });

  it('earns one longer search only after measuring safe round trips, retaining time to retrace the actual trail', () => {
    const { obs, memory } = household();
    const house = memory.home.inside!;
    const sample = (day: number, t: number, x: number, z = 2): Observation => ({
      ...obs, at: [x, 64, z], dimension: 'minecraft:overworld', time: { ...obs.time, day, timeOfDay: t, tick: day * 24_000 + t },
      threats: [], sky: true, health: 20, food: 19, inventory: { 'minecraft:bread': 5 },
    });
    memory.farm!.growing = 9;
    for (let day = 5; day < 8; day++) {
      for (let i = 0; i <= 4; i++) {
        const seen = sample(day, 600 + i * 700, 90 * i, i > 0 && i < 4 ? 2 + (day - 6) * 48 : 2);
        notePasture(memory, seen);
        if (i < 4) startPastureLeg(memory, seen);
      }
      beginPastureReturn(memory, sample(day, 3400, 360));
      beginPastureReturn(memory, sample(day, 4200, 270));
      finishPastureTrip(memory, sample(day, 6300, 0));
    }
    const ready = lifeMemorySchema.parse(memory);
    ready.farm!.tendedDay = ready.farm!.lastHarvest = 8;
    for (let i = 0; i < 6; i++) {
      const departure = sample(8, 480 + i * 600, 88 * i);
      notePasture(ready, departure);
      startPastureLeg(ready, departure);
    }
    const edge = sample(8, 4080, 528);
    notePasture(ready, edge);
    expect(ready.pastures?.outings?.at(-1)?.travel).toMatchObject({ outward: 2800, homeward: 2900, distance: 360 });
    expect(woolRange(edge, ready)).toBeGreaterThan(528);
    expect(canSearchPasture(edge, ready)).toBe(true);
    expect(pastureReturn(ready, edge, () => false)).toBeNull();
    const course = pastureCourse(edge.at!, house, 270, edge, ready);
    expect(course.distance).toBeGreaterThanOrEqual(32);
    expect(course.distance).toBeLessThan(96);
    const turn = (s: Observation) => pastureReturn(ready, s, () => false);
    expect(turn(sample(8, 5000, 585))).not.toBeNull();
    expect(turn({ ...edge, threats: [{ type: 'minecraft:creeper', distance: 12 }] })).not.toBeNull();
    expect(turn({ ...edge, food: 15 })).not.toBeNull();
    expect(turn({ ...edge, health: 16 })).not.toBeNull();
    expect(turn({ ...edge, at: [528, 17, 2] })).not.toBeNull();
    expect(turn({ ...edge, inventory: { 'minecraft:bread': 2 } })).not.toBeNull();
    const trail = ready.pastures!.trail!;
    trail[2] = [195, 64, 230];
    expect(turn(edge)).not.toBeNull();
    trail[2] = [176, 64, 2];
    ready.pastures!.outings![0]!.travel!.homeward = 4700;
    expect(turn(edge)).not.toBeNull();
  });

  it('lets a returned traveller work beyond the doorstep without restarting the search', () => {
    const { memory, obs, choose } = household();
    memory.pastures = { empty: [], day: obs.time.day, legs: 6 };
    memory.farm = null;
    const inventory = { ...obs.inventory, 'minecraft:wooden_hoe': 1 };
    const back = { at: [-12, 59, 6] as Pos, time: { ...obs.time, timeOfDay: 7000 } };
    expect(canSearchPasture({ ...obs, ...back, inventory }, memory)).toBe(false);
    expect(choose({ ...back, inventory }).key).toBe('mine:grass');
    for (const seeds of [1, 3, 4]) {
      expect(choose({ ...back, inventory: { ...inventory, 'minecraft:wheat_seeds': seeds } }).key).toBe('farm:new');
    }
    memory.pastures.trail = [[0, 64, 2]];
    expect(choose({ ...back, inventory }).key).toBe('pasture:home');
  });

  it('returns around bends via actual departures after the direct route failed (753289885)', () => {
    const { memory, obs, choose } = household();
    const trail: Pos[] = [[-90, 75, 214], [-105, 73, 304], [-140, 65, 396], [-156, 63, 489], [-237, 63, 565], [-315, 63, 508]];
    memory.home.inside = trail[0]!;
    memory.blocked.go_home = { count: 3, until: 600_000 };
    for (const at of trail) {
      startPastureLeg(memory, { ...obs, at });
      notePasture(memory, { ...obs, at });
    }
    const here: Pos = [-393, 63, 455];
    expect(choose({ at: here })).toMatchObject({ key: 'pasture:back:5', call: { args: { x: -315, y: 63, z: 508 } } });
    const restored = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
    const trip = restored.pastures!;
    expect(trip.trail).toEqual(trail);
    trip.trail = trip.trail!.slice(0, 5);
    trip.returning = true;
    const nextMorning = { ...obs, at: trail[5]!, time: { ...obs.time, day: 6 } };
    expect(canSearchPasture(nextMorning, restored)).toBe(false);
    expect(pastureReturn(restored, nextMorning, () => false)).toMatchObject({ at: trail[4], key: 'pasture:back:4' });
    expect(pastureReturn(restored, nextMorning, () => true)).toBeNull();
    expect(pastureReturn(restored, { ...obs, at: trail[1]! }, () => false)).toMatchObject({ at: trail[0], reach: 0 });
    expect(pastureReturn(restored, { ...obs, at: trail[0]! }, () => false)).toBeNull();
    expect(pastureReturn(restored, { ...nextMorning, dimension: 'minecraft:the_nether' }, () => false)).toBeNull();
  });

  it('can save two surface iron for shears after unsuccessful searches, without a bed or going underground', () => {
    const { memory, obs, choose } = household();
    const morning = { freeSlots: 5, pickUses: 32, threats: [], dimension: 'minecraft:overworld' };
    const bag = obs.inventory!;
    const mine = () => choose(morning);
    const search = { day: 4, legs: 0, empty: [[0, 64, 0], [70, 64, 0], [170, 64, 0]].map(
      at => ({ at: at as Pos, tick: 79_600 })) };
    memory.farm!.growing = 9;
    expect(mine().key).not.toBe('iron:mine');
    memory.pastures = search;
    expect(mine().call.args?.seekPasture).toBe(true);
    memory.blocked.explore = { count: 1, until: 20_000 };
    expect(mine()).toMatchObject({ key: 'iron:mine', call: { skill: 'mine', args: { radius: 24, count: 2 } } });
    expect(choose({ ...morning, health: 14 }).key).not.toBe('iron:mine');
    expect(choose({ ...morning, food: 12 }).key).not.toBe('iron:mine');
    expect(choose({ ...morning, pickUses: 1 }).key).not.toBe('iron:mine');
    expect(choose({ ...morning, at: [150, 64, 1] }).key).not.toBe('iron:mine');
    expect(choose({ ...morning, time: { ...obs.time, raining: true } }).key).not.toBe('iron:mine');
    expect(choose({ ...morning, fibres: { ...empty, sheep: true } }).key).toBe('hunt:sheep');
    expect(choose({ ...morning, inventory: { ...bag, 'minecraft:string': 4 } }).call.args?.item).toBe('minecraft:white_wool');
    expect(choose({ ...morning, inventory: { ...bag, 'minecraft:shears': 1 } }).key).not.toBe('iron:mine');
    expect(choose({ ...morning, inventory: { ...bag, 'minecraft:iron_ingot': 1 } }).call.args).toMatchObject({ count: 1 });
    // A full larder led her to leave all the ears standing for 42 days.
    memory.pantry = { at: memory.home.chest!, bread: 12 };
    memory.farm!.lastHarvest = 1;
    memory.farm!.compostDay = obs.time.day;
    memory.farm!.checkedTick = obs.time.tick - 100;
    memory.farm!.growth = { age: 63, advancedAt: 1 };
    const surplus = { ...morning, freeSlots: 8, inventory: { ...bag, 'minecraft:wheat': 26, 'minecraft:wheat_seeds': 291 } };
    expect(choose(surplus).key).toBe('iron:mine');
    memory.farm!.growth.age--;
    expect(choose(surplus).key).not.toBe('iron:mine');
    memory.farm!.growth.age++;
    memory.farm!.checkedTick -= 24_000;
    expect(choose(surplus).key).not.toBe('iron:mine');
    memory.farm!.lastHarvest = 4;
    memory.ironSearchDay = 4;
    expect(mine().key).not.toBe('iron:mine');
    const smelt = choose({ ...morning, inventory: { ...bag, 'minecraft:raw_iron': 8, 'minecraft:iron_ingot': 1 } });
    expect(smelt).toMatchObject({ key: 'iron:smelt', call: { skill: 'smelt', args: { items: ['minecraft:raw_iron'], count: 1 } } });
    delete memory.ironSearchDay;
    memory.farm!.growing = 3;
    expect(mine().key).not.toBe('iron:mine');
    memory.farm!.growing = 10;
    memory.pastures = { ...search, day: 5, legs: 1, trail: [[0, 64, 2]] };
    expect(mine().key).not.toBe('iron:mine');
  });

  it('chooses shears only around available sheep and uses string first', () => {
    const { obs, choose } = household();
    const fibres = { ...empty, sheep: true };
    const inventory = { ...obs.inventory, 'minecraft:iron_ingot': 2 };
    expect(choose({ inventory, fibres }).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:shears' } });
    expect(choose({ inventory }).call.args?.item).not.toBe('minecraft:shears');
    expect(choose({ inventory: { ...inventory, 'minecraft:shears': 1 }, fibres }).call.skill).toBe('shear');
    expect(choose({ inventory: { ...inventory, 'minecraft:string': 4 }, fibres }).call.args?.item).toBe('minecraft:white_wool');
  });

  it('keeps real searches bounded, deduplicated and expiring, without calling a cave or a flock empty', () => {
    const { memory, obs } = household();
    notePasture(memory, { ...obs, sky: false });
    notePasture(memory, { ...obs, fibres: { ...empty, sheep: true } });
    expect(memory.pastures).toBeUndefined();
    for (let i = 0; i < 75; i++) notePasture(memory, { ...obs, at: [48 * i, 64, 2] });
    notePasture(memory, { ...obs, at: [48 * 74, 64, 8] });
    expect(memory.map).toHaveLength(75);
    expect(memory.map?.[0]?.at[0]).toBe(0);
    const restored = lifeMemorySchema.parse(JSON.parse(JSON.stringify(memory)));
    notePasture(restored, { ...obs, time: { ...obs.time, tick: obs.time.tick + 9 * 24_000 } });
    expect(restored.map?.filter(p => p.tick > obs.time.tick)).toHaveLength(1);
  });

  it('uses surveyed grass before another blind sheep or spider task, and stops when an animal is actually seen', () => {
    const { memory, obs, choose } = household();
    expect(choose().call).toMatchObject({ skill: 'explore', args: { seekPasture: true } });
    expect(choose({ fibres: { ...empty, loose: true } }).call).toMatchObject({ skill: 'collect', args: { fibres: true } });
    expect(choose({ fibres: { ...empty, sheep: true } }).key).toBe('hunt:sheep');
    expect(choose({ fibres: { ...empty, spider: true } }).key).toBe('hunt:spider');
    expect(choose({ health: 12, fibres: { ...empty, spider: true } }).call.skill).not.toBe('hunt');
    expect(choose({ inventory: { ...obs.inventory, 'minecraft:string': 4 } }).call.args?.item).toBe('minecraft:white_wool');
    memory.sightings = [{ type: 'minecraft:sheep', at: [60, 65, 15], count: 2, tick: 96_100 }];
    expect(choose().key).toBe('goto:sighting:minecraft:sheep');
  });

  it('steers away from searched terrain and only extends a daylight outing with a return allowance', () => {
    const { obs, memory, choose } = household();
    expect(woolRange(obs, memory)).toBe(160);
    for (let i = 0; i < 8; i++) notePasture(memory, { ...obs, at: [0, 64, 2 + 48 * i] });
    expect(woolRange(obs, memory)).toBe(384);
    const course = pastureCourse(obs.at!, obs.at!, 0, obs, memory);
    expect(course.yaw).not.toBe(0);
    expect(course.distance).toBe(96);
    expect(woolRange({ ...obs, health: 11 }, memory)).toBe(160);
    expect(woolRange({ ...obs, inventory: {} }, memory)).toBe(160);
    expect(canSearchPasture({ ...obs, time: { ...obs.time, timeOfDay: 8500 } }, memory)).toBe(false);
    expect(choose({ at: [220, 68, 16] }).call.args?.seekPasture).toBe(true);
    memory.pastures!.legs = 6;
    expect(choose({ at: [220, 68, 16] }).key).toBe('go_home');
    expect(choose().call.args?.seekPasture).toBeUndefined();
  });

  it('can still look for wool and return to the hut while the camp bed remains available', () => {
    const { obs, memory, choose } = household();
    const camp: Pos = [33, 70, 15];
    obs.bed = memory.home.bed = camp;
    memory.home.campBed = true;
    for (let i = 0; i < 8; i++) notePasture(memory, { ...obs, at: [0, 64, 2 + 48 * i] });
    expect(woolRange(obs, memory)).toBe(384);
    expect(choose().call.args?.seekPasture).toBe(true);
    expect(choose({ at: memory.home.inside, sky: false, time: { ...obs.time, timeOfDay: 14000 } }).call.skill).toBe('rest');
    expect(choose({ fibres: undefined }).call.skill).not.toBe('hunt');
    memory.pastures!.trail = [memory.home.inside!];
    memory.pastures!.returning = true;
    expect(pastureReturn(memory, { ...obs, at: [72, 64, 2] }, () => false)).toMatchObject({ at: memory.home.inside });
    delete memory.home.campBed;
    expect(choose().call.args?.seekPasture).toBeUndefined();
    expect(pastureReturn(memory, { ...obs, at: [72, 64, 2] }, () => false)).toBeNull();
  });

  it('remembers completed outward searches across restarts and changes course on a barren plain', () => {
    const { obs, memory } = household();
    const home = memory.home.inside!;
    obs.dimension = 'minecraft:overworld';
    obs.threats = [];
    obs.inventory!['minecraft:bread'] = 5;
    memory.farm!.growing = 8;
    for (let i = 0; i < 2; i++) {
      const here = (step: number): Observation => ({ ...obs, at: [home[0] + (i ? step : 0), 64, home[2] + (i ? 0 : step)],
        time: { ...obs.time, tick: obs.time.tick + step * 8 } });
      for (let step = 0; step <= 288; step += 96) {
        startPastureLeg(memory, here(step));
        notePasture(memory, here(step + 48));
        if (step < 288) notePasture(memory, here(step + 96));
      }
      memory.pastures!.returning = true;
      finishPastureTrip(memory, here(180));
      expect(memory.pastures!.outings?.length ?? 0).toBe(i);
      finishPastureTrip(memory, { ...obs, time: { ...obs.time, timeOfDay: 8900, tick: obs.time.tick + 6900 } });
      expect(memory.pastures?.outings?.at(-1)?.at).toEqual(here(336).at);
      obs.time.day++;
      obs.time.tick += 24_000;
      memory.farm!.lastHarvest = obs.time.day - 1;
    }
    const restored = lifeMemorySchema.parse(memory);
    expect(restored.pastures?.outings).toHaveLength(2);
    expect(woolRange(obs, restored)).toBe(480);
    expect(woolRange({ ...obs, food: 14 }, restored)).toBe(384);
    expect(woolRange({ ...obs, time: { ...obs.time, raining: true } }, restored)).toBe(384);
    expect(woolRange({ ...obs, inventory: { 'minecraft:bread': 3 } }, restored)).toBe(384);
    expect(woolRange({ ...obs, threats: [{ type: 'minecraft:creeper', distance: 12 }] }, restored)).toBe(384);
    const ripe = lifeMemorySchema.parse(restored);
    Object.assign(ripe.farm!, { lastHarvest: 1, growing: 16, tendedDay: obs.time.day, checkedTick: obs.time.tick - 800,
      growth: { age: 112, advancedAt: 1 } });
    const reserve = { ...obs, inventory: { ...obs.inventory, 'minecraft:wheat': 26, 'minecraft:wheat_seeds': 291 } };
    expect(woolRange(reserve, ripe)).toBe(480);
    expect(woolRange(obs, ripe)).toBe(384);
    ripe.farm!.growth!.age = 111;
    expect(woolRange(reserve, ripe)).toBe(384);
    restored.farm!.growing = 2;
    expect(woolRange(obs, restored)).toBe(384);
    restored.farm!.growing = 8;
    const last = restored.pastures!.outings!.at(-1)!;
    last.safe = false;
    expect(woolRange(obs, restored)).toBe(384);
    last.safe = true;
    restored.deaths.push({ day: last.day, realAt: 'today', cause: 'fall', attacker: null, at: home });
    expect(woolRange(obs, restored)).toBe(384);
    restored.deaths.pop();
    // The detailed scans expire before her memory of the long outings.
    const later = { ...obs, time: { ...obs.time, tick: obs.time.tick + 9 * 24_000, day: 16 } };
    expect(woolRange(later, restored)).toBe(160);
    const yaw = pastureCourse(home, home, 0, later, restored).yaw;
    expect(yaw).toBeGreaterThanOrEqual(60);
    expect(yaw).toBeLessThanOrEqual(210);
    const far: Pos = [0, 64, 386];
    startPastureLeg(restored, obs);
    expect(pastureReturn(restored, { ...obs, at: far, time: { ...obs.time, timeOfDay: 3400 } }, () => false)).toBeNull();
    expect(pastureReturn(restored, { ...obs, at: far, time: { ...obs.time, timeOfDay: 5200 } }, () => false)).not.toBeNull();
    expect(pastureReturn(restored, { ...obs, at: far, health: 14 }, () => false)).not.toBeNull();
  });
});
