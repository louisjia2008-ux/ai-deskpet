// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { focusKeys, freshMemory, lifeMemorySchema } from '../../memory';
import type { BrainInput } from '../common';
import { context } from '../context';
import { consult, menu, morning } from './direction';
import { IRON_GEAR } from './gear';
import { ledger, lineOf } from './ledger';
import { methods } from './methods';
import { plan } from './planner';
import { veto } from './shield';

function home(): BrainInput {
  const memory = freshMemory('private-world');
  memory.home = { ...memory.home, builtAt: 'today', inside: [0, 64, 0], origin: [0, 63, 0], facing: 'north',
    chest: [1, 64, 2], craftingTable: [1, 64, 1], furnace: [1, 64, 0], bed: [-1, 64, 0] };
  memory.farm = { centre: [6, 63, 4], growing: 12, tendedDay: 2, lastHarvest: 1 };
  Object.assign(memory.stats, { nights: 2, harvests: 1 });
  return { memory, now: 500, request: null, ownerFresh: false, obs: {
    present: true, health: 20, food: 20, at: [0, 64, 0], bed: [-1, 64, 0], penCapacity: 10,
    freeSlots: 16, threats: [], inventory: { 'minecraft:bread': 9, 'minecraft:stone_sword': 1, 'minecraft:stone_pickaxe': 1,
      'minecraft:oak_log': 24, 'minecraft:stick': 8, 'minecraft:iron_ingot': 5, 'minecraft:wheat_seeds': 10,
      'minecraft:stone_hoe': 1, 'minecraft:oak_fence': 17, 'minecraft:oak_fence_gate': 1 },
    time: { tick: 1200, day: 2, timeOfDay: 1200, raining: false, thundering: false },
  } };
}

test('only offers the longer return to a well supplied morning scout, even with an animal focus', () => {
  const i = home();
  i.memory.farm!.growing = 20;
  i.obs.pen = { gate: [10, 64, 0], inward: 'east', closed: true, missing: 0, gateMissing: false, herds: [] };
  i.obs.at = [52, 64, 0];
  i.obs.sightings = [{ type: 'minecraft:chicken', at: [97, 64, 0], count: 2 }];
  expect(morning(i)?.unlocked.find(o => o.key === 'animals')?.skills).toEqual(['lure']);
  i.memory.focus = { key: 'animals', day: i.obs.time.day, why: '圈里还缺鸡' };
  const lure = () => {
    const c = context(i);
    return ledger(c).filter(n => n.id === 'lure').flatMap(n => methods(c, n))
      .filter(m => m.action.call.skill === 'lure' && !veto(c, m.action));
  };
  expect(lure()).toHaveLength(1);
  i.obs.time.raining = true;
  expect(lure()).toHaveLength(0);
  i.obs.time.raining = false;
  i.obs.food = 15;
  expect(lure()).toHaveLength(0);
  i.obs.food = 20;
  i.obs.time.timeOfDay = 6000;
  expect(lure()).toHaveLength(0);
  i.obs.time.timeOfDay = 1200;
  i.obs.sightings[0]!.at = [106, 64, 0];
  expect(lure()).toHaveLength(0);
});

test('rotates across the four feasible lines, once each morning, across restarts', () => {
  const input = home();
  for (const expected of [...focusKeys, focusKeys[0]]) {
    const snapshot = structuredClone(input);
    const result = morning(input)!;
    expect(input).toEqual(snapshot);
    expect(result.unlocked.map(o => o.key)).toEqual(focusKeys);
    expect(menu[result.focus.key]).toBeTruthy();
    expect(result.focus.key).toBe(expected);
    input.memory.focus = result.focus;
    input.memory = lifeMemorySchema.parse(JSON.parse(JSON.stringify(input.memory)));
    expect(morning(input)).toBeUndefined();
    input.obs.time.day++;
    input.memory.farm!.tendedDay++;
  }
});

