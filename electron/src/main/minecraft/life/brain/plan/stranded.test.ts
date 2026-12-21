// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { freshMemory } from '../../memory';
import type { BrainInput } from '../common';
import { context } from '../context';
import { decide } from '../search';
import { plan } from './planner';

const file = process.env.DESKPET_STRANDED_RECORDING;
test.skipIf(!file)('reselects a site or searches for timber on recorded failed returns', () => {
  const lines = readFileSync(file!, 'utf8').split('\n');
  for (const [line, skill] of [[126, 'craft'], [218, 'explore']] as const) {
    const input = JSON.parse(lines[line - 1]!) as BrainInput;
    const c = context(input);
    expect(c.memory.home.builtAt).toBeNull();
    expect(c.isBlocked('go_home')).toBe(true);
    expect(c.rangeHome).toBeGreaterThan(48);
    expect(plan(c)?.call.skill).toBe(skill);
    expect(decide(input).call.skill).toBe(skill);
    if (skill === 'craft') {
      expect(decide(input).call.args?.item).toBe('minecraft:spruce_planks');
      input.obs.inventory!['minecraft:spruce_planks'] = 64;
      expect(decide(input).call).toEqual({ skill: 'build_hut', args: {} });
    } else {
      // The recording has timber. Model an additional failed local search separately.
      input.memory.blocked.chop_tree = { count: 1, until: input.now + 1 };
      expect(plan(context(input))?.call.args?.seekTrees).toBe(true);
      input.memory.blocked.explore = { count: 1, until: input.now + 1 };
      expect(decide(input)).toMatchObject({ key: 'rest', why: expect.stringContaining('暂时没法换地方') });
    }
  }
});

test('compares safe landings independently while tree search cools down', () => {
  const memory = freshMemory('shore');
  const input: BrainInput = { memory, now: 100, ownerFresh: false, request: null, obs: {
    at: [0, 63, 0], present: true, health: 20, food: 20, inventory: {}, threats: [],
    time: { tick: 1000, day: 1, timeOfDay: 1000, raining: false, thundering: false },
  } };
  for (const k of ['explore', 'chop_tree', 'hunt:food']) memory.blocked[k] = { count: 2, until: 200 };
  memory.sightings = [{ type: 'minecraft:pig', at: [21, 64, 0], count: 1, tick: 900 },
    { type: 'minecraft:cow', at: [32, 68, 0], count: 1, tick: 900 }];
  const choose = () => plan(context(input));
  expect(choose()?.call.args?.x).toBe(21);
  memory.blocked['goto:sighting:minecraft:pig'] = { count: 1, until: 200 };
  expect(choose()?.call.args?.x).toBe(32);
  input.obs.time.thundering = true;
  expect(choose()).toBeNull();
});
