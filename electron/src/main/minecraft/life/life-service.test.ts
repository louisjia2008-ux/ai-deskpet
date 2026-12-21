// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MinecraftLifeService } from './life-service';
import { freshMemory } from './memory';
import type { LifeEvent, LifeRequest, LifeResponse, Observation, Pos } from './protocol';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

/** A pretend world: records what the brain asks for and lets the test send events back. */
function world(initial: Partial<Observation> = {}, found = [{ block: 'minecraft:chest', at: [4, 64, 3] }, { block: 'minecraft:furnace', at: [4, 64, 2] }]) {
  let listener: ((event: LifeEvent) => void) | null = null;
  const requests: LifeRequest[] = [];
  const said: string[] = [];
  const notes: string[] = [];
  let observation: Observation = { present: true, alive: true, time: { tick: 0, day: 1, timeOfDay: 2000, raining: false, thundering: false },
    at: [0, 64, 0], dimension: 'minecraft:overworld', health: 20, food: 20, sky: true, inventory: {}, freeSlots: 30, threats: [], bed: [3, 64, 3], ...initial };
  const server = {
    getState: () => ({ status: 'running', startedAt: 'a' }),
    onLifeEvent: (next: (event: LifeEvent) => void) => { listener = next; return () => { listener = null; }; },
    worldRequest: async () => ({ ok: true, state: { worldId: '11111111-1111-4111-8111-111111111111' } }),
    lifeRequest: async (input: LifeRequest): Promise<LifeResponse> => {
      requests.push(input);
      if (input.op === 'say') said.push(input.text);
      if (input.op === 'note') notes.push(input.text);
      if (input.op === 'scan') return { requestId: 'r', ok: true, found } as LifeResponse;
      return { requestId: 'r', ok: true, state: observation };
    },
  };
  return {
    server, requests, said, notes,
    set: (change: Partial<Observation>) => { observation = { ...observation, ...change }; },
    emit: (event: LifeEvent) => listener?.(event),
    dos: () => requests.filter((item): item is Extract<LifeRequest, { op: 'do' }> => item.op === 'do'),
  };
}


async function service(fake: ReturnType<typeof world>, now?: () => number) {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
  const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, ...(now ? { now } : {}) });
  life.setEnabled(true);
  await life.whenIdle();
  return life;
}

type Sighting = NonNullable<Observation['sightings']>[number];
const sighting = (type: Sighting['type'], x: number, count = 1): Sighting => ({ type, at: [x, 64, 0], count });
const daylight = (tick: number): Observation['time'] => ({ tick, day: 1 + Math.floor(tick / 24_000), timeOfDay: 2000, raining: false, thundering: false });

