// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { condition, type Features } from './features';
import { consolidate, mergeJournals } from './organize';
import { blankStats, emptyJournal, emptyKnowledge, evidence, knowledgeSchema, limit, type Journal } from './schema';
import { KnowledgeStore } from './store';
import mechanics from './mechanics.json';

const vector: Features = { skill: 'hunt', method: 'hunt:food', need: 'food', terrain: 'open', biome: 'minecraft:plains',
  light: 'bright', health: 'fit', time: 'day', distance: null, mob: null, weapon: 'stone', armor: 'none', shield: false };
function sample(count = 3, patch: Partial<Features> = {}): Journal {
  const features = { ...vector, ...patch };
  return { ...emptyJournal(), incidents: [{ kind: 'failure', features, count }],
    trials: [{ when: condition(features), stats: { ...blankStats(), trials: count + 5, adverse: count, timed: 5, ratioSum: 320 } }] };
}

test('merges exact vectors, preserves evidence, and never reprocesses an accepted batch', () => {
  const start = emptyKnowledge();
  const batch = { revision: 1, data: mergeJournals([sample(1), sample(1), sample(1, { time: 'dusk' })]) };
  const book = consolidate(start, batch);
  expect(start).toEqual(emptyKnowledge());
  expect(book.changes[0]).toMatchObject({ added: 2, merged: 1, proposed: 1, retired: 0 });
  expect(book.rules[0]).toMatchObject({ status: 'candidate', target: 'ticks', factor: 0.8, support: 3, shadow: blankStats() });
  expect(evidence(book, book.rules[0]!)).toHaveLength(2);
  expect(JSON.stringify(consolidate(book, batch))).toBe(JSON.stringify(book));
  const next = consolidate(book, { revision: 2, data: sample() });
  expect(next.incidents).toHaveLength(2);
  expect(next.rules[0]).toMatchObject({ support: 6, shadow: { timed: 5 } });
  expect(consolidate(next, batch)).toEqual(next);
  expect(() => consolidate(book, { ...batch, revision: 3 })).toThrow();
});

test('bounded evidence, bounded rules and bounded change history decay with the consolidation clock', () => {
  const parts: Journal[] = [];
  for (const { id: biome } of mechanics.biomes)
    for (const { id: mob } of mechanics.entities.slice(0, 8)) parts.push(sample(3, { biome, mob, distance: 'near' }));
  for (const { id: mob } of mechanics.entities)
    parts.push(sample(4, { mob, distance: 'far' }));
  let book = consolidate(emptyKnowledge(), { revision: 1, data: mergeJournals(parts) });
  expect(book.incidents).toHaveLength(limit.incidents);
  expect(book.rules).toHaveLength(limit.rules);
  expect(book.changes[0]!.weakRules).toBeGreaterThan(0);
  expect(book.changes[0]!.weakEvidence).toBeGreaterThan(0);
  const confidence = book.rules[0]!.confidence;
  for (let step = 1; step <= limit.expiry; step++) {
    book = consolidate(book, { revision: step + 1, data: emptyJournal() });
    if (step === limit.halfLife) expect(book.rules[0]!.confidence).toBeCloseTo(confidence / 2);
  }
  expect(book.changes).toHaveLength(limit.changes);
  expect(book.changes.at(-1)).toMatchObject({ staleRules: limit.rules, retired: limit.rules });
  expect(book.rules).toHaveLength(0);
  expect(book.incidents).toHaveLength(0);
  expect(book.samples).toHaveLength(0);
});

test('quarantines inconsistent blast attribution and rejects malformed or duplicated claims', () => {
  const saved = JSON.stringify(mechanics);
  const data = sample(3, { mob: 'minecraft:creeper', distance: 'far' });
  data.incidents[0]!.kind = 'burst';
  const book = consolidate(emptyKnowledge(), { revision: 1, data });
  expect(book.rules[0]).toMatchObject({ status: 'review', target: 'risk' });
  expect(book.changes[0]!.conflicts).toBe(1);
  expect(JSON.stringify(mechanics)).toBe(saved);
  expect(knowledgeSchema.safeParse({ ...book, gameVersion: 'old' }).success).toBe(false);
  expect(knowledgeSchema.safeParse({ ...book, rules: [...book.rules, ...book.rules] }).success).toBe(false);
  for (const patch of [{ factor: 2 }, { target: 'execute' }, { support: 4 }, { note: 'free text' }])
    expect(knowledgeSchema.safeParse({ ...book, rules: [{ ...book.rules[0], ...patch }] }).success).toBe(false);
});

test('freeze never touches files, including invalid and missing snapshots', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-lessons-')), file = join(dir, 'knowledge.json');
  expect(() => new KnowledgeStore(file, true)).toThrow();
  expect(readdirSync(dir)).toEqual([]);
  const store = new KnowledgeStore(file, false);
  await store.save(sample(), 1);
  const before = statSync(file, { bigint: true }).mtimeNs, bytes = readFileSync(file);
  await store.save(sample(), 1);
  const frozen = new KnowledgeStore(file, true);
  await frozen.save(sample());
  expect(frozen.current).toEqual(store.current);
  expect(statSync(file, { bigint: true }).mtimeNs).toBe(before);
  expect(readFileSync(file)).toEqual(bytes);
  expect(readdirSync(dir)).toEqual(['knowledge.json']);
  writeFileSync(file, '{}');
  expect(() => new KnowledgeStore(file, false)).toThrow();
  expect(() => new KnowledgeStore(file, true)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('{}');
});

test('the next full save survives a transient write failure and retains both batches exactly once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-disk-')), file = join(dir, 'knowledge.json');
  const store = new KnowledgeStore(file, false);
  mkdirSync(file);
  await expect(store.save(sample(), 1)).rejects.toThrow();
  renameSync(file, join(dir, 'obstacle'));
  await Promise.all([store.save(sample(), 2), store.save(sample(), 2)]);
  expect(new KnowledgeStore(file, true).current).toMatchObject({ revision: 2, incidents: [{ count: 6 }] });
  await expect(store.save(sample(), 4)).rejects.toThrow();
  expect(store.current.revision).toBe(2);
});
