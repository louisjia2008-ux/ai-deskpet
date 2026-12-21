// @vitest-environment node
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { freshMemory } from '../../memory';
import { call, NIGHT_END, NIGHT_START, type BrainInput, type Intention } from '../common';
import { context } from '../context';
import { estimate, trip } from './estimate';
import { ledger } from './ledger';
import { P } from './priors';
import { veto } from './shield';

// First observation of a recorded baseline run, with the world identifier replaced.
// Hold all other fields fixed when probing each safety boundary.
function recorded(): BrainInput {
  const memory = freshMemory('world');
  memory.pastures = { day: 1, legs: 0, empty: [{ at: [-10, 116, -1], tick: 4 }] };
  memory.sightings = [{ type: 'minecraft:pig', at: [-45, 82, 30], count: 2, tick: 5 }];
  return { memory, now: 1_797_289_675_259, request: null, ownerFresh: false, recentHurt: null, doorWatch: null, obs: {
    present: true, wanted: true, nameTaken: false, time: { tick: 5, day: 1, timeOfDay: 5, raining: false, thundering: false },
    alive: true, at: [-10, 116, -1], dimension: 'minecraft:overworld', health: 20, food: 20, saturation: 5,
    air: 300, sleeping: false, inWater: false, afloat: false, light: 15, sky: true, surface: true,
    inventory: {}, freeSlots: 36, pickUses: 0, stoneUses: 0, wornPicks: 0, threats: [],
    sightings: [{ type: 'minecraft:pig', at: [-45, 82, 30], count: 2 }],
    forage: { seeds: true, grass: [-10, 116, -2] }, fibres: { sheep: false, spider: false, loose: false },
    plan: null, planMissing: {},
  } };
}
function scout(distance = 96): Intention {
  return call('explore', 'explore', { skill: 'explore', args: { yaw: 0, distance, seekPasture: true } }, '去草地找羊', '缺羊毛', 30);
}

test('night excludes an outdoor step even under tree cover', () => {
  const input = recorded();
  input.obs.sky = false;
  input.obs.time.timeOfDay = 15_000;
  expect(veto(context(input), scout(8))).toBe('夜里不外出');
});
test('thunder excludes even a short outing, without blocking indoor crafting', () => {
  const input = recorded();
  input.obs.time.thundering = true;
  expect(veto(context(input), scout(8))).toBe('打雷不外出');
  input.memory.home.inside = input.obs.at!;
  input.memory.home.builtAt = 'today';
  const action = call('tools', 'craft', { skill: 'craft', args: { stationary: true } }, '做木板', '缺木材', 30);
  expect(veto(context(input), action)).toBeNull();
});
test('requires the full work, return walk and delay allowance, including when starting far from home', () => {
  const input = recorded();
  input.memory.home.inside = [-10, 116, -201];
  const route = trip(context(input), scout());
  expect(route).toMatchObject({ outward: 96, back: 296 });
  input.obs.time.timeOfDay += route.daylight - route.budget - P.margin;
  expect(veto(context(input), scout())).toBeNull();
  input.obs.time.timeOfDay++;
  expect(veto(context(input), scout())).toBe('来不及安全回家');
});
test('budgets a trip to a far river bank for the bucket, but keeps the farm search at its old reach', () => {
  const input = recorded();
  input.memory.home.inside = input.obs.at!;
  const bucket = call('tools', 'fill_bucket', { skill: 'fill_bucket', args: { radius: 24, findShore: true } }, '去水边装一桶水', '缺水桶', 30);
  const farm = call('farm', 'farm:new', { skill: 'farm', args: { radius: 6, till: 8, findShore: true } }, '开地', '缺食物', 30);
  expect(trip(context(input), bucket)).toMatchObject({ outward: P.bank, back: P.bank });
  expect(trip(context(input), farm)).toMatchObject({ outward: P.shore, back: P.shore });
  const route = trip(context(input), bucket);
  input.obs.time.timeOfDay += route.daylight - route.budget - P.margin + 1;
  expect(veto(context(input), bucket)).toBe('来不及安全回家');
});
test('low health vetoes a long walk but permits a short one', () => {
  const input = recorded();
  input.obs.health = P.health - 1;
  expect(veto(context(input), scout())).toBe('受伤不远行');
  expect(veto(context(input), scout(8))).toBeNull();
});
test('hunger vetoes long walks even when carrying food', () => {
  const input = recorded();
  input.obs.food = P.hunger - 1;
  input.obs.inventory = { 'minecraft:bread': 6 };
  expect(veto(context(input), scout())).toBe('饥饿不远行');
});
test('checks actual and projected destinations against enemies and recent patrols', () => {
  const input = recorded();
  input.obs.threats = [{ type: 'minecraft:zombie', distance: 94, at: [-10, 116, 93] }];
  expect(veto(context(input), scout())).toBe('目标附近有危险');
  const target = call('visit', 'visit:0', { skill: 'go_to', args: { x: -10, y: 116, z: 92 } }, '去看看', '发现新地方', 24);
  expect(veto(context(input), target)).toBe('目标附近有危险');
  input.obs.threats = [];
  input.memory.pastures!.hazards = [{ tick: 4, at: [-10, 116, 93] }];
  expect(veto(context(input), target)).toBe('目标附近有危险');
  input.obs.time.tick += P.hazardAge;
  expect(veto(context(input), target)).toBeNull();
});