describe('her life', () => {
  it('persists the morning reason with this world and keeps the optional model off by default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const fake = world({ penCapacity: 10, inventory: {
      'minecraft:bread': 6, 'minecraft:oak_fence': 17, 'minecraft:oak_fence_gate': 1,
    } });
    const id = (await fake.server.worldRequest()).state.worldId;
    const value = freshMemory(id);
    value.home = { ...value.home, origin: [1, 63, 0], inside: [3, 64, 2], builtAt: 'today',
      facing: 'north', bed: [3, 64, 3], checkedTick: 0 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    for (const returning of [false, true]) {
      if (returning) fake.set({ penCapacity: undefined, inventory: { 'minecraft:iron_ingot': 5 } });
      const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
      try {
        life.setEnabled(true);
        await life.whenIdle();
        expect(life.view().focus).toEqual({ key: 'animals', why: '在家附近围个动物圈', day: 1 });
        expect(life.supplies()?.focus).toEqual({ name: '养动物', why: '在家附近围个动物圈' });
        expect(life.focusModelCalls).toBe(0);
        expect(life.memory()?.focusCheckedDay).toBe(1);
      } finally { await life.dispose(); }
    }
  });

  it('never presents a previous server instance observation as current plan truth', async () => {
    const fake = world();
    const life = await service(fake);
    expect(life.view().present).toBe(true);
    fake.server.getState = () => ({ status: 'stopped', startedAt: 'a' });
    expect(life.view()).toMatchObject({ present: false, observation: null, activity: null });
    fake.server.getState = () => ({ status: 'running', startedAt: 'b' });
    expect(life.view()).toMatchObject({ present: false, observation: null });
    await life.dispose();
  });

  it('interrupts construction for an ordinary meal, then resumes the same plan', async () => {
    let clock = 0;
    const plan: NonNullable<Observation['plan']> = {
      planId: '11111111-1111-4111-8111-111111111111', revision: 1, template: 'starter_house', status: 'confirmed',
      completed: 0, total: 20, violations: 0, misplacements: 0, siteChanges: 0, lateAttempts: 0, started: false,
    };
    const fake = world({ plan, inventory: { 'minecraft:bread': 2 } });
    const life = await service(fake, () => clock);
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'build_plan', args: { planId: plan.planId } });
    clock += 5000;
    fake.set({ food: 13, plan: { ...plan, status: 'running', completed: 3 } });
    life.poke(); await life.whenIdle();
    const eat = fake.dos().at(-1)!;
    expect(fake.requests.some(request => request.op === 'cancel')).toBe(true);
    expect(eat.skill).toBe('eat');
    fake.set({ food: 20, plan: { ...plan, completed: 3 } });
    fake.emit({ type: 'done', skill: 'eat', taskId: eat.taskId, outcome: { ok: true, progress: true } });
    await life.whenIdle();
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'build_plan', args: { planId: plan.planId } });
    await life.dispose();
  });

  it('prepares missing plan materials immediately and resumes when the observed shortage clears', async () => {
    const plan: NonNullable<Observation['plan']> = {
      planId: '11111111-1111-4111-8111-111111111111', revision: 1, template: 'starter_house', status: 'confirmed',
      completed: 0, total: 20, violations: 0, misplacements: 0, siteChanges: 0, lateAttempts: 0, started: false,
    };
    const fake = world({ plan, inventory: { 'minecraft:oak_log': 2, 'minecraft:bread': 2 } });
    const life = await service(fake);
    const build = fake.dos().at(-1)!;
    expect(build.skill).toBe('build_plan');
    fake.set({ planMissing: { 'minecraft:oak_planks': 8 } });
    fake.emit({ type: 'done', skill: build.skill, taskId: build.taskId, outcome: { ok: false, kind: 'material', reason: '还缺 8 块橡木木板。' } });
    await life.whenIdle();
    const craft = fake.dos().at(-1)!;
    expect(craft).toMatchObject({ skill: 'craft', args: { item: 'minecraft:oak_planks', count: 8 } });
    expect(life.memory()?.blocked[`plan:${plan.planId}`]).toBeUndefined();
    fake.set({ planMissing: {}, inventory: { 'minecraft:oak_planks': 8, 'minecraft:bread': 2 } });
    fake.emit({ type: 'done', skill: craft.skill, taskId: craft.taskId, outcome: { ok: true, progress: true } });
    await life.whenIdle();
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'build_plan', args: { planId: plan.planId } });
    await life.dispose();
  });

  it('asks once for an unresolved shortage, then resumes the same plan on restock', async () => {
    let now = 1_000_000;
    const owner = { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2] as Pos, dimension: 'minecraft:overworld', distance: 3 };
    const plan: NonNullable<Observation['plan']> = {
      planId: '11111111-1111-4111-8111-111111111111', revision: 1, template: 'starter_house', status: 'confirmed',
      completed: 9, total: 20, violations: 0, misplacements: 0, siteChanges: 0, lateAttempts: 0, started: true,
      waiting: 'materials', blocked: { reason: 'missing_materials', detail: '还缺钻石块 ×1，请放进材料箱。' },
    };
    const fake = world({ owner, plan, planMissing: { 'minecraft:diamond_block': 1 } });
    const life = await service(fake, () => now);
    const finish = async () => {
      const step = fake.dos().at(-1)!;
      const outcome = step.skill === 'build_plan' ? { ok: false, kind: 'material' as const, reason: '还缺钻石块' } : { ok: true };
      fake.emit({ type: 'done', skill: step.skill, taskId: step.taskId, outcome });
      await life.whenIdle();
    };
    for (let i = 0; i < 2; ++i) {
      expect(fake.dos().at(-1)?.skill).toBe('build_plan');
      await finish();
      expect(fake.dos().at(-1)?.skill).toBe('rest');
      now += 31_000;
      if (!i) await finish();
    }
    expect(fake.said.filter(line => line.includes('钻石块'))).toHaveLength(1);
    fake.set({ planMissing: {} });
    life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'build_plan', args: { planId: plan.planId } });
    await life.dispose();
  });

  it('refreshes a cell and retains older groups for decay', async () => {
    const sheep = sighting('minecraft:sheep', 0), cow = sighting('minecraft:cow', 0);
    const moved = sighting('minecraft:sheep', 15, 3);
    let clock = 0;
    const fake = world({ sightings: [sheep, cow] });
    const life = await service(fake, () => clock);
    const observe = async (tick: number, sightings?: Sighting[]) => {
      clock += 5000;
      fake.set({ time: daylight(tick), sightings });
      life.poke(); await life.whenIdle();
    };
    await observe(10, [moved]);
    expect(life.memory()?.map).toMatchObject([{ ...moved, tick: 10 }, { ...cow, tick: 0 }]);
    await observe(48_000, []);
    expect(life.memory()?.map).toHaveLength(2);
    await observe(48_001);
    expect(life.memory()?.map).toHaveLength(2);
    await observe(9, []);
    expect(life.memory()?.map).toHaveLength(2);
    await life.dispose();
  });

  it('retains more than 24 groups as she travels', async () => {
    const groups = (centre: number): Sighting[] => Array.from({ length: 12 }, (_, i) => ({
      type: 'minecraft:sheep', at: [centre + (i % 4) * 20, 64, Math.floor(i / 4) * 20], count: 1,
    }));
    let clock = 0;
    const fake = world({ at: [30, 64, 20], sightings: groups(0) });
    const life = await service(fake, () => clock);
    for (const tick of [1, 2]) {
      const centre = 100 * tick;
      clock += 5000;
      fake.set({ at: [centre + 30, 64, 20], time: daylight(tick), sightings: groups(centre) });
      life.poke(); await life.whenIdle();
    }
    const kept = life.memory()?.map;
    expect(kept).toHaveLength(36);
    expect(kept?.filter(item => item.tick === 2)).toHaveLength(12);
    expect(kept?.filter(item => item.tick === 1)).toHaveLength(12);
    await life.dispose();
  });

  it('discounts only the hunted species within 24 blocks of where the hunt ended', async () => {
    const near = sighting('minecraft:sheep', 46), far = sighting('minecraft:sheep', -15), cow = sighting('minecraft:cow', 46);
    const fake = world({ bed: undefined, inventory: { 'minecraft:oak_planks': 200, 'minecraft:oak_door': 1, 'minecraft:bread': 5 },
      sightings: [far, near, cow] });
    const life = await service(fake);
    const hunt = fake.dos().at(-1)!;
    expect(hunt).toMatchObject({ skill: 'hunt', args: { animals: ['minecraft:sheep'] } });
    const end: Pos = [22, 64, 0];
    fake.set({ at: end, sightings: [] });
    fake.emit({ type: 'done', taskId: hunt.taskId, skill: hunt.skill, outcome: { ok: false, kind: 'target', reason: 'no_animals_nearby', facts: { at: end, radius: 24 } } });
    await life.whenIdle();
    expect(life.memory()?.map?.filter(p => p.type.startsWith('minecraft:'))).toMatchObject([
      { ...far, misses: 0 }, { ...near, misses: 1 }, { ...cow, misses: 0 },
    ]);
    await life.dispose();
  });

  it.each(['arrived', 'already within reach', 'failed'] as const)('follows up a trip to a remembered food animal (%s)', async result => {
    const cow = sighting('minecraft:cow', 45), other = sighting('minecraft:cow', -62);
    const fake = world({ food: 10, sightings: [cow, other] });
    const life = await service(fake);
    const hunt = fake.dos().at(-1)!;
    expect(hunt.skill).toBe('hunt');
    fake.set({ sightings: [], ...(result === 'already within reach' ? { at: [40, 64, 0] as Pos } : {}) });
    fake.emit({ type: 'done', taskId: hunt.taskId, skill: 'hunt', outcome: { ok: false, kind: 'target', reason: 'no_animals_nearby' } });
    await life.whenIdle();
    const trip = fake.dos().at(-1)!;
    expect(trip).toMatchObject({ skill: 'go_to', args: { x: 45, y: 64, z: 0, reach: 8 } });
    if (result === 'arrived') fake.set({ at: [40, 64, 0] });
    fake.emit({ type: 'done', taskId: trip.taskId, skill: trip.skill, outcome: result === 'failed'
      ? { ok: false, kind: 'target', reason: 'too_far' } : { ok: true, progress: result === 'arrived' } });
    await life.whenIdle();
    if (result !== 'failed') {
      expect(fake.dos().at(-1)!.skill).toBe('hunt');
      expect(life.memory()?.blocked['hunt:food']).toBeUndefined();
    } else {
      expect(life.memory()?.map?.filter(p => p.type === 'minecraft:cow')).toMatchObject([{ ...cow, misses: 1 }, { ...other, misses: 0 }]);
      expect(life.memory()?.blocked['goto:sighting:minecraft:cow']?.count).toBe(1);
      expect(fake.dos().at(-1)!.skill).toBe('explore');
    }
    await life.dispose();
  });

  it('finds her home furniture by her bed and starts doing something', async () => {
    const fake = world();
    const life = await service(fake);
    expect(life.memory()?.home).toMatchObject({ bed: [3, 64, 3], chest: [4, 64, 3], furnace: [4, 64, 2] });
    expect(fake.dos()).toHaveLength(1);
    await life.dispose();
  });

  it('decides again after each finished step, and remembers a tree she cut', async () => {
    const fake = world();
    const life = await service(fake);
    const first = fake.dos()[0]!;
    fake.emit({ type: 'done', taskId: first.taskId, skill: first.skill, outcome: { ok: true, progress: true, facts: { logs: 5 } } });
    await life.whenIdle();
    expect(fake.dos().length).toBe(2);
    if (first.skill === 'chop_tree') expect(life.memory()?.stats.trees).toBe(1);
    await life.dispose();
  });

  it('rechecks shelter at spawn after a different site could not be dug', async () => {
    const fake = world({ bed: undefined, time: { ...daylight(14000), timeOfDay: 14000 } }, []);
    const life = await service(fake);
    const attempt = fake.dos().at(-1)!;
    expect(attempt.skill).toBe('dig_in');
    fake.emit({ type: 'done', taskId: attempt.taskId, skill: 'dig_in', outcome: { ok: false, kind: 'target', reason: 'ground_not_diggable' } });
    await life.whenIdle();
    expect(life.memory()?.blocked.dig_in).toBeDefined();
    fake.emit({ type: 'died', cause: 'mob', message: 'died', at: [0, 64, 0], dimension: 'minecraft:overworld' });
    fake.set({ at: [40, 70, 40] });
    fake.emit({ type: 'respawned', at: [40, 70, 40] });
    await life.whenIdle();
    expect(life.memory()?.blocked.dig_in).toBeUndefined();
    expect(fake.dos().at(-1)?.skill).toBe('dig_in');
    await life.dispose();
  });

  it('remembers how she died, fears it, and tells the owner after she wakes', async () => {
    const fake = world({ owner: { name: 'owner', mode: 'survival', at: [5, 64, 5], dimension: 'minecraft:overworld', distance: 5 } });
    const life = await service(fake);
    fake.emit({ type: 'died', cause: 'mob', attacker: 'minecraft:zombie', message: 'x was slain by Zombie', at: [9, 64, 9], dimension: 'minecraft:overworld' });
    await life.whenIdle();
    expect(life.memory()?.fears.zombie).toBeGreaterThan(0);
    expect(life.memory()?.deaths).toHaveLength(1);
    expect(life.memory()?.deaths[0]?.dimension).toBe('minecraft:overworld');
    fake.emit({ type: 'respawned', at: [3, 64, 4] });
    await life.whenIdle();
    expect(fake.said.some(line => line.includes('僵尸'))).toBe(true);
    await life.dispose();
  });

  it.each([0, 1, 8])('reconsiders trees only after a real change of footing (%i blocks)', async drop => {
    const fake = world({ at: [0, 74, 0], bed: undefined, inventory: {} });
    const life = await service(fake);
    try {
      const first = fake.dos().at(-1)!;
      expect(first.skill).toBe('chop_tree');
      fake.emit({ type: 'done', taskId: first.taskId, skill: first.skill, outcome: { ok: false, kind: 'start', reason: 'no_path' } });
      await life.whenIdle();
      const escape = fake.dos().at(-1)!;
      expect(escape.skill).toBe('dig_out');
      const at: [number, number, number] = [0, 74 - drop, 0];
      fake.set({ at });
      fake.emit({ type: 'done', taskId: escape.taskId, skill: escape.skill, outcome: { ok: true, progress: drop > 0, facts: { at, steps: drop } } });
      await life.whenIdle();
      expect(fake.dos().at(-1)?.skill === 'chop_tree').toBe(drop === 8);
    } finally { await life.dispose(); }
  });

  it('stops repeating a step that keeps failing', async () => {
    const fake = world({ bed: undefined, inventory: {} });
    const life = await service(fake);
    for (let i = 0; i < 3; i++) {
      const last = fake.dos().at(-1)!;
      fake.emit({ type: 'done', taskId: last.taskId, skill: last.skill, outcome: { ok: false, kind: 'target', reason: 'no_tree_nearby' } });
      await life.whenIdle();
    }
    const skills = fake.dos().map(item => item.skill);
    expect(skills.filter(skill => skill === 'chop_tree').length).toBe(1);
    await life.dispose();
  });

  it('does not count deliberately standing and watching as six failed walks', async () => {
    const fake = world({ inventory: { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:wooden_hoe': 1, 'minecraft:bread': 5 } });
    const life = await service(fake);
    try {
      let pauses = 0;
      for (let i = 0; i < 22 && pauses < 12; i++) {
        const last = fake.dos().at(-1)!;
        expect(last.skill).not.toBe('dig_out');
        const lingered = last.skill === 'wander';
        if (lingered) pauses++;
        fake.emit({ type: 'done', taskId: last.taskId, skill: last.skill, outcome: { ok: true, progress: false, facts: { lingered } } });
        await life.whenIdle();
      }
      expect(pauses).toBe(12);
      expect(life.memory()?.blocked.trapped).toBeUndefined();
    } finally { await life.dispose(); }
  });

  it('notices she walks and walks without getting anywhere, and digs her way out', async () => {
    // Home, tools and food: nothing to do but stroll, yet every stroll ends where it began.
    const fake = world({ inventory: { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:wooden_hoe': 1, 'minecraft:bread': 5 } });
    const life = await service(fake);
    for (let i = 0; i < 16 && fake.dos().at(-1)!.skill !== 'dig_out'; i++) {
      const last = fake.dos().at(-1)!;
      fake.emit({ type: 'done', taskId: last.taskId, skill: last.skill, outcome: { ok: true, progress: false } });
      await life.whenIdle();
    }
    expect(fake.dos().at(-1)!.skill).toBe('dig_out');
    // Out (or never really stuck): she stops thinking she is trapped.
    const dig = fake.dos().at(-1)!;
    fake.emit({ type: 'done', taskId: dig.taskId, skill: 'dig_out', outcome: { ok: true, progress: false } });
    await life.whenIdle();
    expect(life.memory()?.blocked.trapped).toBeUndefined();
    expect(fake.dos().at(-1)!.skill).not.toBe('dig_out');
    await life.dispose();
  });

  it('lets her wait for a crop and recover from a trip without storing a false stall across nights', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, origin: [0, 63, 0], inside: [0, 64, 2], bed: null, builtAt: 'today', checkedTick: 100 };
    value.farm = { centre: [0, 63, 9], tendedDay: 1, lastHarvest: 1, growing: 11, checkedTick: 100 };
    value.stall = { level: 1, quiet: 5800 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ bed: undefined, time: daylight(100), inventory: { 'minecraft:bread': 3 }, at: [3, 64, 4] });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      fake.set({ time: daylight(400) });
      life.poke(); await life.whenIdle();
      expect(life.memory()?.stall).toBeUndefined();
    } finally { await life.dispose(); }
  });

  it('counts a quarter day by day with nothing done as stuck, changes course, and stops counting once something is done (seed 20261209, r23)', async () => {
    const fake = world();
    let clock = Date.parse('2026-12-11T12:00:00Z');
    const life = await service(fake, () => clock);
    // Every step "fine" and nothing done: wandering, resting.
    const unstick = () => fake.dos().at(-1)!.skill === 'explore' && (fake.dos().at(-1)!.args as { distance?: number } | undefined)?.distance === 96;
    for (let tick = 200; tick <= 7000 && !unstick(); tick += 200) {
      clock += 10_000;
      fake.set({ time: { tick, day: 1, timeOfDay: 2000 + tick, raining: false, thundering: false } });
      const last = fake.dos().at(-1)!;
      fake.emit({ type: 'done', taskId: last.taskId, skill: last.skill, outcome: { ok: true, progress: false } });
      await life.whenIdle();
    }
    expect(life.memory()?.stall?.level).toBe(1);
    expect(unstick()).toBe(true);
    // The trip finds somewhere new: something done, she is not stuck any more.
    clock += 10_000;
    const trip = fake.dos().at(-1)!;
    fake.emit({ type: 'done', taskId: trip.taskId, skill: 'explore', outcome: { ok: true, progress: true, facts: { at: [90, 64, 0], yaw: 90 } } });
    await life.whenIdle();
    expect(life.memory()?.stall).toBeUndefined();
    // Nights do not count.
    for (let tick = 7000; tick <= 13000; tick += 200) {
      clock += 10_000;
      fake.set({ time: { tick, day: 1, timeOfDay: 13000, raining: false, thundering: false } });
      life.poke(); await life.whenIdle();
    }
    expect(life.memory()?.stall?.level ?? 0).toBe(0);
    await life.dispose();
  });

  it('tells the owner what she did while they were away when she says hello', async () => {
    const fake = world({ bed: undefined, inventory: {} });
    const life = await service(fake);
    const first = fake.dos().at(-1)!;
    expect(first.skill).toBe('chop_tree');
    fake.emit({ type: 'done', taskId: first.taskId, skill: 'chop_tree', outcome: { ok: true, progress: true, facts: { logs: 5 } } });
    await life.whenIdle();
    fake.set({ owner: { name: 'owner', mode: 'survival', at: [5, 64, 5], dimension: 'minecraft:overworld', distance: 5 } });
    const second = fake.dos().at(-1)!;
    expect(second.skill).toBe('chop_tree');
    fake.emit({ type: 'done', taskId: second.taskId, skill: 'chop_tree', outcome: { ok: true, progress: true, facts: { logs: 4 } } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('follow');
    expect(fake.said.at(-1)).toContain('你不在的时候，我砍了 2 棵树。');
    expect(life.memory()?.greetedStats?.trees).toBe(2);
    await life.dispose();
  });

  it('stops what she is doing when night falls, and goes to bed', async () => {
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const fake = world({ inventory: { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 5 } });
    const life = await service(fake, () => clock);
    expect(fake.dos().at(-1)!.skill).toBe('mine'); // wants a stone pickaxe
    // A small change is no reason to stop: still mining.
    clock += 5_000; life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('mine');
    fake.set({ time: { tick: 13_000, day: 1, timeOfDay: 13_000, raining: false, thundering: false } });
    clock += 5_000; life.poke(); await life.whenIdle();
    expect(fake.requests.some(item => item.op === 'cancel')).toBe(true);
    expect(fake.dos().at(-1)!.skill).toBe('sleep');
    await life.dispose();
  });

  it('keeps the inspected bed inside the hut when restarting before the first night there', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, inside: [3, 64, 2], bed: [3, 64, 3], builtAt: 'today', checkedTick: 13000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [3, 64, 2], sky: false, bed: [33, 70, 15], time: { ...daylight(13000), timeOfDay: 13000 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      expect(life.memory()?.home.bed).toEqual([3, 64, 3]);
      expect(fake.dos().at(-1)).toMatchObject({ skill: 'sleep', args: { x: 3, y: 64, z: 3 } });
    } finally { await life.dispose(); }
  });

  it('rechecks the same bed after the monsters leave, but never treats an unknown room as quiet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    const bed: Pos = [3, 64, 3];
    value.home = { ...value.home, inside: [3, 64, 2], bed, builtAt: 'today', checkedTick: 13000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const time = (tick: number) => ({ tick, day: 1, timeOfDay: tick, raining: false, thundering: false });
    let now = Date.now();
    const fake = world({ at: [3, 64, 2], sky: false, bed, time: time(13000) });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000, now: () => now };
    const first = new MinecraftLifeService(opts);
    const failure = (monsters: number) => {
      const attempt = fake.dos().at(-1)!;
      expect(attempt.skill).toBe('sleep');
      fake.emit({ type: 'done', taskId: attempt.taskId, skill: 'sleep', outcome: {
        ok: false, kind: 'environment', reason: 'cannot_sleep_now', facts: { seesBed: true, monsters } } });
    };
    try {
      first.setEnabled(true); await first.whenIdle();
      failure(1); await first.whenIdle();
      expect(first.memory()?.blocked.sleep?.disturbedBed).toEqual({ at: bed, retryTick: 13400 });
    } finally { await first.dispose(); }
    const life = new MinecraftLifeService(opts);
    const update = async (tick: number, extra: Partial<Observation> = {}) => {
      now += 5_000;
      fake.set({ time: time(tick), threats: [], bed, ...extra });
      const last = fake.dos().at(-1)!;
      expect(last.skill).toBe('rest');
      fake.emit({ type: 'done', taskId: last.taskId, skill: 'rest', outcome: { ok: true, progress: false } });
      await life.whenIdle();
    };
    try {
      life.setEnabled(true); await life.whenIdle();
      await update(13100);
      await update(13500, { threats: [{ type: 'minecraft:pillager', at: [3, 64, 0], distance: 2.6, hidden: true }] });
      await update(13700, { threats: undefined });
      await update(13900, { bed: [4, 64, 5] });
      expect(fake.dos().filter(x => x.skill === 'sleep')).toHaveLength(1);
      await update(14100);
      expect(fake.dos().filter(x => x.skill === 'sleep')).toHaveLength(2);
      failure(0); await life.whenIdle();
      await update(14900);
      expect(fake.dos().filter(x => x.skill === 'sleep')).toHaveLength(2);
    } finally { await life.dispose(); }
  });

  it('rechecks a failed climb after settling instead of spending the day walking in the shaft', async () => {
    let clock = Date.now();
    const fake = world({ inventory: { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 5 } });
    const life = await service(fake, () => clock);
    const mine = fake.dos().at(-1)!;
    expect(mine.skill).toBe('mine');
    fake.set({ at: [0, 48, 0], sky: false });
    fake.emit({ type: 'done', taskId: mine.taskId, skill: mine.skill, outcome: { ok: false, reason: 'stuck_in_pit', kind: 'start' } });
    await life.whenIdle();
    const dig = fake.dos().at(-1)!;
    expect(dig.skill).toBe('dig_out');
    fake.emit({ type: 'done', taskId: dig.taskId, skill: dig.skill, outcome: { ok: false, reason: 'could_not_dig', kind: 'start' } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).not.toBe('dig_out');
    clock += 6_000; life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('dig_out');
    const retry = fake.dos().at(-1)!;
    fake.emit({ type: 'done', taskId: retry.taskId, skill: retry.skill, outcome: { ok: false, reason: 'could_not_dig', kind: 'start' } });
    await life.whenIdle();
    expect(life.memory()!.blocked.dig_out?.count).toBe(2);
    clock += 30_000; life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).not.toBe('dig_out');
    await life.dispose();
  });

  it('keeps a delivery across a bay intact but interrupts a prolonged swim', async () => {
    let clock = Date.now();
    const fake = world({ inventory: { 'minecraft:oak_log': 2 } });
    const life = await service(fake, () => clock);
    life.ask({ kind: 'materials', chest: [40, 64, 3], items: [{ key: 'log', count: 1 }] }, 'gatherMaterials');
    await life.whenIdle();
    const store = fake.dos().at(-1)!;
    expect(store.skill).toBe('chest_store');
    fake.set({ afloat: true, inWater: true, at: [8, 62, 3] });
    clock += 5_000; life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)).toBe(store);
    clock += 31_000; life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('dig_out');
    await life.dispose();
  });

  it.each(['bobbing', 'low air', 'crossing'])('checks swimming progress and breath during a route (%s)', async mode => {
    let clock = Date.now();
    const fake = world({ inventory: { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 5 } });
    const life = await service(fake, () => clock);
    fake.set({ afloat: true, inWater: true, at: [2, 62, 3], time: daylight(100) });
    clock += 5_000; life.poke(); await life.whenIdle();
    fake.set({ air: mode === 'low air' ? 80 : 300, at: [mode === 'bobbing' ? 2 : 9, 63, 3], time: daylight(300) });
    clock += 5_000; life.poke(); await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe(mode === 'crossing' ? 'mine' : 'dig_out');
    await life.dispose();
  });

  it('lets a walk swim across water for a while before calling her ashore (seed 101, r22: 33 times in and out of a lake)', async () => {
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const fake = world({ inventory: { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 5 } });
    const life = await service(fake, () => clock);
    expect(fake.dos().at(-1)!.skill).toBe('mine');
    fake.set({ afloat: true, inWater: true });
    clock += 5_000; life.poke(); await life.whenIdle();
    clock += 20_000; life.poke(); await life.whenIdle();
    expect(fake.requests.some(item => item.op === 'cancel')).toBe(false);
    expect(fake.dos().at(-1)!.skill).toBe('mine');
    // Still in the water long after: ashore now.
    clock += 15_000; life.poke(); await life.whenIdle();
    expect(fake.requests.some(item => item.op === 'cancel')).toBe(true);
    expect(fake.dos().at(-1)!.skill).toBe('dig_out');
    await life.dispose();
  });

  it('stops a flee that ends the moment it starts while danger is still there (seed 33, r22: 118 in a second)', async () => {
    const fake = world({ inventory: { 'minecraft:stone_sword': 1, 'minecraft:bread': 5 }, threats: [{ type: 'minecraft:creaking', distance: 3, targeting: true }] });
    const life = await service(fake);
    for (let i = 0; i < 14; i++) {
      const last = fake.dos().at(-1)!;
      if (last.skill !== 'flee') break;
      fake.emit({ type: 'done', taskId: last.taskId, skill: 'flee', outcome: { ok: true, progress: false } });
      await life.whenIdle();
    }
    expect(fake.dos().length).toBeLessThan(14);
    expect(fake.dos().at(-1)!.skill).not.toBe('flee');
    expect(life.memory()!.blocked.flee).toBeDefined();
    await life.dispose();
  });

  it('keeps moving when the last escape actually displaced her and the next threat is close', async () => {
    const fake = world({ health: 4, threats: [{ type: 'minecraft:zombie', distance: 2, targeting: true }] });
    const life = await service(fake);
    const flee = fake.dos().at(-1)!;
    expect(flee.skill).toBe('flee');
    fake.set({ at: [18, 64, 1] });
    fake.emit({ type: 'done', taskId: flee.taskId, skill: 'flee',
      outcome: { ok: true, progress: true, facts: { threats: 1, displacement: 18 } } });
    await life.whenIdle();
    expect(fake.dos().filter(d => d.skill === 'flee')).toHaveLength(2);
    await life.dispose();
  });

  it('does not abort shelter on every phantom pass, but reacts to a ground attacker', async () => {
    const fake = world({ bed: undefined, time: { ...daylight(14000), timeOfDay: 14000 } });
    const life = await service(fake);
    const job = fake.dos().at(-1)!;
    expect(job.skill).toBe('dig_in');
    for (const type of ['minecraft:phantom', 'minecraft:phantom', 'minecraft:zombie']) {
      const threats = [{ type, distance: 3, targeting: true }];
      fake.set({ sky: false, task: { taskId: job.taskId, skill: job.skill }, threats, health: 7 });
      fake.emit({ type: 'danger', hurt: true, health: 7, threats });
      await life.whenIdle();
      if (type === 'minecraft:phantom') expect(fake.dos()).toHaveLength(1);
    }
    expect(fake.dos().at(-1)!.skill).toBe('flee');
    await life.dispose();
  });

  it('stays under a verified lid despite footsteps above, then reacts when the cover breaks', async () => {
    const fake = world({ bed: undefined, time: { ...daylight(14000), timeOfDay: 14000 } });
    const life = await service(fake);
    const job = fake.dos().at(-1)!;
    expect(job.skill).toBe('dig_in');
    const threat = { type: 'minecraft:zombie', distance: 3, hidden: true };
    const alarm: LifeEvent = { type: 'danger', hurt: false, health: 20, threats: [threat] };
    life.memory()!.blocked.trapped = { count: 2, until: Date.now() + 60_000 };
    fake.set({ sky: false, task: { taskId: job.taskId, skill: job.skill, covered: true }, threats: [threat] });
    fake.emit(alarm); await life.whenIdle();
    expect(fake.dos()).toHaveLength(1);
    fake.set({ health: 4, task: { taskId: job.taskId, skill: job.skill }, threats: [{ ...threat, hidden: false }] });
    fake.emit({ ...alarm, hurt: true, health: 4 }); await life.whenIdle();
    expect(fake.dos().at(-1)?.skill).toBe('flee');
    await life.dispose();
  });

  it('finishes opening her shelter above a cave without following its occupants (753289885)', async () => {
    const fake = world({ bed: undefined, time: { ...daylight(14000), timeOfDay: 14000 } });
    const life = await service(fake);
    const job = fake.dos().at(-1)!;
    expect(job.skill).toBe('dig_in');
    const threat = { type: 'minecraft:skeleton', distance: 6, at: [-95, 70, -10] as Pos, hidden: true };
    const alarm: LifeEvent = { type: 'danger', hurt: false, health: 20, threats: [threat] };
    fake.set({ time: daylight(25_805), at: [-100, 72, -14], sky: false, task: {
      taskId: job.taskId, skill: job.skill, exiting: true,
    }, threats: [threat] });
    fake.emit(alarm); await life.whenIdle();
    expect(fake.dos()).toHaveLength(1);
    fake.set({ threats: [{ ...threat, hidden: false, targeting: true }] });
    fake.emit(alarm); await life.whenIdle();
    expect(fake.dos().at(-1)?.skill).toBe('flee');
    await life.dispose();
  });

  it('interrupts an active escape when the body reports low air under ice', async () => {
    const fake = world({ threats: [{ type: 'minecraft:creeper', distance: 9, targeting: true }] });
    const life = await service(fake);
    expect(fake.dos().at(-1)?.skill).toBe('flee');
    fake.set({ afloat: true, inWater: true, air: 190, threats: [] });
    fake.emit({ type: 'danger', lowAir: true, health: 20, hurt: false, threats: [] });
    await life.whenIdle();
    expect(fake.dos().at(-1)?.skill).toBe('dig_out');
    await life.dispose();
  });

  it('does not run again at once when running got her no further from a creeper (acceptance 3, 33-3)', async () => {
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const fake = world({ inventory: { 'minecraft:stone_sword': 1, 'minecraft:bread': 5 }, threats: [{ type: 'minecraft:creeper', distance: 9, targeting: true }] });
    const life = await service(fake, () => clock);
    const flee = fake.dos().at(-1)!;
    expect(flee.skill).toBe('flee');
    fake.emit({ type: 'done', taskId: flee.taskId, skill: 'flee', outcome: { ok: true, progress: true, facts: { threats: 1, health: 20 } } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).not.toBe('flee');
    expect(fake.dos().filter(item => item.skill === 'flee')).toHaveLength(1);
    // A few seconds on, running is worth another try.
    const meanwhile = fake.dos().at(-1)!;
    clock += 11_000;
    fake.emit({ type: 'done', taskId: meanwhile.taskId, skill: meanwhile.skill, outcome: { ok: true, progress: false } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('flee');
    await life.dispose();
  });

  it('a failed retreat at the hut does not forbid one in another valley (1553755893)', async () => {
    const threats = [{ type: 'minecraft:creeper', distance: 9, targeting: true }];
    const fake = world({ at: [-682, 104, -689], inventory: { 'minecraft:bread': 3 }, threats });
    const life = await service(fake, () => 900_000);
    const first = fake.dos().at(-1)!;
    expect(first.skill).toBe('flee');
    fake.emit({ type: 'done', taskId: first.taskId, skill: 'flee',
      outcome: { ok: true, progress: true, facts: { threats: 1, displacement: 5 } } });
    await life.whenIdle();
    expect(life.memory()!.blocked.flee).toBeDefined();
    fake.set({ at: [-753, 70, -723] });
    fake.emit({ type: 'danger', hurt: false, health: 20, threats });
    await life.whenIdle();
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'flee' });
    expect(life.memory()!.blocked.flee).toBeUndefined();
    await life.dispose();
  });

  it('tries running again soon after being cornered: a fight moves on by the second (seed 20261209, r22)', async () => {
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const skeleton = { type: 'minecraft:skeleton', distance: 4, targeting: true };
    const fake = world({ health: 6, inventory: { 'minecraft:stone_sword': 1, 'minecraft:bread': 5 }, threats: [skeleton] });
    const life = await service(fake, () => clock);
    const flee = fake.dos().at(-1)!;
    expect(flee.skill).toBe('flee');
    fake.emit({ type: 'done', taskId: flee.taskId, skill: 'flee', outcome: { ok: false, kind: 'start', reason: 'cornered' } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).not.toBe('flee');
    const meanwhile = fake.dos().at(-1)!;
    clock += 20_000;
    fake.emit({ type: 'done', taskId: meanwhile.taskId, skill: meanwhile.skill, outcome: { ok: false, kind: 'start', reason: 'low_health' } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('flee');
    await life.dispose();
  });

  it('heads home after a patrol warning between desktop observations and remembers the sighting after a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, origin: [0, 63, 0], facing: 'north', inside: [0, 64, 2], builtAt: 'today',
      door: [0, 64, 0], craftingTable: [1, 64, 2], chest: [1, 64, 1], furnace: [1, 64, 3], checkedTick: 95_000 };
    value.farm = { centre: [15, 63, 15], tendedDay: 5, lastHarvest: 4, growing: 12 };
    value.pastures = { day: 5, legs: 1, trail: [[0, 64, 2]], empty: [] };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ time: daylight(96_150), at: [88, 64, 2], bed: undefined, dimension: 'minecraft:overworld',
      inventory: { 'minecraft:oak_log': 6, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 4 },
      fibres: { sheep: false, spider: false, loose: false }, sightings: [], threats: [] });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    for (let i = 0; i < 2; i++) {
      const life = new MinecraftLifeService(opts);
      try {
        life.setEnabled(true); await life.whenIdle();
        if (!i) {
          const trip = fake.dos().at(-1)!;
          expect(trip.args?.seekPasture).toBe(true);
          fake.emit({ type: 'done', taskId: trip.taskId, skill: 'explore', outcome: {
            ok: false, kind: 'interrupted', reason: 'pasture_patrol', facts: { at: [96, 64, 2], patrol: [128, 64, 2] } } });
          await life.whenIdle();
        }
        expect(life.memory()?.patrolGuard).toEqual([{ at: [128, 64, 2], tick: 96_150 }]);
        expect(life.memory()?.pastures?.returning).toBe(true);
        expect(life.memory()?.pastures?.hurt).toBeFalsy();
        expect(fake.dos().at(-1)).toMatchObject({ skill: 'go_to', args: { x: 0, z: 2 } });
      } finally { await life.dispose(); }
    }
  });

  it('keeps the one-tree limit across a restart in the middle of a wool trip', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, origin: [0, 63, 0], facing: 'north', inside: [0, 64, 2], builtAt: 'today',
      door: [0, 64, 0], craftingTable: [1, 64, 2], chest: [1, 64, 1], furnace: [1, 64, 3], checkedTick: 95_000 };
    value.farm = { centre: [15, 63, 15], tendedDay: 5, lastHarvest: 4, growing: 12 };
    value.pastures = { day: 5, legs: 1, trail: [[0, 64, 2]], empty: [] };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ time: daylight(96_150), at: [88, 64, 2], bed: undefined, trailTree: [93, 64, 4],
      inventory: { 'minecraft:oak_log': 2, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 4 },
      fibres: { sheep: false, spider: false, loose: false }, sightings: [] });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    for (let i = 0; i < 2; i++) {
      const life = new MinecraftLifeService(opts);
      try {
        life.setEnabled(true); await life.whenIdle();
        expect(life.memory()?.home.localTimberDay).toBe(5);
        expect(fake.dos().filter(c => c.skill === 'chop_tree' && c.args?.trail)).toHaveLength(1);
      } finally { await life.dispose(); }
    }
  });

  it('harvests new grass after an empty search without using more bone meal after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, inside: [0, 64, 0], bed: [3, 64, 3], chest: [4, 64, 3],
      furnace: [4, 64, 2], craftingTable: [5, 64, 3], builtAt: 'today', checkedTick: 0 };
    value.blocked['mine:grass'] = { count: 4, until: Date.now() + 60_000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const bare = { seeds: false, turf: [12, 63, 3] as Pos };
    const gear = { 'minecraft:wooden_hoe': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 3 };
    const fake = world({ inventory: { ...gear, 'minecraft:bone_meal': 3 }, forage: bare });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    const life = new MinecraftLifeService(opts);
    try {
      life.setEnabled(true); await life.whenIdle();
      const grow = fake.dos().at(-1)!;
      expect(grow.skill).toBe('grow_grass');
      fake.set({ inventory: { ...gear, 'minecraft:bone_meal': 2 }, forage: { seeds: true } });
      fake.emit({ type: 'done', taskId: grow.taskId, skill: grow.skill,
        outcome: { ok: true, progress: true, facts: { boneMealUsed: 1, seedPlants: true } } });
      await life.whenIdle();
      expect(life.memory()?.blocked['mine:grass']).toBeUndefined();
      expect(life.memory()?.farm).toBeNull();
      expect(fake.dos().at(-1)).toMatchObject({ skill: 'mine', args: { blocks: expect.arrayContaining(['minecraft:short_grass']) } });
    } finally { await life.dispose(); }
    fake.set({ forage: bare });
    const reopened = new MinecraftLifeService(opts);
    try {
      reopened.setEnabled(true); await reopened.whenIdle();
      expect(reopened.memory()?.grassDay).toBe(1);
      expect(fake.dos().filter(c => c.skill === 'grow_grass')).toHaveLength(1);
    } finally { await reopened.dispose(); }
  });

  it('remembers the actual irrigated plot, visits it the next morning, and tracks the harvest', async () => {
    const fake = world({ inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 } });
    const life = await service(fake);
    const first = fake.dos().at(-1)!;
    expect(first).toMatchObject({ skill: 'farm', args: { findShore: true } });
    fake.emit({ type: 'done', taskId: first.taskId, skill: 'farm', outcome: { ok: true, progress: true, facts: { tilled: 4, sown: 4, firstSown: [16, 61, 14] } } });
    await life.whenIdle();
    expect(life.memory()?.farm?.centre).toEqual([16, 61, 14]);
    const idle = fake.dos().at(-1)!;
    fake.set({ time: daylight(25_000) });
    fake.emit({ type: 'done', taskId: idle.taskId, skill: idle.skill, outcome: { ok: true, progress: true } });
    await life.whenIdle();
    const tend = fake.dos().at(-1)!;
    expect(tend).toMatchObject({ skill: 'farm', args: { x: 16, y: 61, z: 14, radius: 4 } });
    fake.emit({ type: 'done', taskId: tend.taskId, skill: 'farm', outcome: { ok: true, progress: true, facts: { harvested: 3, sown: 3 } } });
    await life.whenIdle();
    expect(life.memory()?.farm).toEqual({ centre: [16, 61, 14], tendedDay: 2, lastHarvest: 2 });
    await life.dispose();
  });

  it('rechecks unripe crops once each game morning without accumulating wall-clock penalties', async () => {
    const fake = world({ inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 4, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 } });
    const life = await service(fake);
    const first = fake.dos().at(-1)!;
    fake.emit({ type: 'done', taskId: first.taskId, skill: 'farm', outcome: { ok: true, progress: true, facts: { sown: 4, firstSown: [8, 63, 5] } } });
    await life.whenIdle();
    for (const day of [2, 3, 4]) {
      const previous = fake.dos().at(-1)!;
      expect(previous.skill).not.toBe('farm');
      fake.set({ time: daylight(24_000 * (day - 1)) });
      fake.emit({ type: 'done', taskId: previous.taskId, skill: previous.skill, outcome: { ok: true, progress: true } });
      await life.whenIdle();
      const tend = fake.dos().at(-1)!;
      expect(tend.skill).toBe('farm');
      fake.emit({ type: 'done', taskId: tend.taskId, skill: 'farm', outcome: { ok: true, progress: false, facts: { skipped: 0, harvested: 0, sown: 0, growing: 2 } } });
      await life.whenIdle();
      expect(life.memory()?.farm).toMatchObject({ tendedDay: day, lastHarvest: 0, growing: 2, checkedTick: 24_000 * (day - 1) });
      expect(life.memory()?.blocked.farm).toBeUndefined();
    }
    await life.dispose();
  });

  it('does not repeat a step that finished without changing anything', async () => {
    const fake = world({ inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 } });
    const life = await service(fake);
    const first = fake.dos().at(-1)!;
    expect(first.skill).toBe('farm');
    fake.emit({ type: 'done', taskId: first.taskId, skill: 'farm', outcome: { ok: true, progress: false, facts: { tilled: 0, sown: 0, harvested: 0 } } });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).not.toBe('farm');
    await life.dispose();
  });

  it('uses the server’s measured shortage before retrying the first roof and does not claim an untouched site', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-shortage-')); roots.push(root);
    const inventory = { 'minecraft:oak_planks': 66, 'minecraft:oak_log': 5, 'minecraft:oak_door': 1, 'minecraft:white_bed': 1,
      'minecraft:chest': 1, 'minecraft:crafting_table': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 };
    const fake = world({ bed: undefined, at: [30, 63, -316], inventory, time: daylight(5238) });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    const first = new MinecraftLifeService(opts);
    try {
      first.setEnabled(true); await first.whenIdle();
      const build = fake.dos().at(-1)!;
      expect(build.skill).toBe('build_hut');
      fake.emit({ type: 'done', taskId: build.taskId, skill: build.skill,
        outcome: { ok: false, kind: 'material', reason: 'missing_building_blocks',
          facts: { site: [32, 62, -310], facing: 'east', need: '#minecraft:planks', count: 81, carried: 66 } } });
      await first.whenIdle();
      expect(fake.dos().at(-1)).toMatchObject({ skill: 'craft', args: { item: 'minecraft:oak_planks', count: 16 } });
      expect(first.memory()?.home.origin).toBeNull();
      expect(first.memory()?.blocked.build_hut).toBeUndefined();
    } finally { await first.dispose(); }
    for (const [time, at, wood, expected] of [
      [5300, [30, 63, -316], 66, 'craft'], [5300, [30, 63, -316], 82, 'build_hut'],
      [5300, [180, 63, -316], 66, 'build_hut'], [25000, [30, 63, -316], 66, 'build_hut'],
    ] as const) {
      fake.set({ time: daylight(time), at: [...at], inventory: { ...inventory, 'minecraft:oak_planks': wood } });
      const next = new MinecraftLifeService(opts);
      try {
        next.setEnabled(true); await next.whenIdle();
        expect(fake.dos().at(-1)?.skill).toBe(expected);
      } finally { await next.dispose(); }
    }
  });

  it.each([['start', 'could_not_climb_to_roof'], ['target', 'too_many_failed_steps']] as const)(
    'remembers the walls after %s / %s and resumes there after restart', async (kind, reason) => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-roof-')); roots.push(root);
    const fake = world({ bed: undefined, at: [42, 66, -35], inventory: {
      'minecraft:oak_planks': 80, 'minecraft:oak_door': 1, 'minecraft:white_bed': 1, 'minecraft:chest': 1,
      'minecraft:crafting_table': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5,
    } });
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const start = async () => {
      const service = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, now: () => clock });
      service.setEnabled(true);
      await service.whenIdle();
      return service;
    };
    const first = await start();
    const build = fake.dos().at(-1)!;
    expect(build.skill).toBe('build_hut');
    fake.emit({ type: 'done', taskId: build.taskId, skill: build.skill, outcome: { ok: false, kind, reason,
      facts: { origin: [43, 65, -37], facing: 'north', placed: 29, dug: 1, hasBed: false, bed: [42, 66, -34] } } });
    await first.whenIdle();
    expect(first.memory()?.home).toMatchObject({ origin: [43, 65, -37], facing: 'north', bed: null, builtAt: null });
    expect(first.memory()?.blocked.build_hut?.until).toBe(clock + 5000);
    expect(first.memory()?.stats.built).toBe(0);
    await first.dispose();
    clock += 5100;
    const resumed = await start();
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'build_hut', args: { x: 43, y: 65, z: -37, facing: 'north' } });
    await resumed.dispose();
  });

  it('gives up a hut site after two tries there get nowhere, and builds somewhere else', async () => {
    const fake = world({ bed: undefined, inventory: { 'minecraft:oak_planks': 200, 'minecraft:oak_door': 1, 'minecraft:red_bed': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 } });
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const life = await service(fake, () => clock);
    const stall = async (placed: number) => {
      const last = fake.dos().at(-1)!;
      expect(last.skill).toBe('build_hut');
      fake.emit({ type: 'done', taskId: last.taskId, skill: 'build_hut', outcome: { ok: false, kind: 'target', reason: 'unfinished',
        facts: { origin: [4, 64, 4], facing: 'south', placed, dug: 0, hasBed: false, bed: [5, 65, 1] } } });
      await life.whenIdle();
      // Whatever she does meanwhile ends after the hut has been set aside long enough.
      clock += 3 * 3600_000;
      const meanwhile = fake.dos().at(-1)!;
      fake.emit({ type: 'done', taskId: meanwhile.taskId, skill: meanwhile.skill, outcome: { ok: true, progress: true } });
      await life.whenIdle();
    };
    await stall(58);
    expect(life.memory()!.home.origin).toEqual([4, 64, 4]);
    await stall(1);
    expect(life.memory()!.home.origin).toEqual([4, 64, 4]);
    await stall(0);
    expect(life.memory()!.home.origin).toBeNull();
    expect(fake.dos().at(-1)!.skill).toBe('build_hut');
    expect(fake.dos().at(-1)!.args ?? {}).toEqual({});
    await life.dispose();
  });

  it('retains the home workbench after using and losing a field table', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-field-')); roots.push(root);
    const worldId = '11111111-1111-4111-8111-111111111111';
    const m = freshMemory(worldId);
    m.home = { ...m.home, inside: [2, 64, 2], bed: [3, 64, 3], craftingTable: [1, 64, 3], builtAt: 'today' };
    await writeFile(join(root, `${worldId}.json`), JSON.stringify(m));
    const inventory = { 'minecraft:bread': 4, 'minecraft:oak_planks': 3, 'minecraft:stick': 2 };
    const fake = world({ at: [80, 64, 1], inventory: { ...inventory, 'minecraft:crafting_table': 1 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    life.setEnabled(true); await life.whenIdle();
    const place = fake.dos().at(-1)!;
    expect(place).toMatchObject({ skill: 'place', args: { items: ['minecraft:crafting_table'] } });
    fake.set({ inventory });
    fake.emit({ type: 'done', taskId: place.taskId, skill: 'place', outcome: { ok: true, progress: true, facts: { block: 'minecraft:crafting_table', at: [81, 64, 1] } } });
    await life.whenIdle();
    expect(life.memory()!.home).toMatchObject({ fieldTable: [81, 64, 1], craftingTable: [1, 64, 3] });
    const craft = fake.dos().at(-1)!;
    expect(craft.skill).toBe('craft');
    fake.emit({ type: 'done', taskId: craft.taskId, skill: 'craft', outcome: { ok: false, kind: 'material', reason: 'needs_crafting_table' } });
    await life.whenIdle();
    expect(life.memory()!.home.craftingTable).toEqual([1, 64, 3]);
    expect(life.memory()!.home.fieldTable).toBeUndefined();
    await life.dispose();
  });

  it('keeps a working repair alive and reconciles a damaged room even after a partial failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const home = { bed: null, chest: [-284, 68, -16], craftingTable: [-285, 68, -16], furnace: [-286, 68, -16],
      door: [-287, 68, -15], origin: [-287, 67, -15], builtAt: '2026-12-13T20:00:00.000Z', facing: 'west',
      inside: [-285, 68, -15], repair: { need: '#minecraft:planks', count: 37 } };
    await writeFile(join(root, id + '.json'), JSON.stringify({ ...freshMemory(id), home, stall: { level: 0, quiet: 5800 } }));
    const fake = world({ time: daylight(744_000), at: [-287, 68, -11], bed: undefined,
      inventory: { 'minecraft:cobblestone': 45, 'minecraft:spruce_door': 1, 'minecraft:bread': 3 } }, []);
    let clock = Date.parse('2026-12-14T11:00:00Z');
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, now: () => clock });
    life.setEnabled(true); await life.whenIdle();
    try {
      const repair = fake.dos().at(-1)!;
      expect(repair.skill).toBe('build_hut');
      const visit = async (tick: number, changes: number) => {
        clock += 10_000;
        fake.set({ time: daylight(tick), task: { taskId: repair.taskId, skill: 'build_hut', changes } });
        life.poke(); await life.whenIdle();
      };
      await visit(744_300, 3);
      expect(life.memory()?.stall).toBeUndefined();
      await visit(744_600, 3);
      expect(life.memory()?.stall?.quiet).toBe(300);
      await visit(744_900, 6);
      expect(life.memory()?.stall).toBeUndefined();
      fake.set({ task: undefined });
      fake.emit({ type: 'done', taskId: repair.taskId, skill: 'build_hut', outcome: { ok: false, kind: 'target',
        reason: 'too_many_failed_steps', facts: { origin: home.origin, facing: home.facing, placed: 6, remaining: 16,
          chest: home.chest, furnace: home.furnace, craftingTable: home.craftingTable,
          hasBed: false, hasTable: false, hasChest: false, hasFurnace: false, houseBlocks: [[2, 0, 0, 1, 'cobblestone']] } } });
      await life.whenIdle();
      expect(life.memory()?.home).toMatchObject({ builtAt: home.builtAt, chest: null, craftingTable: null, furnace: null,
        spots: { chest: home.chest, furnace: home.furnace, craftingTable: home.craftingTable }, repair: { count: 16 },
        survey: { base: [[2, 0, 0, 1, 'cobblestone']] } });
    } finally { await life.dispose(); }
  });

  it('remembers the furniture a look over her hut put in (seed 7, round 20: a furnace she thought she still had to make)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const worldId = '11111111-1111-4111-8111-111111111111';
    const home = { bed: [3, 64, 3], chest: [4, 64, 3], craftingTable: null, furnace: null, door: [0, 64, 2], origin: [0, 63, 2], builtAt: '2026-12-09T10:00:00.000Z',
      facing: 'west', inside: [2, 64, 2], spots: { furnace: [1, 64, 1] } };
    await writeFile(join(root, `${worldId}.json`), JSON.stringify({ ...freshMemory(worldId), home }));
    const dusk = { tick: 20_000, day: 1, timeOfDay: 12_000, raining: false, thundering: false };
    const fake = world({ time: dusk, at: [2, 64, 2], inventory: { 'minecraft:furnace': 1, 'minecraft:bread': 5 } }, [{ block: 'minecraft:chest', at: [4, 64, 3] }]);
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    life.setEnabled(true); await life.whenIdle();
    const look = fake.dos().at(-1)!;
    expect(look).toMatchObject({ skill: 'build_hut', args: { facing: 'west' } });
    fake.emit({ type: 'done', taskId: look.taskId, skill: 'build_hut', outcome: { ok: true, progress: true, facts: { origin: [0, 63, 2], facing: 'west', placed: 1,
      bed: [3, 64, 3], chest: [4, 64, 3], craftingTable: [1, 64, 3], furnace: [1, 64, 1], hasBed: true, hasChest: true, hasTable: true, hasFurnace: true } } });
    await life.whenIdle();
    expect(life.memory()!.home).toMatchObject({ furnace: [1, 64, 1], craftingTable: [1, 64, 3], spots: {} });
    await life.dispose();
  });

  it('breaks off a fight to run when more monsters come (seeds 22 and 20261209, r21: fought a growing pack to 5 health)', async () => {
    const zombie = (distance: number) => ({ type: 'minecraft:zombie', distance, targeting: true });
    const fake = world({ inventory: { 'minecraft:stone_sword': 1, 'minecraft:bread': 5 }, threats: [zombie(5)] });
    const life = await service(fake);
    const fight = fake.dos().at(-1)!;
    expect(fight.skill).toBe('fight');
    fake.set({ threats: [zombie(2), zombie(4), zombie(6)] });
    fake.emit({ type: 'danger', health: 17, hurt: true, cause: 'mob', threats: [zombie(2), zombie(4), zombie(6)] });
    await life.whenIdle();
    expect(fake.requests.some(item => item.op === 'cancel')).toBe(true);
    expect(fake.dos().at(-1)!.skill).toBe('flee');
    await life.dispose();
  });

  it('sets out another way after a trip she was called back from', async () => {
    let clock = Date.parse('2026-12-09T12:00:00Z');
    const fake = world({ bed: undefined, inventory: { 'minecraft:oak_planks': 200, 'minecraft:oak_door': 1, 'minecraft:chest': 1, 'minecraft:crafting_table': 1, 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 5 } });
    const life = await service(fake, () => clock);
    // No sheep anywhere near: she goes looking further off.
    for (let i = 0; i < 8 && fake.dos().at(-1)!.skill !== 'explore'; i++) {
      const last = fake.dos().at(-1)!;
      fake.emit({ type: 'done', taskId: last.taskId, skill: last.skill, outcome: last.skill === 'hunt'
        ? { ok: false, kind: 'target', reason: 'no_animals_nearby', facts: { radius: 40 } } : { ok: true, progress: true } });
      await life.whenIdle();
    }
    const trip = fake.dos().at(-1)!;
    expect(trip.skill).toBe('explore');
    const yaw = Number(trip.args?.yaw);
    // Dusk calls her back before the trip ends: its finish is never learned from, yet next time she turns.
    fake.set({ time: { tick: 13_000, day: 1, timeOfDay: 13_000, raining: false, thundering: false } });
    clock += 5_000; life.poke(); await life.whenIdle();
    expect(fake.requests.some(item => item.op === 'cancel')).toBe(true);
    fake.emit({ type: 'done', taskId: trip.taskId, skill: 'explore', outcome: { ok: false, kind: 'interrupted', reason: 'cancelled' } });
    await life.whenIdle();
    expect(life.memory()!.explore?.yaw).toBe((yaw + 90) % 360);
    await life.dispose();
  });

  it('breaks off a step that keeps finishing instantly, and digs out at once when suffocating', async () => {
    const fake = world({ bed: undefined, inventory: {} });
    const life = await service(fake);
    const key = fake.dos().at(-1)!.skill;
    for (let i = 0; i < 12; i++) {
      const last = fake.dos().at(-1)!;
      if (last.skill !== key) break;
      fake.emit({ type: 'done', taskId: last.taskId, skill: last.skill, outcome: { ok: true, progress: true } });
      await life.whenIdle();
    }
    expect(fake.dos().at(-1)!.skill).not.toBe(key);
    expect(life.memory()?.blocked[key]).toBeDefined();
    life.memory()!.blocked.dig_out = { count: 3, until: Date.now() + 600_000 };
    fake.emit({ type: 'danger', health: 12, hurt: true, cause: 'inWall', threats: [] });
    await life.whenIdle();
    expect(fake.dos().at(-1)!.skill).toBe('dig_out');
    await life.dispose();
  });

  it('thanks the god for a gift and plans to visit a new village', async () => {
    const fake = world({ owner: { name: 'owner', mode: 'creative', at: [5, 64, 5], dimension: 'minecraft:overworld', distance: 5 } });
    const life = await service(fake);
    fake.emit({ type: 'world', event: { type: 'god_action', operation: 'give', item: 'minecraft:bread', count: 5, description: '主人给了她 5 个面包', position: { x: 0, y: 64, z: 0 } } });
    fake.emit({ type: 'world', event: { type: 'structure_generated', operation: 'structure', kind: 'village_plains', description: '主人生成了村庄', position: { x: 60, y: 64, z: 0 } } });
    await life.whenIdle();
    expect(fake.said.some(line => line.includes('5 个面包'))).toBe(true);
    expect(life.memory()?.places).toMatchObject([{ kind: 'village_plains', visited: false }]);
    expect(life.memory()?.gifts).toHaveLength(1);
    await life.dispose();
  });

  it("puts the owner's request ahead of her routine and reports it done", async () => {
    const fake = world({ inventory: { 'minecraft:oak_log': 1 } });
    const finished: string[] = [];
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, onRequestFinished: record => finished.push(record.status) });
    life.setEnabled(true); await life.whenIdle();
    life.ask({ kind: 'logs', count: 4 }, 'gatherLogs');
    await life.whenIdle();
    const chop = fake.dos().at(-1)!;
    expect(chop.skill).toBe('chop_tree');
    fake.set({ inventory: { 'minecraft:oak_log': 6 } });
    fake.emit({ type: 'done', taskId: chop.taskId, skill: 'chop_tree', outcome: { ok: true, progress: true, facts: { logs: 5 } } });
    await life.whenIdle();
    expect(finished).toEqual(['completed']);
    expect(life.view().request?.status).toBe('completed');
    await life.dispose();
  });

  it('says she will do it in the morning when asked at night', async () => {
    const fake = world({ owner: { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2], dimension: 'minecraft:overworld', distance: 3 },
      time: { tick: 0, day: 1, timeOfDay: 15000, raining: false, thundering: false }, inventory: { 'minecraft:bread': 5 } });
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    life.setEnabled(true); await life.whenIdle();
    life.ask({ kind: 'logs', count: 4 }, 'gatherLogs');
    await life.whenIdle();
    expect(fake.said.join(' ')).toMatch(/天亮|明天一早/u);
    await life.dispose();
  });

  it('does not report partial handovers, partial storage or unsown plots as completed', async () => {
    const fake = world({ owner: { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2], dimension: 'minecraft:overworld', distance: 3 },
      inventory: { 'minecraft:oak_log': 14, 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8, 'minecraft:bread': 5 } });
    const life = await service(fake);
    const cases: Array<[Parameters<typeof life.ask>[0], 'give' | 'chest_store' | 'farm', Record<string, number>]> = [
      [{ kind: 'give', key: 'log', count: 3 }, 'give', { given: 2 }],
      [{ kind: 'materials', chest: [4, 64, 3], items: [{ key: 'log', count: 2 }] }, 'chest_store', { moved: 1 }],
      [{ kind: 'farm', centre: null, plots: 1, bread: 0 }, 'farm', { tilled: 1, sown: 0 }],
    ];
    for (const [request, skill, facts] of cases) {
      life.ask(request, skill);
      await life.whenIdle();
      const step = fake.dos().at(-1)!;
      expect(step.skill).toBe(skill);
      fake.emit({ type: 'done', taskId: step.taskId, skill, outcome: { ok: true, progress: true, facts } });
      await life.whenIdle();
      expect(life.view().request).toMatchObject({ status: 'failed', error: skill + ':partial' });
    }
    expect(fake.said.join(' ')).not.toMatch(/弄好了|做好啦/u);
    await life.dispose();
  });

  it('reports a farm request that tilled and sowed nothing as failed, in plain words (her-life e2e)', async () => {
    const fake = world({ owner: { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2], dimension: 'minecraft:overworld', distance: 3 },
      inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8, 'minecraft:bread': 5 } });
    const finished: Array<{ status: string; error: string | null }> = [];
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, onRequestFinished: record => finished.push({ status: record.status, error: record.error }) });
    life.setEnabled(true); await life.whenIdle();
    life.ask({ kind: 'farm', centre: null, plots: 4, bread: 0 }, 'farm');
    await life.whenIdle();
    const farm = fake.dos().at(-1)!;
    expect(farm.skill).toBe('farm');
    fake.emit({ type: 'done', taskId: farm.taskId, skill: 'farm', outcome: { ok: true, progress: false, facts: { harvested: 0, sown: 0, tilled: 0, skipped: 0 } } });
    await life.whenIdle();
    expect(finished).toEqual([{ status: 'failed', error: 'farm:nothing_done' }]);
    expect(fake.said.join(' ')).toContain('开不了田');
    expect(fake.said.join(' ')).not.toMatch(/弄好了|做好啦/u);
    await life.dispose();
  });

  it('stores only what was asked, one material at a time, then reports done (her-life e2e: 14 logs for one)', async () => {
    const fake = world({ inventory: { 'minecraft:oak_log': 14, 'minecraft:oak_planks': 9, 'minecraft:bread': 5 } });
    const finished: string[] = [];
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, onRequestFinished: record => finished.push(record.status) });
    life.setEnabled(true); await life.whenIdle();
    life.ask({ kind: 'materials', chest: [4, 64, 3], items: [{ key: 'log', count: 1 }, { key: 'planks', count: 4 }] }, 'gatherMaterials');
    await life.whenIdle();
    const logs = fake.dos().at(-1)!;
    expect(logs).toMatchObject({ skill: 'chest_store', args: { items: ['#minecraft:logs'], count: 1 } });
    fake.set({ inventory: { 'minecraft:oak_log': 13, 'minecraft:oak_planks': 9, 'minecraft:bread': 5 } });
    fake.emit({ type: 'done', taskId: logs.taskId, skill: 'chest_store', outcome: { ok: true, progress: true, facts: { moved: 1 } } });
    await life.whenIdle();
    const planks = fake.dos().at(-1)!;
    expect(planks).toMatchObject({ skill: 'chest_store', args: { items: ['#minecraft:planks'], count: 4 } });
    expect(finished).toEqual([]);
    fake.set({ inventory: { 'minecraft:oak_log': 13, 'minecraft:oak_planks': 5, 'minecraft:bread': 5 } });
    fake.emit({ type: 'done', taskId: planks.taskId, skill: 'chest_store', outcome: { ok: true, progress: true, facts: { moved: 4 } } });
    await life.whenIdle();
    expect(finished).toEqual(['completed']);
    await life.dispose();
  });

  it('stops a queued follow on leaving without asking for supplies or starting the next step', async () => {
    const owner = { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2] as Pos, dimension: 'minecraft:overworld', distance: 3 };
    const fake = world({ owner, inventory: { 'minecraft:oak_log': 5, 'minecraft:bread': 5 } });
    const life = await service(fake);
    life.ask({ kind: 'follow', stay: false }, 'sequence', [{ kind: 'give', key: 'log', count: 1 }]);
    await life.whenIdle();
    const follow = fake.dos().at(-1)!;
    expect(follow.skill).toBe('follow');
    fake.set({ owner: { ...owner, mode: 'spectator' } });
    fake.emit({ type: 'done', taskId: follow.taskId, skill: 'follow', outcome: { ok: false, kind: 'target', reason: 'owner_away' } });
    await life.whenIdle();
    expect(life.view().request).toMatchObject({ status: 'failed', completed: 0, error: 'follow:owner_away' });
    expect(fake.said.join('')).toContain('看不到你');
    expect(fake.dos().some(item => item.skill === 'give')).toBe(false);
    await life.dispose();
  });

  it('stops an old handoff when the owner replaces an ordered request with another handoff', async () => {
    const owner = { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2] as Pos, dimension: 'minecraft:overworld', distance: 3 };
    const fake = world({ owner, inventory: { 'minecraft:oak_log': 5, 'minecraft:bread': 5 } });
    const life = await service(fake);
    life.ask({ kind: 'give', key: 'log', count: 2 }, 'sequence', [
      { kind: 'materials', chest: [4, 64, 3], items: [{ key: 'log', count: 1 }] },
    ]);
    await life.whenIdle();
    const old = fake.dos().at(-1)!;
    const start = fake.requests.length;
    const id = life.ask({ kind: 'give', key: 'log', count: 1 }, 'giveOwner').taskId;
    await life.whenIdle();
    const actions = fake.requests.slice(start).filter(item => item.op === 'cancel' || item.op === 'do');
    expect(actions).toMatchObject([{ op: 'cancel' }, { op: 'do', skill: 'give', args: { count: 1 } }]);
    fake.emit({ type: 'done', taskId: old.taskId, skill: 'give', outcome: { ok: true, progress: true, facts: { given: 2 } } });
    await life.whenIdle();
    expect(life.view().request).toMatchObject({ taskId: id, status: 'running', steps: 1 });
    expect(fake.dos().some(d => d.skill === 'chest_store')).toBe(false);
    await life.dispose();
  });

  it.each(['completed', 'partial', 'cancelled'] as const)('runs ordered tasks without skipping a %s handoff', async result => {
    const owner = { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2] as Pos, dimension: 'minecraft:overworld', distance: 3 };
    const fake = world({ owner, inventory: { 'minecraft:oak_log': 5, 'minecraft:bread': 5 } });
    const life = await service(fake);
    const id = life.ask({ kind: 'give', key: 'log', count: 2 }, 'sequence', [
      { kind: 'materials', chest: [4, 64, 3], items: [{ key: 'log', count: 1 }] },
    ]).taskId;
    await life.whenIdle();
    const give = fake.dos().at(-1)!;
    expect(give.skill).toBe('give');
    if (result === 'cancelled') await life.cancelRequest();
    fake.emit({ type: 'done', taskId: give.taskId, skill: 'give', outcome: { ok: true, progress: true, facts: { given: result === 'partial' ? 1 : 2 } } });
    await life.whenIdle();
    if (result === 'completed') {
      const store = fake.dos().at(-1)!;
      expect(store).toMatchObject({ skill: 'chest_store', args: { count: 1 } });
      expect(life.view().request).toMatchObject({ taskId: id, completed: 1, total: 2, status: 'running' });
      fake.emit({ type: 'done', taskId: store.taskId, skill: 'chest_store', outcome: { ok: true, progress: true, facts: { moved: 1 } } });
      await life.whenIdle();
      expect(life.view().request).toMatchObject({ taskId: id, completed: 2, total: 2, status: 'completed' });
    } else {
      expect(life.view().request?.status).toBe(result === 'partial' ? 'failed' : 'cancelled');
      expect(fake.dos().some(d => d.skill === 'chest_store')).toBe(false);
    }
    await life.dispose();
  });

  it('hands the owner what they asked for, gathering first, and fails plainly when they are not there', async () => {
    const owner = { name: 'OwnerTest', mode: 'survival', at: [2, 64, 2] as [number, number, number], dimension: 'minecraft:overworld', distance: 3 };
    const fake = world({ owner, inventory: { 'minecraft:oak_log': 1, 'minecraft:bread': 5 } });
    const finished: string[] = [];
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000, onRequestFinished: record => finished.push(record.status) });
    life.setEnabled(true); await life.whenIdle();
    life.ask({ kind: 'give', key: 'log', count: 3 }, 'giveOwner');
    await life.whenIdle();
    const chop = fake.dos().at(-1)!;
    expect(chop.skill).toBe('chop_tree');
    fake.set({ owner, inventory: { 'minecraft:oak_log': 6, 'minecraft:bread': 5 } });
    fake.emit({ type: 'done', taskId: chop.taskId, skill: 'chop_tree', outcome: { ok: true, progress: true, facts: { logs: 5 } } });
    await life.whenIdle();
    expect(fake.said.join(' ')).toContain('好，我去砍树');
    const give = fake.dos().at(-1)!;
    expect(give).toMatchObject({ skill: 'give', args: { items: ['#minecraft:logs'], count: 3 } });
    fake.emit({ type: 'done', taskId: give.taskId, skill: 'give', outcome: { ok: true, progress: true, facts: { given: 3 } } });
    await life.whenIdle();
    expect(finished).toEqual(['completed']);
    // The owner gone: no pretending.
    fake.set({ owner: undefined, inventory: { 'minecraft:oak_log': 6, 'minecraft:bread': 5 } });
    life.ask({ kind: 'give', key: 'log', count: 2 }, 'giveOwner');
    await life.whenIdle();
    expect(finished).toEqual(['completed', 'failed']);
    expect(life.view().request).toMatchObject({ status: 'failed', error: 'owner_away' });
    await life.dispose();
  });
});

