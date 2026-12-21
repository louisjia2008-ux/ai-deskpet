// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { armourPoints, dangerOf, dangerStep, recoveryStep, strengthOf, weaponPower } from './safety';
import type { SafetyInput } from './safety';
import { freshMemory } from './memory';
import type { LifeMemory } from './memory';
import type { Observation } from './protocol';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const obs = (over: Partial<Observation> = {}): Observation => ({
  present: true, alive: true, time: { tick: 1000, day: 3, timeOfDay: 3000, raining: false, thundering: false },
  at: [0, 64, 0], dimension: 'minecraft:overworld', health: 20, food: 20, sky: true, inventory: {}, freeSlots: 30, threats: [], ...over,
});
const input = (o: Partial<Observation>, extra: Partial<SafetyInput> = {}, memory: LifeMemory = freshMemory('w')): SafetyInput => ({
  obs: obs(o), memory, now: NOW, isBlocked: () => false, refuge: null, home: null, indoors: false, night: false, ...extra,
});
const sword = { 'minecraft:stone_sword': 1 };
const zombie = (distance = 5) => ({ type: 'minecraft:zombie', distance });
const skeleton = (distance = 5) => ({ type: 'minecraft:skeleton', distance });

describe('odds', () => {
  it('with a shield she closes on a lone archer she would run from without one', () => {
    const wood = { 'minecraft:wooden_sword': 1 };
    const archer = input({ health: 14, inventory: wood, threats: [{ ...skeleton(6), targeting: true }] });
    expect(dangerStep(archer)?.call.skill).toBe('flee');
    archer.obs.inventory = { ...wood, 'minecraft:shield': 1 };
    expect(dangerStep(archer)?.call.skill).toBe('fight');
    // The shield only counts against archers: with a zombie as well she still gets away.
    archer.obs.threats!.push(zombie(4));
    expect(dangerStep(archer)?.call.skill).toBe('flee');
  });
  it('counts armour as the health it is worth', () => {
    const iron = { 'minecraft:iron_helmet': 1, 'minecraft:iron_chestplate': 1, 'minecraft:iron_leggings': 1, 'minecraft:iron_boots': 1 };
    expect(armourPoints(iron)).toBe(15);
    expect(armourPoints({ ...iron, 'minecraft:leather_chestplate': 1, 'minecraft:diamond_boots': 1 })).toBe(16);
    expect(strengthOf({ ...sword, ...iron }, 20)).toBeCloseTo(strengthOf(sword, 20) / 0.4);
    expect(strengthOf(sword, 20)).toBe(weaponPower(sword) * 2);
  });

  it('makes a last stand instead of waiting under fire once every escape has failed', () => {
    const cornered = input({ health: 1, food: 20, sky: false, inventory: { 'minecraft:iron_sword': 1, 'minecraft:shield': 1 },
      threats: [{ ...skeleton(3.4), targeting: true }] }, { isBlocked: key => key.startsWith('flee') || key === 'dig_in' });
    expect(dangerStep(cornered)).toMatchObject({ key: 'fight:last', call: { skill: 'fight', args: { giveUp: 0 } } });
    cornered.obs.threats!.push({ type: 'minecraft:creeper', distance: 5, targeting: true });
    expect(dangerStep(cornered)?.key).not.toBe('fight:last');
    cornered.obs.threats!.pop();
    cornered.obs.inventory = {};
    expect(dangerStep(cornered)?.call.skill).toBe('rest');
  });

  it('does not flee back to a hidden creeper inside the snow hut, even with a bed', () => {
    const memory = freshMemory('snow');
    memory.home.inside = [-285, 68, -15];
    memory.home.door = [-287, 68, -15];
    memory.home.builtAt = new Date(NOW - 60_000).toISOString();
    const situation = input({ at: [-281, 68, -11], health: 20, food: 16,
      threats: [{ type: 'minecraft:creeper', hidden: true, targeting: false, distance: 6.2, at: [-286, 68, -15] }] },
    { refuge: memory.home.inside, home: [-285, 68, -14] }, memory);
    expect(dangerStep(situation)?.key).toBe('flee:local');
    expect(dangerStep(situation)?.call.args).toEqual({});
    expect(dangerStep({ ...situation, refuge: situation.home })?.call.args).toEqual({});
    situation.obs.threats![0]!.distance = 12;
    situation.obs.at = [-274, 68, -15];
    expect(dangerStep({ ...situation, night: true })?.call.skill).toBe('dig_in');
    expect(dangerStep(situation)?.call).toEqual({ skill: 'explore', args: { yaw: 270, distance: 40 } });
    situation.obs.food = 12;
    situation.obs.inventory = { 'minecraft:bread': 1 };
    expect(dangerStep(situation)?.call.skill).toBe('eat');
    situation.obs.threats![0]!.at = [-286, 58, -15];
    expect(dangerStep(situation)).toBeNull();
  });

  it('does not treat the floor of a cave below a safe hut as its living space', () => {
    const memory = freshMemory('hill');
    memory.home.inside = [4, 71, 6];
    memory.home.builtAt = new Date(NOW).toISOString();
    const situation = input({ at: [10, 71, 6], threats: [
      { type: 'minecraft:creeper', hidden: true, distance: 6.8, at: [5, 67, 6] },
    ] }, { refuge: memory.home.inside }, memory);
    expect(dangerStep(situation)?.call.args).toEqual({ x: 4, y: 71, z: 6, inside: true });
  });

  it('keeps the high ground instead of chasing a mob six blocks down a dark slope (575133519)', () => {
    const valley = input({ sky: false, at: [-469, 125, -139], health: 16, inventory: sword,
      threats: [{ ...zombie(7.4), at: [-465, 119, -140], targeting: true },
        { type: 'minecraft:creeper', at: [-483, 121, -133], distance: 15.7, hidden: true }] },
    { home: [-415, 90, -111], refuge: [-415, 90, -111] });
    expect(dangerStep(valley)).toMatchObject({ call: { skill: 'flee', args: {} } });
    expect(dangerStep({ ...valley, isBlocked: () => true })?.call.skill).toBe('rest');
    valley.obs.threats![0]!.hidden = true;
    expect(dangerStep(valley)?.activity).toBe('flee');
    valley.obs.threats!.push({ ...zombie(2), at: [-468, 125, -139], targeting: true });
    expect(dangerStep({ ...valley, isBlocked: key => key.startsWith('flee') })?.call.skill).toBe('fight');
    valley.obs.threats!.shift();
    expect(dangerStep(valley)?.activity).toBe('fight');
  });

  it('gets out of the water and turns away from a group near a cliff (124435425)', () => {
    const river = input({ sky: false, afloat: true, inWater: true, health: 13.5, food: 17, inventory: sword,
      at: [-143, 60, -113], threats: [{ type: 'minecraft:drowned', distance: 6.6, targeting: true }] },
    { refuge: [-117, 71, -58] });
    expect(dangerStep(river)).toMatchObject({ key: 'flee:local', call: { skill: 'flee', args: {} } });
    expect(dangerStep({ ...river, isBlocked: k => k === 'flee:local' })?.key).toBe('dig_out');
    const group = input({ at: [-105, 65, -88], surface: true, inventory: sword,
      threats: [{ type: 'minecraft:pillager', distance: 7, targeting: true },
        { type: 'minecraft:pillager', distance: 14, targeting: true, hidden: true }] }, { refuge: [-117, 71, -58] });
    expect(dangerStep(group)?.key).toBe('flee');
    expect(dangerStep({ ...group, isBlocked: k => k === 'flee' })?.key).toBe('flee:local');
    expect(dangerStep({ ...group, indoors: true, obs: { ...group.obs,
      threats: group.obs.threats!.map(t => ({ ...t, hidden: true })) } })).toBeNull();
  });

  it('stays on the surface above a cave during a walk near home (1904769886)', () => {
    const situation = input({ at: [331, 67, -129], task: { taskId: 'w', skill: 'wander' }, inventory: sword,
      threats: [{ ...skeleton(6.9), hidden: true, at: [336, 63, -132] },
        { ...zombie(9.3), hidden: true, at: [338, 62, -133] },
        { type: 'minecraft:creeper', distance: 15.7, hidden: true, at: [345, 61, -133] }] },
    { refuge: [324, 67, -121] });
    expect(dangerStep(situation)?.key).toBe('flee');
    expect(dangerStep({ ...situation, isBlocked: k => k === 'flee' })?.key).toBe('flee:local');
    expect(dangerStep({ ...situation, isBlocked: () => true })?.call.skill).toBe('rest');
    const below = situation.obs.threats![0]!;
    below.terrainScreen = true;
    expect(dangerStep(situation)).toBeNull();
    below.targeting = true;
    expect(dangerStep(situation)).not.toBeNull();
    below.targeting = false;
    below.hidden = false;
    expect(dangerStep(situation)).not.toBeNull();
  });

  it('climbs out of a verified pit after restart only while the cave is screened below (753289885)', () => {
    const situation = input({ enclosedPit: true, sky: false, at: [-100, 72, -14],
      threats: [{ ...skeleton(6), hidden: true, at: [-95, 70, -10] }] });
    expect(dangerStep(situation)?.call.skill).toBe('dig_out');
    const staysAlert = () => expect(dangerStep(situation)?.call.skill).toBe('flee');
    const mob = situation.obs.threats![0]!;
    mob.at![1] = 73; staysAlert();
    mob.at![1] = 70;
    mob.hidden = false; staysAlert();
    mob.hidden = true;
    mob.targeting = true; staysAlert();
    mob.targeting = false;
    situation.obs.enclosedPit = false; staysAlert();
  });

  it('looks for a local escape while hurt on an empty stomach, even in daylight (1553755893)', () => {
    const situation = input({ health: 9.56, food: 6, task: { taskId: 't', skill: 'go_to' },
      threats: [{ type: 'minecraft:creeper', distance: 9 }] }, { isBlocked: key => key === 'flee' });
    expect(dangerStep(situation)?.key).toBe('flee:local');
    situation.obs.threats![0]!.distance = 5;
    expect(dangerStep(situation)?.key).toBe('flee:local');
  });

  it('does not leave a return path to chase an unseen skeleton into a ravine (753289885)', () => {
    const situation = input({ at: [-263, 78, 66], health: 11.5, food: 11,
      inventory: sword, task: { taskId: 't', skill: 'go_to' },
      threats: [{ ...skeleton(6), hidden: true, targeting: false, at: [-261, 74, 63] }] },
    { refuge: [-227, 86, 4] });
    expect(dangerStep(situation)?.key).toBe('flee');
  });

  it('tries open ground if her way home failed and a creeper closes in during a night shelter (738761165)', () => {
    const situation = input({ task: { taskId: 's', skill: 'dig_in' }, health: 16, threats: [
      { type: 'minecraft:creeper', distance: 7, targeting: true }, { type: 'minecraft:phantom', distance: 12 },
    ] }, { isBlocked: k => k === 'flee', night: true });
    expect(dangerStep(situation)).toMatchObject({ key: 'flee:local', call: { args: {} } });
    situation.obs.threats![0]!.distance = 5;
    expect(dangerStep(situation)?.key).toBe('flee:local');
    expect(dangerStep({ ...situation, isBlocked: k => k.startsWith('flee') })?.key).toBe('fight:creeper');
  });

  it('shelters away from a screened creeper on the approach instead of chasing it (346148959)', () => {
    const memory = freshMemory('west');
    memory.home.inside = [108, 64, -966];
    const threat = { type: 'minecraft:creeper', hidden: true, distance: 5, at: [98, 64, -968] as [number, number, number] };
    const situation = input({ at: [103, 64, -968], threats: [threat] },
      { isBlocked: key => key === 'flee', refuge: memory.home.inside }, memory);
    expect(dangerStep(situation)).toMatchObject({ key: 'door:retreat', call: { args: { x: 108, y: 64, z: -966, reach: 0 } } });
    expect(dangerStep({ ...situation, refuge: null })?.key).toBe('flee:local');
    threat.hidden = false;
    expect(dangerStep(situation)?.key).toBe('fight:creeper');
  });

  it('weighs her weapon and health against what is around', () => {
    expect(weaponPower({})).toBe(0);
    expect(weaponPower({ 'minecraft:wooden_sword': 1, 'minecraft:iron_sword': 1 })).toBe(2);
    expect(strengthOf(sword, 20)).toBe(3);
    expect(strengthOf(sword, 10)).toBe(1.5);
    expect(dangerOf([zombie(), skeleton()], freshMemory('w'))).toBe(2.5);
    expect(dangerOf([{ type: 'minecraft:creaking', distance: 3 }], freshMemory('w'))).toBe(Infinity);
    const scared = freshMemory('w'); scared.fears.skeleton = 0.8;
    expect(dangerOf([skeleton()], scared)).toBeCloseTo(1.5 * 2.6);
  });
});

