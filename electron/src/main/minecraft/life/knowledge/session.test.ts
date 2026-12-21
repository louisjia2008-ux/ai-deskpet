// @vitest-environment node
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { decide, type BrainInput, type Intention } from '../brain';
import { freshMemory } from '../memory';
import { KnowledgeSession } from './session';
import { KnowledgeStore } from './store';
import { knowledgeSchema } from './schema';

const ready = (): BrainInput => ({
  now: 1, memory: freshMemory('unit'), request: null, ownerFresh: false,
  obs: { present: true, health: 20, food: 20, sky: true, inventory: {}, threats: [],
    time: { tick: 500, day: 1, timeOfDay: 1000, raining: false, thundering: false } },
});

test('uses only matching completions, organizes at sleep and end, and keeps stored lessons outside the map', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mc-sleep-')), 'knowledge.json');
  const store = new KnowledgeStore(file, false), session = new KnowledgeSession(store);
  const input = ready(), { obs } = input;
  session.observe(obs);
  for (let i = 0; i < 3; i++) {
    const action = session.choose(input);
    session.start(action, 'private', obs);
    const done = { type: 'done' as const, taskId: 'private', skill: action.call.skill, outcome: { ok: false } };
    session.event({ ...done, taskId: 'unrelated' }, obs);
    session.event(done, obs);
    session.event(done, obs);
  }
  expect(session.journal.incidents[0]?.count).toBe(3);
  const sleep: Intention = { call: { skill: 'sleep' }, key: 'sleep', activity: 'sleep', label: '', why: '', priority: 50 };
  session.start(sleep, 'private', obs);
  session.event({ type: 'done', skill: 'sleep', taskId: 'private', outcome: { ok: true, progress: true } }, obs);
  await session.flush();
  expect(store.current.revision).toBe(1);
  expect(store.current.rules[0]).toMatchObject({ status: 'candidate', support: 3 });
  session.observe(obs);
  expect(session.choose(input)).toStrictEqual(decide(input));
  expect(session.journal.matches).toBe(1);
  expect(session.journal.choices).toHaveLength(1);
  expect(session.choose({ ...input, ownerFresh: true })).toStrictEqual(decide({ ...input, ownerFresh: true }));
  expect(session.journal.matches).toBe(1);
  await session.end();
  await session.end();
  const saved = readFileSync(file, 'utf8');
  expect(saved).not.toMatch(/unit|private|unrelated/u);
  expect(knowledgeSchema.parse(JSON.parse(saved)).revision).toBe(2);
});

test('keeps fatal skill attribution, including when an interruption precedes death', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mc-last-')), 'knowledge.json');
  const session = new KnowledgeSession(new KnowledgeStore(file, false), true);
  const input = ready(), action = session.choose(input);
  session.start(action, 'private', input.obs);
  session.event({ type: 'done', taskId: 'private', skill: action.call.skill, outcome: {
    ok: false, kind: 'interrupted', reason: 'died' } }, input.obs);
  session.event({ type: 'died', cause: 'fall', message: 'discard', at: [0, 0, 0], dimension: 'test' }, input.obs);
  expect(session.journal.incidents).toMatchObject([{ kind: 'death', count: 1, features: { skill: action.call.skill } }]);
  expect(session.journal.trials[0]?.stats.adverse).toBe(1);
});