describe('building at a surveyed site', () => {
  it('reopens a pending hopper transfer, credits the actual load once, and scopes it to this world', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const worldId = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(worldId);
    const chest: Pos = [12, 64, 1];
    value.production = { smelter: { chest, input: [12, 67, 1], fuel: [13, 66, 1] } };
    await writeFile(join(root, worldId + '.json'), JSON.stringify(value));
    const fake = world({ stationWork: { smelter: true, chest } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    life.setEnabled(true); await life.whenIdle();
    const load = fake.dos().at(-1)!;
    expect(load).toMatchObject({ skill: 'station_run', args: { x: 12, y: 64, z: 1, smelter: true, resume: true } });
    expect(life.supplies()?.workshops?.[0]).toMatchObject({ pending: true, runs: 0, ingots: 0 });
    fake.set({ stationWork: undefined });
    const event: LifeEvent = { type: 'done', taskId: load.taskId, skill: load.skill, outcome: { ok: true, progress: true,
      facts: { chest, kind: 'smelter', product: 'minecraft:iron_ingot', collected: 3 } } };
    fake.emit(event); await life.whenIdle();
    fake.emit(event); await life.whenIdle();
    expect(life.supplies()?.workshops?.[0]).toMatchObject({ pending: false, runs: 1, ingots: 3 });
    expect(life.supplies({ position: { x: 0, y: 64, z: 0 }, dimension: 'minecraft:overworld', worldId: 'other' })).toBeUndefined();
    await life.dispose();
  });

  it.each(['ok', 'wrong coordinates', 'no site', 'occupied'])('pins the chosen chest and only remembers verified results (%s)', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const worldId = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(worldId);
    value.home = { ...value.home, bed: [3, 64, 3], builtAt: 'today', checkedTick: 0 };
    await writeFile(join(root, worldId + '.json'), JSON.stringify(value));
    const fake = world({ inventory: { 'minecraft:chest': 1, 'minecraft:hopper': 1, 'minecraft:lever': 1,
      'minecraft:cobblestone': 3, 'minecraft:bread': 4 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    life.setEnabled(true);
    await life.whenIdle();
    life.ask({ kind: 'station', chest: null }, 'collectionStation');
    await life.whenIdle();
    const site = fake.dos().at(-1)!;
    expect(site).toMatchObject({ skill: 'station_survey', args: { x: 3, y: 64, z: 3 } });
    const chest = [13, 64, 1];
    fake.emit({ type: 'done', skill: site.skill, taskId: site.taskId, outcome: mode === 'no site'
      ? { ok: false, kind: 'target', reason: 'station_no_site' } : { ok: true, progress: true, facts: { chest } } });
    await life.whenIdle();
    if (mode !== 'no site') {
      const build = fake.dos().at(-1)!;
      expect(build).toMatchObject({ skill: 'collection_station', args: { x: 13, y: 64, z: 1 } });
      expect(life.view().request).toMatchObject({ status: 'running', request: { chest, automatic: true } });
      fake.emit({ type: 'done', skill: build.skill, taskId: build.taskId, outcome: mode === 'occupied'
        ? { ok: false, kind: 'target', reason: 'station_occupied' }
        : { ok: true, progress: true, facts: { chest: mode === 'ok' ? chest : [23, 64, 1], tested: true } } });
      await life.whenIdle();
    }
    expect(life.memory()?.production?.collector).toEqual(mode === 'ok' ? chest : undefined);
    expect(life.view().request?.status).toBe(mode === 'ok' ? 'completed' : 'failed');
    expect(fake.dos().filter(step => step.skill === 'station_survey')).toHaveLength(1);
    await life.dispose();
  });
});

describe('bread held in her own hut', () => {
  it('keeps ready food distinct from raw fish, meat, unbaked wheat and unsuitable raw chicken', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const fake = world({ bed: undefined, inventory: { 'minecraft:cooked_rabbit': 1, 'minecraft:rabbit': 2, 'minecraft:bread': 2,
      'minecraft:cod': 1, 'minecraft:apple': 1, 'minecraft:chicken': 3, 'minecraft:wheat': 12, 'minecraft:hay_block': 3,
      'minecraft:white_wool': 2, 'minecraft:brown_wool': 1, 'minecraft:string': 3 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    life.setEnabled(true); await life.whenIdle();
    try {
      expect(life.supplies()).toMatchObject({ food: 7, bread: 2,
        provisions: { ready: 4, raw: 6, wheat: 12, bales: 3, growing: null },
        bedding: { matchingWool: 2, string: 3 } });
    } finally { await life.dispose(); }
  });

  it('credits actual deposits and reconciles a short withdrawal after reloading the same world', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const worldId = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(worldId);
    value.home = { ...value.home, bed: [3, 64, 3], chest: [4, 64, 3], furnace: [4, 64, 2], builtAt: 'today', checkedTick: 0 };
    value.farm = { centre: [6, 63, 3], tendedDay: 1, lastHarvest: 1 };
    await writeFile(join(root, worldId + '.json'), JSON.stringify(value));
    const kit = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:oak_log': 20 };
    const fake = world({ inventory: { ...kit, 'minecraft:bread': 6 } });
    const create = async () => {
      const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
      life.setEnabled(true); await life.whenIdle(); return life;
    };
    const first = await create();
    const store = fake.dos().at(-1)!;
    expect(store).toMatchObject({ skill: 'chest_store', args: { count: 3, items: ['minecraft:bread'] } });
    fake.set({ inventory: { ...kit, 'minecraft:bread': 4 } });
    fake.emit({ type: 'done', taskId: store.taskId, skill: store.skill,
      outcome: { ok: true, progress: true, facts: { chest: [4, 64, 3], moved: 2 } } });
    await first.whenIdle();
    expect(first.supplies()).toMatchObject({ food: 4, bread: 4, storedBread: 2 });
    await first.dispose();
    fake.set({ inventory: {}, food: 9 });
    const second = await create();
    const take = fake.dos().at(-1)!;
    expect(take).toMatchObject({ skill: 'chest_take', args: { items: ['minecraft:bread'], count: 2 } });
    fake.set({ inventory: { 'minecraft:bread': 1 } });
    fake.emit({ type: 'done', taskId: take.taskId, skill: take.skill,
      outcome: { ok: true, progress: true, facts: { chest: [4, 64, 3], moved: 1 } } });
    await second.whenIdle();
    expect(second.supplies()).toMatchObject({ food: 1, bread: 1, storedBread: 0 });
    expect(fake.dos().at(-1)!.skill).toBe('eat');
    await second.dispose();
  });
  it('checks the forest on arrival even when a previous trip ended there and the hut has no trees (201324950)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    const origin: Pos = [1, 63, 0], at: Pos = [49, 67, 22];
    value.home = { ...value.home, origin, facing: 'north', inside: [3, 64, 2], bed: [3, 64, 3],
      chest: [4, 64, 3], furnace: [4, 64, 2], craftingTable: [5, 64, 3], builtAt: 'today', checkedTick: 0,
      renovation: { site: origin, style: 'hip', wing: '', span: 0, stage: 1, target: 2, needs: { log: 4, stone: 9 },
        total: 21, placed: 0, state: 'supplies', inspected: 0, advanced: 0 } };
    value.farm = { centre: [9, 63, 3], tendedDay: 1, lastHarvest: 1, growing: 5 };
    value.stats = { ...value.stats, nights: 2, harvests: 1, built: 1 };
    value.explore = { yaw: 30, trips: 2, at };
    value.blocked.chop_tree = { count: 3, until: Date.now() + 600_000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ inventory: { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:bread': 3,
      'minecraft:torch': 8, 'minecraft:wooden_hoe': 1 }, pickUses: 120 });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip).toMatchObject({ skill: 'explore', args: { seekTrees: true } });
      fake.set({ at });
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'explore', outcome: { ok: true, progress: true, facts: { at, yaw: -65 } } });
      await life.whenIdle();
      // The tier-two wood reserve now precedes renovation supplies.
      expect(fake.dos().at(-1)).toMatchObject({ skill: 'chop_tree', args: { radius: 40 } });
      expect(life.memory()?.home.timberDay).toBe(1);
    } finally { await life.dispose(); }
  });

  it('takes one early stroll then heads indoors, even after reopening the world (1904769886)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, origin: [1, 63, 0], inside: [3, 64, 2], facing: 'north', builtAt: 'today',
      bed: [3, 64, 3], door: [3, 64, 0], furnace: [2, 64, 2], chest: [4, 64, 3], checkedTick: 0 };
    value.farm = { centre: [9, 63, 3], tendedDay: 1, lastHarvest: 1, growing: 5 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: value.home.inside, inventory: { 'minecraft:bread': 3, 'minecraft:oak_log': 16,
      'minecraft:hopper': 3, 'minecraft:stone_pickaxe': 1,
      'minecraft:stone_sword': 1, 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 8, 'minecraft:iron_sword': 1, 'minecraft:shield': 1, 'minecraft:iron_pickaxe': 1, 'minecraft:iron_chestplate': 1, 'minecraft:iron_helmet': 1, 'minecraft:iron_leggings': 1, 'minecraft:iron_boots': 1, 'minecraft:water_bucket': 1 } });
    const next = async () => {
      const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
      try {
        life.setEnabled(true); await life.whenIdle();
        return fake.dos().at(-1);
      } finally { await life.dispose(); }
    };
    fake.set({ time: { ...daylight(1000), timeOfDay: 8892 } });
    expect(await next()).toMatchObject({ skill: 'rest', args: { x: 3, y: 64, z: 0 } });
    fake.set({ time: daylight(1200), food: 16 });
    expect(await next()).toMatchObject({ skill: 'rest' });
    fake.set({ food: 20 });
    expect(await next()).toMatchObject({ skill: 'wander' });
    fake.set({ at: [10, 64, 5] });
    expect(await next()).toMatchObject({ skill: 'go_to', args: { x: 3, y: 64, z: 2, reach: 0 } });
    fake.set({ at: value.home.inside });
    expect(await next()).toMatchObject({ skill: 'rest' });
  });

  it('allows one early recheck of the first plot per hungry morning even after a restart (575133519)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, origin: [-415, 89, -113], inside: [-415, 90, -111],
      door: [-415, 90, -113], facing: 'north', builtAt: 'today', checkedTick: 864_000 };
    value.blocked['farm:new'] = { count: 6, until: Date.now() + 21 * 60_000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [-415, 90, -111], sky: false, health: 7, food: 2, bed: undefined, time: daylight(866_000),
      inventory: { 'minecraft:wheat_seeds': 1, 'minecraft:wooden_hoe': 1, 'minecraft:stone_pickaxe': 1 } }, []);
    const open = async () => {
      const service = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
      service.setEnabled(true); await service.whenIdle();
      return service;
    };
    const first = await open();
    try {
      const trip = fake.dos().at(-1)!;
      expect(trip).toMatchObject({ skill: 'farm', args: { findShore: true } });
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'farm',
        outcome: { ok: true, progress: false, facts: { tilled: 0, sown: 0, harvested: 0 } } });
      await first.whenIdle();
      expect(fake.dos().at(-1)!.skill).not.toBe('farm');
      expect(first.memory()?.farm).toBeFalsy();
    } finally { await first.dispose(); }
    const sameDay = await open();
    try { expect(fake.dos().at(-1)!.skill).not.toBe('farm'); } finally { await sameDay.dispose(); }
    fake.set({ time: daylight(890_000), threats: [{ type: 'minecraft:creeper', distance: 13, hidden: true }] });
    const unsafe = await open();
    try {
      expect(fake.dos().at(-1)!.skill).not.toBe('farm');
      expect(unsafe.memory()?.blocked['farm:new']?.until).toBeGreaterThan(Date.now());
    } finally { await unsafe.dispose(); }
    fake.set({ threats: [] });
    const tomorrow = await open();
    try { expect(fake.dos().at(-1)!.skill).toBe('farm'); } finally { await tomorrow.dispose(); }
  });

  it.each([true, false])('only moves an exhausted, steep field after a local sowing receipt (planted %s)', async planted => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, builtAt: 'today', inside: [0, 65, 2], origin: [0, 64, 0],
      craftingTable: [1, 65, 1], facing: 'north', door: [0, 65, 0], checkedTick: 150_000 };
    value.farm = { centre: [8, 46, -10], tendedDay: 6, lastHarvest: 6, growing: 0, checkedTick: 126_000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [0, 65, 2], sky: false, threats: [], bed: undefined, health: 1, food: 0, time: daylight(152_000),
      inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 4, 'minecraft:wheat': 1 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip).toMatchObject({ skill: 'farm', args: { x: 0, y: 64, z: 2, localPlot: true } });
      const facts = planted ? { firstSown: [-7, 64, 5], sown: 3, growing: 3, cropAge: 0, skipped: 0 }
        : { tilled: 1, sown: 0, skipped: 0 };
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'farm', outcome: { ok: true, progress: true, facts } });
      await life.whenIdle();
      expect(life.memory()?.farm).toMatchObject(planted
        ? { centre: [-7, 64, 5], tendedDay: 7, lastHarvest: 0, growing: 3, checkedTick: 152_000 }
        : { centre: [8, 46, -10], tendedDay: 6, lastHarvest: 6, growing: 0, checkedTick: 126_000 });
      expect(fake.dos().filter(d => d.skill === 'farm')).toHaveLength(1);
    } finally { await life.dispose(); }
  });

  it('records an interrupted trip to her own field before cancelling the live task (1553755893)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, builtAt: 'today', inside: [0, 65, 2], origin: [0, 64, 0],
      craftingTable: [1, 65, 1], facing: 'north', door: [0, 65, 0], checkedTick: 150_000 };
    value.farm = { centre: [8, 47, -10], tendedDay: 6, lastHarvest: 0, growing: 1 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [0, 65, 2], sky: false, threats: [], bed: undefined, food: 12, time: daylight(152_000),
      inventory: { 'minecraft:wooden_hoe': 1 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip.skill).toBe('farm');
      const threats = [{ type: 'minecraft:creeper', distance: 6.5, hidden: true }];
      fake.set({ at: [0, 64, -4], time: daylight(152_062), threats, sky: true });
      fake.emit({ type: 'danger', health: 20, hurt: false, threats });
      await life.whenIdle();
      const back = fake.dos().at(-1)!;
      expect(back.skill).toBe('flee');
      expect(life.memory()?.farm).toMatchObject({ retreat: { tick: 152_062, day: 7, count: 1 }, tendedDay: 6, lastHarvest: 0 });
      fake.set({ at: [0, 65, 2], time: daylight(152_150), threats: [], sky: false });
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'farm', outcome: { ok: false, kind: 'interrupted', reason: 'cancelled' } });
      fake.emit({ type: 'done', taskId: back.taskId, skill: 'flee', outcome: { ok: true, progress: true } });
      await life.whenIdle();
      expect(fake.dos().filter(d => d.skill === 'farm')).toHaveLength(1);
      expect(life.memory()?.farm?.retreat?.count).toBe(1);
    } finally { await life.dispose(); }
  });

  it('honours a native field warning even with no threat in sight and checks again once it expires', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, builtAt: 'today', inside: [0, 65, 2], origin: [0, 64, 0],
      craftingTable: [1, 65, 1], facing: 'north', door: [0, 65, 0], checkedTick: 150_000 };
    value.farm = { centre: [8, 61, -9], tendedDay: 6, lastHarvest: 5, growing: 4 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [0, 65, 2], sky: false, threats: [], food: 15, health: 2, time: daylight(152_000),
      inventory: { 'minecraft:wheat': 2, 'minecraft:wooden_hoe': 1 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip.skill).toBe('farm');
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'farm',
        outcome: { ok: false, kind: 'interrupted', reason: 'field_guarded' } });
      await life.whenIdle();
      expect(life.memory()?.farm).toMatchObject({ guardedTick: 152_000, tendedDay: 6, lastHarvest: 5 });
      for (const tick of [152_100, 152_200]) {
        const rest = fake.dos().at(-1)!;
        expect(rest.skill).toBe('rest');
        fake.set({ time: daylight(tick) });
        fake.emit({ type: 'done', taskId: rest.taskId, skill: 'rest', outcome: { ok: true, progress: false } });
        await life.whenIdle();
      }
      const retry = fake.dos().at(-1)!;
      expect(retry.skill).toBe('farm');
      fake.emit({ type: 'done', taskId: retry.taskId, skill: 'farm',
        outcome: { ok: true, progress: true, facts: { harvested: 2, sown: 2, growing: 4 } } });
      await life.whenIdle();
      expect(life.memory()?.farm?.guardedTick).toBeUndefined();
      expect(life.memory()?.farm).toMatchObject({ tendedDay: 7, lastHarvest: 7 });
    } finally { await life.dispose(); }
  });

  it.each([false, true])('keeps only a verified planting after an interrupted walk back (verified %s)', async verified => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, builtAt: 'today', inside: [0, 65, 2], origin: [0, 64, 0],
      craftingTable: [1, 65, 1], facing: 'north', door: [0, 65, 0], checkedTick: 150_000 };
    value.farm = { centre: [8, 46, -10], tendedDay: 6, lastHarvest: 6, growing: 0, checkedTick: 126_000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [0, 65, 2], sky: false, food: 0, health: 1, time: daylight(152_000),
      threats: [{ type: 'minecraft:skeleton', distance: 12, at: [2, 54, -1], hidden: true, terrainScreen: true }],
      inventory: { 'minecraft:wooden_hoe': 1, 'minecraft:wheat_seeds': 1 } });
    const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip).toMatchObject({ skill: 'farm', args: { localPlot: true, returnHome: { x: 0, y: 65, z: 2 } } });
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'farm',
        outcome: { ok: false, kind: 'interrupted', reason: 'garden_unsafe',
          facts: { firstSown: [3, 64, 9], sown: 1, growing: 1, cropAge: 0, skipped: 0, ...(verified && { returned: false }) } } });
      await life.whenIdle();
      expect(life.memory()?.farm).toMatchObject(verified ? { centre: [3, 64, 9], growing: 1, checkedTick: 152_000 }
        : { centre: [8, 46, -10], growing: 0, checkedTick: 126_000 });
      expect(life.memory()?.stats.harvests).toBe(0);
    } finally { await life.dispose(); }
  });

  it('uses a blocked hut’s rear exit only once a day, even across a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, inside: [3, 64, 2], bed: [3, 64, 3], chest: [4, 64, 3],
      furnace: [4, 64, 2], craftingTable: [5, 64, 3], builtAt: 'today', checkedTick: 0,
      origin: [3, 63, 0], door: [3, 64, 0], facing: 'north',
      survey: { site: [3, 63, 0], base: [[2, 1, 4, 1, 'oak_door'], [2, 2, 4, 1, 'oak_door']], additions: [] } };
    value.farm = { centre: [9, 63, 3], tendedDay: 0, lastHarvest: 0, growing: 5 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ at: [3, 64, 2], sky: false, food: 17, health: 18, inventory: { 'minecraft:bread': 5 },
      threats: [{ type: 'minecraft:pillager', at: [3, 64, 0], hidden: true, distance: 2.6 }] });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    const advance = async (life: MinecraftLifeService, tick: number, day = 1) => {
      const task = fake.dos().at(-1)!;
      expect(task.skill).toBe('rest');
      fake.set({ time: { tick, day, timeOfDay: 2000 + tick % 24000, raining: false, thundering: false } });
      fake.emit({ type: 'done', taskId: task.taskId, skill: 'rest', outcome: { ok: true, progress: false } });
      await life.whenIdle();
    };
    const life = new MinecraftLifeService(opts);
    try {
      life.setEnabled(true); await life.whenIdle();
      await advance(life, 300); await advance(life, 600);
      const trip = fake.dos().at(-1)!;
      expect(trip.skill).toBe('rear_exit');
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'rear_exit', outcome: { ok: true, progress: true,
        facts: { site: value.home.origin, houseBlocks: value.home.survey!.base, at: [3, 64, 12] } } });
      await life.whenIdle();
    } finally { await life.dispose(); }
    const reopened = new MinecraftLifeService(opts);
    try {
      reopened.setEnabled(true); await reopened.whenIdle();
      await advance(reopened, 900); await advance(reopened, 1200);
      expect(fake.dos().at(-1)!.skill).toBe('rest');
      await advance(reopened, 24000, 2); await advance(reopened, 24300, 2); await advance(reopened, 24600, 2);
      expect(fake.dos().at(-1)!.skill).toBe('rear_exit');
    } finally { await reopened.dispose(); }
  });

  it('does not reopen an empty quarry after a restart or count clay as stone', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, inside: [3, 64, 2], bed: [3, 64, 3], chest: [4, 64, 3],
      craftingTable: [5, 64, 3], builtAt: 'today', checkedTick: 0 };
    value.farm = { centre: [9, 63, 3], tendedDay: 4, lastHarvest: 3, growing: 9 };
    value.stoneSearchDay = 2;
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ time: { day: 4, tick: 74000, timeOfDay: 2000, raining: false, thundering: false },
      at: [3, 64, 2], stoneUses: 53, inventory: { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 3,
        'minecraft:oak_log': 6, 'minecraft:wooden_hoe': 1, 'minecraft:terracotta': 40 } },
    [{ block: 'minecraft:chest', at: [4, 64, 3] }]);
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    const life = new MinecraftLifeService(opts);
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip).toMatchObject({ skill: 'mine', args: { quarry: true } });
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'mine',
        outcome: { ok: true, progress: false, facts: { gained: 0, returned: true } } });
      await life.whenIdle();
    } finally { await life.dispose(); }
    const reopened = new MinecraftLifeService(opts);
    try {
      reopened.setEnabled(true); await reopened.whenIdle();
      expect(reopened.memory()).toMatchObject({ quarryDay: 4, quarryMisses: 1, stoneSearchDay: 2 });
      expect(fake.dos().filter(call => call.args?.quarry)).toHaveLength(1);
    } finally { await reopened.dispose(); }
  });

  it('keeps the daily stone trip across restarts and lets her mine at the new spot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    value.home = { ...value.home, inside: [3, 64, 2], bed: [3, 64, 3], chest: [4, 64, 3],
      furnace: [4, 64, 2], craftingTable: [5, 64, 3], builtAt: 'today', checkedTick: 0 };
    value.farm = { centre: [9, 63, 3], tendedDay: 1, lastHarvest: 1, growing: 5 };
    value.blocked.mine = { count: 1, until: Date.now() + 600_000 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const fake = world({ inventory: { 'minecraft:wooden_pickaxe': 1, 'minecraft:bread': 3, 'minecraft:stick': 4,
      'minecraft:wooden_hoe': 1, 'minecraft:oak_log': 12 } });
    const opts = { server: fake.server, memoryDirectory: root, pumpMs: 60_000 };
    const life = new MinecraftLifeService(opts);
    try {
      life.setEnabled(true); await life.whenIdle();
      const trip = fake.dos().at(-1)!;
      expect(trip).toMatchObject({ skill: 'explore', args: { distance: 64 } });
      const at: Pos = [60, 65, 2];
      fake.set({ at });
      fake.emit({ type: 'done', taskId: trip.taskId, skill: 'explore', outcome: { ok: true, progress: true, facts: { at, yaw: -88 } } });
      await life.whenIdle();
      expect(fake.dos().at(-1)).toMatchObject({ skill: 'mine', args: { radius: 24 } });
    } finally { await life.dispose(); }
    const reopened = new MinecraftLifeService(opts);
    try {
      reopened.setEnabled(true); await reopened.whenIdle();
      expect(reopened.memory()?.stoneSearchDay).toBe(1);
      expect(reopened.memory()?.ironSearchDay).toBeUndefined();
    } finally { await reopened.dispose(); }
  });

  it('flushes the actual underground position before pause and starts the walk home after reopening', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deskpet-life-')); roots.push(root);
    const id = '11111111-1111-4111-8111-111111111111';
    const value = freshMemory(id);
    const home: Pos = [3, 64, 3];
    value.home = { ...value.home, bed: home, chest: [4, 64, 3], furnace: [4, 64, 2],
      craftingTable: [5, 64, 3], builtAt: 'today', checkedTick: 0 };
    value.ironSearchDay = 1;
    value.farm = { centre: [6, 63, 3], tendedDay: 1, lastHarvest: 1 };
    await writeFile(join(root, id + '.json'), JSON.stringify(value));
    const inventory = { 'minecraft:stone_pickaxe': 1, 'minecraft:stone_sword': 1, 'minecraft:oak_log': 20,
      'minecraft:bread': 3, 'minecraft:torch': 8 };
    const fake = world({ inventory, pickUses: 120 });
    const create = async () => {
      const life = new MinecraftLifeService({ server: fake.server, memoryDirectory: root, pumpMs: 60_000 });
      life.setEnabled(true); await life.whenIdle(); return life;
    };
    const first = await create();
    const trip = fake.dos().at(-1)!;
    expect(trip.skill).toBe('prospect_iron');
    const trail: Pos[] = [[15, 64, 3], [16, 63, 3], [17, 62, 3]];
    fake.set({ at: [17, 62, 3], sky: false, threats: [{ type: 'minecraft:zombie', distance: 7, hidden: true }], task: { taskId: trip.taskId, skill: trip.skill, mine: {
      home, trail, steps: 2, dug: 4, lamps: 1, raw: 0, why: 'working', returned: false,
    } } });
    fake.emit({ type: 'danger', health: 20, hurt: false, threats: [{ type: 'minecraft:zombie', distance: 7 }] });
    await first.whenIdle();
    const frame = { position: { x: 16.8, y: 63, z: 3.2 }, dimension: 'minecraft:overworld', worldId: id };
    expect(fake.requests.some(r => r.op === 'cancel')).toBe(false);
    expect(first.supplies(frame)?.mine?.step).toBe(1);
    expect(first.supplies({ ...frame, worldId: 'different' })).toBeUndefined();
    expect(first.supplies({ ...frame, dimension: 'minecraft:the_nether' })?.mine).toBeUndefined();
    expect(first.supplies()?.mine).toMatchObject({ status: 'working', step: 2, elevations: [64, 63, 62] });
    // There is one more step between the last observation and a real player save.
    const saved: Pos[] = [...trail, [18, 61, 3]];
    const request = fake.server.lifeRequest;
    fake.server.lifeRequest = async input => {
      const reply = await request(input);
      if (input.op !== 'remove' || !reply.state?.task?.mine) return reply;
      const { task } = reply.state;
      return { ...reply, departed: { ...reply.state, at: [18, 61, 3],
        task: { ...task, mine: { ...reply.state.task.mine, trail: saved, steps: 3 } } } };
    };
    first.setEnabled(false);
    await first.dispose();
    expect(fake.requests.filter(r => r.op === 'remove')).toHaveLength(1);
    fake.set({ at: [18, 61, 3], task: undefined });
    const second = await create();
    expect(fake.dos().at(-1)).toMatchObject({ skill: 'prospect_iron', args: { returning: true, trail: saved } });
    expect(second.memory()?.mine?.trips).toBe(0);
    await second.dispose();
  });

});