describe('danger', () => {
  const cases: Array<[string, Partial<Observation>, string | null]> = [
    ['nothing around', {}, null],
    ['a zombie, sword, full health: fight', { threats: [zombie()], inventory: sword }, 'fight'],
    ['a zombie, bare-handed, full health: run', { threats: [zombie()] }, 'flee'],
    ['a skeleton, bare-handed, by day, unhurt: run (seed 33, r24)', { threats: [skeleton()] }, 'flee'],
    ['a skeleton, sword, half health: still a fair fight', { threats: [skeleton()], inventory: sword, health: 10 }, 'fight'],
    ['two skeletons, sword, half health: run', { threats: [skeleton(), skeleton(6)], inventory: sword, health: 10 }, 'flee'],
    ['two zombies, sword, full health: fight', { threats: [zombie(), zombie(6)], inventory: sword }, 'fight'],
    ['three zombies, iron sword, full health: run', { threats: [zombie(), zombie(6), zombie(7)], inventory: { 'minecraft:iron_sword': 1 } }, 'flee'],
    ['a zombie, sword, badly hurt: run', { threats: [zombie()], inventory: sword, health: 6 }, 'flee'],
    ['a creaking, diamond sword: run', { threats: [{ type: 'minecraft:creaking', distance: 3 }], inventory: { 'minecraft:diamond_sword': 1 } }, 'flee'],
    ['a creeper close: run', { threats: [{ type: 'minecraft:creeper', distance: 5 }], inventory: sword }, 'flee'],
    ['exposed during travel before it selects a target (346148959)', { threats: [{ type: 'minecraft:creeper', distance: 8.6 }] }, 'flee'],
    ['still shielded at the same distance', { threats: [{ type: 'minecraft:creeper', distance: 8.6, hidden: true }] }, null],
    ['a zombie further off: not yet', { threats: [zombie(12)], inventory: sword }, null],
    ['a creeper coming for her ten blocks off: away already (acceptance 1)', { threats: [{ type: 'minecraft:creeper', distance: 10, targeting: true }], inventory: sword }, 'flee'],
    ['a creeper ten blocks off behind a hill: not yet', { threats: [{ type: 'minecraft:creeper', distance: 10, targeting: true, hidden: true }], inventory: sword }, null],
    ['a creeper ten blocks off minding its own business: not yet', { threats: [{ type: 'minecraft:creeper', distance: 10 }], inventory: sword }, null],
    ['a creeper coming for her thirteen blocks off: not yet', { threats: [{ type: 'minecraft:creeper', distance: 13, targeting: true }], inventory: sword }, null],
    ['an enderman after her, stone sword: into the ground, running is no use (seed 20261209, r25)', { threats: [{ type: 'minecraft:enderman', distance: 3 }], inventory: sword }, 'shelter'],
    ['an enderman after her, diamond sword, full health: still no fair fight', { threats: [{ type: 'minecraft:enderman', distance: 3 }], inventory: { 'minecraft:diamond_sword': 1 } }, 'shelter'],
  ];
  for (const [name, o, activity] of cases) {
    it(name, () => { expect(dangerStep(input(o))?.activity ?? null).toBe(activity); });
  }

  it('fights when running has just failed, and digs in when it cannot fight either', () => {
    const fleeBlocked = (key: string) => key === 'flee';
    expect(dangerStep(input({ threats: [skeleton()] }, { isBlocked: fleeBlocked }))?.activity).toBe('fight');
    expect(dangerStep(input({ threats: [skeleton()] }, { isBlocked: key => key === 'flee' || key === 'fight' }))?.call.skill).toBe('dig_in');
  });

  it('ignores a monster outside the walls of her hut', () => {
    expect(dangerStep(input({ threats: [{ type: 'minecraft:zombie', distance: 4, hidden: true }] }, { indoors: true }))).toBeNull();
  });

  it('gets out of sight of a skeleton shooting from further off, by day; digs in far from home by night', () => {
    const shooting = { threats: [{ type: 'minecraft:skeleton', distance: 14, targeting: true }] };
    expect(dangerStep(input(shooting))?.activity).toBe('flee');
    expect(dangerStep(input({ ...shooting, time: { tick: 1, day: 3, timeOfDay: 15000, raining: false, thundering: false } }, { night: true }))?.call.skill).toBe('dig_in');
  });
});