test('skips missing methods, a blocked site, daytime hazards and the owner, and ignores a corrupted old choice', () => {
  const i = home();
  i.memory.blocked.build_pen = { until: i.now + 500, count: 1 };
  i.memory.blocked.renovate = { until: i.now + 500, count: 1 };
  expect(morning(i)?.focus.key).toBe('expand');
  i.memory.farm!.growing = 20;
  expect(morning(i)?.focus.key).toBe('gear');
  i.obs.time.thundering = true;
  delete i.obs.inventory!['minecraft:iron_ingot'];
  expect(morning(i)).toBeNull();
  i.obs.time.thundering = false;
  i.ownerFresh = true;
  expect(morning(i)).toBeUndefined();
  i.ownerFresh = false;
  i.obs.time.timeOfDay = 6800;
  expect(morning(i)).toBeUndefined();
  const restored = lifeMemorySchema.parse({ ...i.memory, focus: { key: 'unsafe', day: 2 } });
  expect(restored.focus).toBeUndefined();
  expect(restored.home).toEqual(i.memory.home);
});

test('bounds the multiplier, never boosts survival, the shield, a hopper or yesterday’s work', () => {
  const i = home();
  delete i.obs.inventory!['minecraft:stone_pickaxe'];
  i.obs.inventory!['minecraft:bread'] = 1;
  const base = context(i), needs = ledger(base);
  const pen = methods(base, needs.find(n => n.id === 'pen')!)[0]!;
  for (const key of focusKeys) {
    i.memory.focus = { day: 2, key, why: '多做些准备' };
    const current = context(i);
    const after = ledger(current);
    expect(after).toEqual(needs.map(n => lineOf(n, base) === key ? { ...n, urgency: n.urgency * 1.5 } : n));
    expect(after.every(n => n.urgency <= 1.5)).toBe(true);
    expect(veto(current, pen.action)).toBeNull();
    expect(plan(current)?.call.skill).not.toBe('build_pen');
    i.obs.time.thundering = true;
    expect(veto(context(i), pen.action)).toBeTruthy();
    i.obs.time.thundering = false;
  }
  i.memory.focus = { day: 1, key: 'animals', why: '去养羊' };
  expect(ledger(context(i))).toEqual(needs);
  for (const part of IRON_GEAR) i.obs.inventory![part.id] = 1;
  i.memory.focus = { day: 2, key: 'gear', why: '做铁装备' };
  const hopper = ledger(context(i)).find(n => n.id === 'iron')!;
  expect(hopper.why).toContain('漏斗');
  expect(lineOf(hopper, context(i))).toBeUndefined();
});

test('the optional boundary exposes a filtered digest, no raw conversation, commands, coordinates or world identity', async () => {
  const data = morning(home())!;
  const choose = vi.fn<(input: unknown) => Promise<unknown>>().mockResolvedValue({ key: 'gear', why: '身上缺护甲。' });
  expect(await consult(data, [], { enabled: false, choose })).toEqual(data.focus);
  expect(choose).not.toHaveBeenCalled();
  const picked = await consult(data, ['她说：保密', '收了 8 株庄稼', '玩家名字', '圈里有了幼崽'], { enabled: true, choose });
  expect(picked).toEqual({ day: 2, key: 'gear', why: '身上缺护甲。' });
  const payload = choose.mock.calls[0]![0] as Record<string, unknown>;
  expect(Object.keys(payload).sort()).toEqual(['ledger', 'recent', 'unlocked']);
  expect(payload.recent).toEqual(['收了 8 株庄稼', '圈里有了幼崽']);
  expect(JSON.stringify(payload)).not.toMatch(/private-world|保密|玩家名字|"args"|"at"|"inventory"/u);
});

test('rejects commands, bad reasons, unavailable options, network errors and attempted menu changes', async () => {
  const i = home();
  i.memory.farm!.growing = 20;
  const data = morning(i)!;
  for (const answer of [
    { key: 'expand', why: '扩田' }, { key: 'teleport', why: '搬家' }, { key: 'gear', why: '   ' },
    { key: 'gear', why: '去采铁。再去伐木。' }, { key: 'gear', why: '拿铁', call: { skill: 'mine' } },
  ]) expect(await consult(data, [], { enabled: true, choose: async () => answer })).toBe(data.focus);
  expect(await consult(data, [], { enabled: true, choose: async () => { throw new Error('offline'); } })).toBe(data.focus);
  const answer = await consult(data, [], { enabled: true, choose: async digest => {
    digest.unlocked.push({ key: 'expand', name: '扩种麦田', skills: ['farm'] });
    return { key: 'expand', why: '想种田' };
  } });
  expect(answer).toBe(data.focus);
});
