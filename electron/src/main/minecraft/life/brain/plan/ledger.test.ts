// @vitest-environment node
import { expect, test } from 'vitest';
import { freshMemory } from '../../memory';
import type { BrainInput } from '../common';
import { context } from '../context';
import { ledger } from './ledger';

function household(): BrainInput {
  const memory = freshMemory('world');
  memory.home = { ...memory.home, builtAt: 'today', chest: [2, 64, 1], inside: [1, 64, 1], bed: [0, 64, 1] };
  return { memory, now: 500, request: null, ownerFresh: false, obs: {
    present: true, health: 20, food: 20, at: [1, 64, 1], inventory: { 'minecraft:bread': 3 },
    time: { tick: 1000, day: 1, timeOfDay: 1000, raining: false, thundering: false },
  } };
}

test('uses only bread in this home and updates the remaining three-day gap without writing memory', () => {
  const input = household();
  const food = () => ledger(context(input)).find(n => n.id === 'food');
  input.memory.pantry = { at: [2, 64, 2], bread: 6 };
  const original = structuredClone(input);
  expect(food()).toMatchObject({ tier: 1, missing: 6, urgency: 6 / 9 });
  expect(input).toEqual(original);
  input.memory.pantry = { at: [2, 64, 1], bread: 4 };
  expect(food()).toMatchObject({ missing: 2, urgency: 2 / 9 });
  input.memory.pantry.bread = 6;
  expect(food()).toBeUndefined();
});

test('keeps the camp bed gap and separates a basic pick from an upgrade', () => {
  const input = household();
  const get = () => ledger(context(input));
  expect(get().map(n => n.id)).not.toContain('bed');
  input.memory.home.campBed = true;
  expect(get()).toContainEqual(expect.objectContaining({ id: 'bed', tier: 1, urgency: 1 }));
  expect(get().map(n => n.id)).toContain('pick');
  input.obs.inventory = { 'minecraft:wooden_pickaxe': 1, 'minecraft:oak_planks': 32 };
  expect(get().map(n => n.id)).not.toContain('pick');
  expect(get()).toContainEqual(expect.objectContaining({ id: 'stone', tier: 2 }));
  expect(get()).toContainEqual(expect.objectContaining({ id: 'wood', urgency: 0.5 }));
  expect(get()).toContainEqual(expect.objectContaining({ id: 'iron', tier: 3, missing: 15, why: '攒铁做装备' }));
  for (const n of get()) {
    expect(n.urgency).toBeGreaterThan(0);
    expect(n.urgency).toBeLessThanOrEqual(1);
    expect(n.why).toMatch(/[\u4e00-\u9fff]/u);
  }
});