describe('recovery', () => {
  it('lies low until healed when badly hurt and fed, at home or in a hole', () => {
    expect(recoveryStep(input({ health: 3, food: 18 }))).toMatchObject({ call: { skill: 'dig_in', args: { untilHealth: 14 } } });
    expect(recoveryStep(input({ health: 3, food: 18 }, { indoors: true }))).toMatchObject({ call: { skill: 'rest' } });
  });

  it('eats first when not fed enough to heal, and leaves finding food to the brain when she has none', () => {
    expect(recoveryStep(input({ health: 3, food: 15, inventory: { 'minecraft:bread': 2 } }))).toMatchObject({ call: { skill: 'eat' } });
    expect(recoveryStep(input({ health: 3, food: 15 }))).toBeNull();
  });

  it('after an arrow from out of sight, gets under cover while still hurt; a fall is no reason', () => {
    expect(recoveryStep(input({ health: 11 }, { recentHurt: { at: NOW - 5000, cause: 'arrow' } }))?.call.skill).toBe('dig_in');
    expect(recoveryStep(input({ health: 11 }, { recentHurt: { at: NOW - 60_000, cause: 'arrow' } }))).toBeNull();
    expect(recoveryStep(input({ health: 11 }, { recentHurt: { at: NOW - 5000, cause: 'fall' } }))).toBeNull();
    expect(recoveryStep(input({ health: 16 }, { recentHurt: { at: NOW - 5000, cause: 'arrow' } }))).toBeNull();
  });

  it('is fine unhurt, and leaves her asleep', () => {
    expect(recoveryStep(input({}))).toBeNull();
    expect(recoveryStep(input({ health: 3, sleeping: true }))).toBeNull();
  });
});