test('charges a shift for both sides of the saved stairway and stops before a known hazard on it', () => {
  const input = recorded();
  const [x, y, z] = input.obs.at!;
  const trail = Array.from({ length: 20 }, (_, i) => [x + i, y - i, z]);
  const shift = (fork?: number) => call('tools', 'iron:shift',
    { skill: 'prospect_iron', args: { x, y, z, trail, fork } }, '下矿', '缺铁', 48);
  const c = context(input);
  const full = trip(c, shift()), branch = trip(c, shift(6));
  expect(full.outward).toBeCloseTo(19 * Math.SQRT2);
  expect(full.back).toBeCloseTo(full.outward);
  expect(branch.outward).toBeCloseTo(6 * Math.SQRT2);
  expect(branch.budget).toBeLessThan(full.budget);
  input.obs.threats = [{ type: 'minecraft:zombie', at: [x + 18, y - 18, z], distance: 25 }];
  expect(veto(c, shift())).toBe('目标附近有危险');
  expect(veto(c, shift(6))).toBeNull();
  input.obs.threats = [{ type: 'minecraft:zombie', distance: 2 }];
  expect(veto(c, scout(6))).toBe('目标附近有危险');
  expect(veto(c, scout(64))).toBeNull();
});

function price(input: BrainInput, action = scout()) {
  const c = context(input);
  const need = ledger(c).find(n => n.id === 'bed')!;
  return estimate(c, { need, action, trip: trip(c, action), units: 1, materials: { wool: 3 } });
}
test('a first long walk for missing wool can beat staying home, even with a failed nearby search', () => {
  const input = recorded();
  input.memory.home.inside = input.obs.at!;
  input.memory.home.builtAt = 'today';
  input.obs.inventory = { 'minecraft:bread': 4, 'minecraft:stone_sword': 1 };
  input.memory.blocked['hunt:sheep'] = { count: 3, until: input.now + 1000 };
  expect(veto(context(input), scout())).toBeNull();
  expect(price(input).utility).toBeGreaterThan(0);
  expect(price(input).ticks).toBeGreaterThan(price(input, scout(32)).ticks);
  const base = price(input);
  input.memory.blocked.explore = { count: 2, until: input.now - 1 };
  expect(price(input).p).toBeLessThan(base.p);
  input.memory.blocked.explore.until = input.now + 1;
  expect(price(input).p).toBe(0);
  input.now += P.recent + 2;
  expect(price(input)).toEqual(base);
});
test('rain, exposure, low reserves and nearby threats change costs without changing success history', () => {
  const input = recorded();
  input.obs.inventory = { 'minecraft:bread': 2, 'minecraft:stone_sword': 1 };
  const a = price(input);
  input.obs.time.raining = true;
  expect(price(input).ticks).toBeGreaterThan(a.ticks);
  expect(price(input).risk).toBeGreaterThan(a.risk);
  input.obs.time.raining = false;
  for (const changed of [{ health: 15 }, { food: 16 }, { inventory: { 'minecraft:bread': 2 } },
    { inventory: { 'minecraft:stone_sword': 1 } }, { threats: [{ type: 'minecraft:zombie', distance: 25 }] }]) {
    const other = price({ ...input, obs: { ...input.obs, ...changed } });
    expect(other.risk).toBeGreaterThan(a.risk);
    expect(other.p).toBe(a.p);
  }
});

