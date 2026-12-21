// @vitest-environment node
import { expect, it } from 'vitest';
import { decide, type BrainInput } from './brain';
import { context } from './brain/context';
import { ledger } from './brain/plan/ledger';
import { freshMemory } from './memory';

function afternoon(): BrainInput {
  const memory = freshMemory('jungle');
  Object.assign(memory.home, { origin: [-40, 68, -197], facing: 'west', stalls: 0 });
  for (const key of ['build_hut', 'hunt:food', 'explore', 'trapped', 'dig_out'])
    memory.blocked[key] = { count: 1, until: 60_000 };
  return { memory, now: 1000, ownerFresh: false, request: null, obs: {
    present: true, alive: true, dimension: 'minecraft:overworld', at: [-45, 69, -171],
    time: { tick: 8395, day: 1, timeOfDay: 8395, raining: false, thundering: false },
    health: 20, food: 20, sky: false, surface: true, threats: [],
    inventory: { 'minecraft:cocoa_beans': 10, 'minecraft:jungle_door': 2, 'minecraft:jungle_log': 3,
      'minecraft:jungle_planks': 19, 'minecraft:oak_sapling': 4, 'minecraft:stick': 1, 'minecraft:wooden_pickaxe': 1 },
  } };
}

it('returns with the afternoon haul while building cools down', () => {
  expect(decide(afternoon()).key).toBe('go_home:hut');
});
it('prepares the missing blocks before the next build and urgency rises', () => {
  const input = afternoon();
  Object.assign(input.memory.home, { remaining: 8 });
  input.obs.inventory = { 'minecraft:jungle_log': 3 };
  const hut = () => ledger(context(input)).find(n => n.id === 'hut')!;
  const early = hut().urgency;
  input.obs.time.timeOfDay += 1000;
  expect(hut().urgency).toBeGreaterThan(early);
  expect(decide(input).call).toMatchObject({ skill: 'craft', args: { item: 'minecraft:jungle_planks' } });
});

it('allows time to dig before dark even with a foundation', () => {
  const input = afternoon();
  input.obs.time.timeOfDay = 11800;
  expect(decide(input).call.skill).toBe('dig_in');
});

it('does not repeat a blocked local escape after damage', () => {
  const input = afternoon();
  input.obs.health = 5;
  input.obs.threats = [{ type: 'minecraft:husk', distance: 1, targeting: true }];
  input.recentHurt = { at: input.now, cause: 'mob' };
  for (const key of ['flee', 'flee:local', 'dig_in'])
    input.memory.blocked[key] = { count: 1, until: input.now + 2000 };
  expect(decide(input).call.skill).toBe('fight');
});
