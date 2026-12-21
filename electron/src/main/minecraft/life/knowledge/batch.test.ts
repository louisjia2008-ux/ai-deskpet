// @vitest-environment node
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { segment, summarize } from './batch';
import { KnowledgeSession } from './session';
import { KnowledgeStore } from './store';
import { features } from './features';

function trial(file: string, frozen: boolean) {
  const session = new KnowledgeSession(new KnowledgeStore(file, frozen), true);
  session.journal.hits = 2;
  const vector = features({ present: true, time: { day: 1, tick: 0, timeOfDay: 0, raining: false, thundering: false } }, null, null);
  session.journal.incidents.push({ kind: 'death', features: vector, count: 1 });
  return segment(session);
}

test('a restart contributes two segments but a single consolidation, stale or frozen inputs never train', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mc-batch-')), 'knowledge.json');
  const parts = [trial(file, false), trial(file, false)];
  const book = new KnowledgeStore(file, false);
  expect(await summarize(book, parts)).toMatchObject({ hits: 4, deaths: 2, incidents: 2, entries: 1, revision: 1,
    changes: { added: 1, merged: 1, retired: 0 } });
  await expect(summarize(book, parts)).rejects.toThrow();
  const saved = readFileSync(file), mtime = statSync(file, { bigint: true }).mtimeNs;
  const frozen = new KnowledgeStore(file, true), part = trial(file, true);
  expect(part.data).toBeUndefined();
  const result = await summarize(frozen, [part, part]);
  expect(result).toMatchObject({ frozen: true, hits: 4, incidents: 2, before: result.after, revision: 1, changes: null });
  expect(statSync(file, { bigint: true }).mtimeNs).toBe(mtime);
  expect(readFileSync(file)).toEqual(saved);
  await expect(summarize(book, [part])).rejects.toThrow();
});
