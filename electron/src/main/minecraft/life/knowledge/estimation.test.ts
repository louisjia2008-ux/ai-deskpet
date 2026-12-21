// @vitest-environment node
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { decide, type BrainInput } from '../brain';
import { context } from '../brain/context';
import { veto } from '../brain/plan/shield';
import { freshMemory } from '../memory';
import { entities, features } from './features';
import { consolidate } from './organize';
import { emptyJournal, emptyKnowledge } from './schema';
import { KnowledgeSession } from './session';
import { adjust, exposure, mechanical } from './shadow';
import { KnowledgeStore } from './store';

function input(alternative = false): BrainInput {
  return { now: 1, memory: freshMemory('unit'), request: null, ownerFresh: false,
    obs: { present: true, health: 20, food: 20, sky: true,
      inventory: alternative ? { 'minecraft:oak_planks': 4, 'minecraft:wheat': 4 } : {}, threats: [],
      time: { tick: 500, day: 1, timeOfDay: 1000, raining: false, thundering: false } } };
}

function run(session: KnowledgeSession, state: BrainInput, times: number, ok: boolean) {
  const actions = [];
  for (let i = 0; i < times; i++) {
    const taskId = String(i), choice = session.choose(state);
    expect(veto(context(state), choice)).toBeNull();
    actions.push(choice.key);
    session.start(choice, taskId, state.obs);
    session.event({ type: 'done', taskId, skill: choice.call.skill, outcome: { ok, progress: ok }, elapsedTicks: 30 }, state.obs);
  }
  return new Set(actions);
}

async function trained() {
  const file = join(mkdtempSync(join(tmpdir(), 'mc-assess-')), 'knowledge.json');
  const store = new KnowledgeStore(file, false);
  const proposing = new KnowledgeSession(store, true);
  expect(run(proposing, input(), 6, false)).toEqual(new Set(['chop_tree']));
  await store.save(proposing.journal);
  expect(store.current.rules[0]).toMatchObject({ status: 'candidate', target: 'success' });
  const shadow = new KnowledgeSession(store, true);
  run(shadow, input(), 6, true);
  expect(run(shadow, input(true), 3, false)).toEqual(new Set(['chop_tree']));
  expect(shadow.journal.applied).toBe(0);
  expect(shadow.journal.choices).toContainEqual(expect.objectContaining({
    alternative: expect.objectContaining({ method: 'craft:minecraft:crafting_table' }), count: 3,
  }));
  await store.save(shadow.journal);
  expect(store.current.rules[0]).toMatchObject({ status: 'active', shadow: { trials: 9, kept: 6, keptAdverse: 0, adverse: 3 } });
  return { store, file };
}

test('only a promoted rule changes the winner, and worsening after a switch triggers demotion', async () => {
  const { store, file } = await trained();
  const live = new KnowledgeSession(store, true);
  expect(run(live, input(), 1, true)).toEqual(new Set(['chop_tree']));
  expect(run(live, input(true), 8, false)).toEqual(new Set(['craft:minecraft:crafting_table']));
  expect(live.journal).toMatchObject({ applied: 1, altered: 8, redirected: [{ stats: { trials: 8, adverse: 8, timed: 0 } }] });
  const frozen = new KnowledgeSession(new KnowledgeStore(file, true), true), bytes = readFileSync(file);
  expect(run(frozen, input(true), 1, false)).toEqual(new Set(['craft:minecraft:crafting_table']));
  await frozen.store.save(frozen.journal);
  expect(readFileSync(file)).toEqual(bytes);
  await store.save(live.journal);
  expect(store.current.changes.at(-1)).toMatchObject({ demoted: 1, worse: 1 });
  expect(store.current.rules.find(r => r.when.method === 'chop_tree')).toMatchObject({
    status: 'demoted', applied: { trials: 9, adverse: 8, timed: 1 },
  });
  expect(live.choose(input(true))).toStrictEqual(decide(input(true)));
});

test('an active lesson cannot affect requests, owner presence, a blocked method or a shield veto', async () => {
  const { store } = await trained();
  const live = new KnowledgeSession(store, true);
  const owner = input(true);
  owner.obs.owner = { name: 'owner', mode: 'survival', dimension: 'minecraft:overworld', at: [0, 0, 0] };
  const request = input(true);
  request.request = { kind: 'logs', count: 1 };
  const thunder = input(true);
  thunder.obs.time.thundering = true;
  const night = input(true);
  night.obs.time.timeOfDay = 14_000;
  const blocked = input(true);
  blocked.memory.blocked['craft:minecraft:crafting_table'] = { count: 3, until: 5000 };
  for (const state of [owner, request, { ...input(true), ownerFresh: true }, thunder, night])
    expect(live.choose(state)).toStrictEqual(decide(state));
  expect(live.journal.matches).toBe(0);
  expect(live.choose(blocked).key).not.toBe('craft:minecraft:crafting_table');
});

test('range comes from the versioned library, and exposure cannot subtract or stack risk', () => {
  const prior = { p: 0.5, ticks: 250, risk: 0.6 };
  const skeleton = { type: 'minecraft:skeleton', distance: entities.get('minecraft:skeleton')!.range! };
  const creeper = { type: 'minecraft:creeper', distance: 2 * entities.get('minecraft:creeper')!.explosionRadius! };
  for (const t of [skeleton, creeper]) {
    const atEdge = exposure([t]);
    expect(atEdge).toBeGreaterThan(0);
    expect(exposure([{ ...t, distance: t.distance + 0.1 }])).toBe(0);
    expect(exposure([{ ...t, hidden: true, terrainScreen: true }])).toBe(0);
    expect(exposure([t, t])).toBe(atEdge);
    expect(mechanical(prior, atEdge).risk).toBeGreaterThan(prior.risk);
    expect(mechanical({ ...prior, risk: 0 }, atEdge).risk).toBe(0);
  }
  const data = emptyJournal();
  const obs = { ...input().obs, threats: [skeleton] };
  data.incidents.push({ kind: 'burst', features: features(obs, decide(input()), 'hut'), count: 5 });
  const rule = consolidate(emptyKnowledge(), { revision: 1, data }).rules[0]!;
  expect(adjust(prior, rule, 150).risk).toBeGreaterThan(prior.risk);
  expect(adjust(prior, { ...rule, factor: 0, confidence: 1 }, 150).risk).toBe(prior.risk / 2);
  expect(adjust(prior, { ...rule, when: { ...rule.when, mob: creeper.type, distance: 'far' } }, 150)).toBe(prior);
  expect(adjust(prior, { ...rule, status: 'review' }, 150)).toBe(prior);
  expect(adjust(prior, { ...rule, target: 'ticks', factor: 0.8, confidence: 1 }, 150))
    .toEqual({ ...prior, ticks: 220 });
});