const dir = process.env.DESKPET_REPLAY_DIR;
const walk = call('explore', 'explore', { skill: 'explore', args: { yaw: 0, distance: 64, seekPasture: true } },
  '去找羊', '家里还没有床', 30);
const cases: [string, (input: BrainInput) => Intention | null][] = [
  ['夜里不外出', ({ obs: o }) => o.time.timeOfDay >= NIGHT_START && o.time.timeOfDay < NIGHT_END ? walk : null],
  ['打雷不外出', ({ obs: o }) => o.time.thundering && o.time.timeOfDay < NIGHT_START ? walk : null],
  ['来不及安全回家', ({ obs: o }) => !o.time.thundering && o.time.timeOfDay >= 11_500 && o.time.timeOfDay < NIGHT_START ? walk : null],
  ['受伤不远行', input => (input.obs.health ?? 20) < P.health ? daylight(input, walk) : null],
  ['饥饿不远行', input => (input.obs.food ?? 20) < P.hunger && (input.obs.health ?? 0) >= P.health ? daylight(input, walk) : null],
  ['目标附近有危险', input => {
    const { obs } = input;
    const enemy = obs.threats?.find(m => m.at && (!m.hidden || m.targeting));
    if (!enemy?.at || (obs.health ?? 0) < P.health || (obs.food ?? 0) < P.hunger) return null;
    const [x, y, z] = enemy.at;
    return daylight(input, call('visit', 'visit:0', { skill: 'go_to', args: { x, y, z, reach: 8 } }, '去看看', '发现新地方', 24));
  }],
];

// Isolate health, hunger and threat checks from higher-precedence weather and daylight rules.
function daylight(input: BrainInput, action: Intention) {
  const c = context(input);
  const route = trip(c, action);
  return !c.night && !c.obs.time.thundering && route.daylight >= route.budget + P.margin ? action : null;
}

function witnesses(root: string) {
  const examples = new Map<string, { line: string; action: Intention }>();
  let control: string | null = null, lowest = Infinity, hungry = 0;
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('decisions.jsonl')).sort();
  for (const file of files) {
    for (const line of readFileSync(join(root, file), 'utf8').trim().split('\n')) {
      const input: BrainInput = JSON.parse(line);
      const { obs, memory } = input;
      if (obs.food !== undefined && obs.food < P.hunger) hungry++;
      if (obs.food !== undefined && obs.food >= P.hunger && obs.food < lowest && (obs.health ?? 0) >= P.health
          && !obs.threats?.length && !memory.pastures?.hazards?.length && !memory.deaths.length && daylight(input, walk)) {
        control = line;
        lowest = obs.food;
      }
      for (const [reason, candidate] of cases) {
        if (examples.has(reason)) continue;
        const action = candidate(input);
        if (action) examples.set(reason, { line, action });
      }
    }
  }
  return { examples, control, hungry };
}

if (dir) {
  const { examples, control, hungry } = witnesses(dir);
  test.skipIf(!control)('原始观察允许远行，单独降低饱食时否决', () => {
    const input: BrainInput = JSON.parse(control!);
    const digest = createHash('sha256').update(control!).digest('hex');
    expect(veto(context(input), walk)).toBeNull();
    expect(veto(context({ ...input, obs: { ...input.obs, food: P.hunger } }), walk)).toBeNull();
    const changed = { ...input, obs: { ...input.obs, food: P.hunger - 1 } };
    expect(veto(context(changed), walk)).toBe('饥饿不远行');
    expect(input).toEqual(JSON.parse(control!));
    process.stdout.write(`原始饱食低于 ${P.hunger} 的输入共 ${hungry} 条，单变量对照 ${input.obs.food} → ${P.hunger} → ${changed.obs.food} · 输入 SHA-256 ${digest}\n`);
  });
  for (const [reason] of cases) {
    test.skipIf(!examples.has(reason))(`原始观察 · ${reason}`, () => {
      const { line, action } = examples.get(reason)!;
      const digest = createHash('sha256').update(line).digest('hex');
      const input: BrainInput = JSON.parse(line);
      expect(veto(context(input), action)).toBe(reason);
      expect(input).toEqual(JSON.parse(line));
      process.stdout.write(`已核验 ${reason} · 输入 SHA-256 ${digest}\n`);
    });
  }
}
