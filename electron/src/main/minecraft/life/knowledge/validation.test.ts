// @vitest-environment node
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { condition, type Features } from './features';
import { consolidate } from './organize';
import { blankStats, emptyKnowledge, emptyJournal, limit, type Journal, type Knowledge, type Stats } from './schema';
import { KnowledgeStore } from './store';
import { usable } from './validation';

const feature: Features = { skill: 'mine', method: 'iron:mine', need: 'iron', terrain: 'open', biome: 'minecraft:plains',
  light: 'bright', time: 'morning', health: 'fit', distance: null, mob: null, armor: 'light', shield: false, weapon: 'stone' };
const timing = (n: number, error: number) => ({ trials: n, kept: n, timed: n, ratioSum: n * 70, priorError: n * 50, ruleError: error });
const step = (k: Knowledge, data: Journal) => consolidate(k, { data, revision: k.revision + 1 });

function propose(target: 'success' | 'ticks' | 'risk') {
  const harm = target === 'risk';
  const features: Features = harm ? { ...feature, mob: 'minecraft:skeleton', distance: 'far' } : feature;
  const data = emptyJournal();
  data.incidents.push({ kind: harm ? 'burst' : 'failure', features, count: limit.minimum });
  if (target === 'ticks') data.trials.push({ when: condition(features), stats: { ...blankStats(), ...timing(8, 100) } });
  const k = step(emptyKnowledge(), data);
  expect(k.rules[0]).toMatchObject({ target, status: 'candidate', shadow: blankStats() });
  return k;
}

function results(k: Knowledge, stats: Partial<Stats>, redirected = false) {
  const data = emptyJournal();
  data[redirected ? 'redirected' : 'trials'].push({ when: k.rules[0]!.when, stats: { ...blankStats(), ...stats } });
  return step(k, data);
}

test('only held-out completed work with a material reduction in error qualifies for timing changes', () => {
  const k = propose('ticks');
  expect(results(k, timing(4, 0)).rules[0]!.status).toBe('candidate');
  expect(results(k, timing(5, 226)).rules[0]!.status).toBe('candidate');
  expect(results(k, { ...timing(5, 0), priorError: 0 }).rules[0]!.status).toBe('candidate');
  const active = results(k, timing(5, 225));
  expect(active.changes.at(-1)).toMatchObject({ promoted: 1 });
  expect(usable(active.rules[0]!, active.revision)).toBe(true);
  const good = results(active, timing(20, 0));
  const bad = results(results(good, timing(3, 200)), timing(2, 100));
  expect(bad.rules[0]).toMatchObject({ status: 'demoted', applied: { timed: 25 }, shadow: blankStats() });
  expect(bad.changes.at(-1)).toMatchObject({ demoted: 1, worse: 1 });
  expect(results(bad, timing(1, 0)).rules[0]!.status).toBe('demoted');
  expect(results(bad, timing(5, 125)).rules[0]).toMatchObject({ status: 'active', applied: blankStats() });
});

const safer = { trials: 9, kept: 6, adverse: 3, keptAdverse: 1 };
test.each(['risk', 'success'] as const)('requires two observed cohorts to promote %s and monitors displaced outcomes', target => {
  const k = propose(target);
  expect(results(k, { trials: 9, kept: 9 }).rules[0]!.status).toBe('candidate');
  expect(results(k, { ...safer, keptAdverse: 2 }).rules[0]!.status).toBe('candidate');
  expect(results(k, { ...safer, keptAdverse: 3 }).rules[0]!.status).toBe('candidate');
  const active = results(k, safer);
  expect(active.rules[0]!.status).toBe('active');
  const worse = results(active, { trials: 8, adverse: 6 }, true);
  expect(worse.rules[0]).toMatchObject({ status: 'demoted', applied: { trials: 8, adverse: 6, timed: 0 } });
  expect(worse.changes.at(-1)).toMatchObject({ demoted: 1, worse: 1 });
  expect(worse.samples[0]!.stats.trials).toBe(9);
});

test('demotes without confirmation, eventually retires, and will not read a forged active flag', () => {
  const k = propose('ticks');
  const file = join(mkdtempSync(join(tmpdir(), 'mc-validation-')), 'knowledge.json');
  const forged = { ...k.rules[0]!, status: 'active' as const };
  writeFileSync(file, JSON.stringify({ ...k, rules: [forged] }));
  expect(usable(forged, k.revision)).toBe(false);
  expect(() => new KnowledgeStore(file, true)).toThrow();
  let book = results(k, timing(5, 150));
  for (let age = 0; age < limit.halfLife * 2; age++) book = step(book, emptyJournal());
  expect(book.rules[0]).toMatchObject({ status: 'demoted' });
  expect(book.changes.at(-1)).toMatchObject({ demoted: 1, unconfirmed: 1 });
  while (book.revision <= limit.expiry) book = step(book, emptyJournal());
  expect(book.rules).toEqual([]);
});
