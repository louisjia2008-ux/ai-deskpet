import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mergeJournals } from './organize';
import { type Journal, type Knowledge } from './schema';
import { KnowledgeSession } from './session';
import { KnowledgeStore } from './store';

function hash(book: Knowledge) {
  return createHash('sha256').update(JSON.stringify(book)).digest('hex');
}

export function batchSession(): KnowledgeSession | undefined {
  const file = process.env.DESKPET_BATCH_KNOWLEDGE;
  if (!file) return;
  const frozen = process.env.DESKPET_BATCH_FROZEN === '1';
  return new KnowledgeSession(new KnowledgeStore(file, frozen), true);
}

export function segment(session: KnowledgeSession) {
  const { journal, store } = session;
  const incidents = { death: 0, burst: 0, flee: 0, failure: 0 };
  for (const entry of journal.incidents) incidents[entry.kind] += entry.count;
  const switches = journal.choices.filter(c => !isDeepStrictEqual(c.chosen, c.alternative))
    .reduce((total, c) => total + c.count, 0);
  return {
    digest: hash(store.current), frozen: store.frozen, incidents, switches,
    hits: journal.hits, applied: journal.applied, matches: journal.matches,
    altered: journal.altered, mechanical: journal.mechanical,
    // A frozen evaluation emits counters only. Its evidence is never an input to the organizer.
    ...(store.frozen ? {} : { data: journal }),
  };
}

type Segment = ReturnType<typeof segment>;

export async function summarize(store: KnowledgeStore, parts: Segment[]) {
  const before = hash(store.current);
  if (!parts.length || parts.some(p => p.digest !== before || p.frozen !== store.frozen))
    throw new Error('本次运行期间常识文件或冻结设置变了，已停止整理。');
  if (!store.frozen) {
    const journals: Journal[] = parts.map(part => {
      if (!part.data) throw new Error('本次运行的学习记录不完整。');
      return part.data;
    });
    await store.save(mergeJournals(journals));
  }
  const total = (fn: (part: Segment) => number) => parts.reduce((s, p) => s + fn(p), 0);
  const k = store.current;
  const counts = { deaths: total(p => p.incidents.death), bursts: total(p => p.incidents.burst),
    failedEscapes: total(p => p.incidents.flee), failedMethods: total(p => p.incidents.failure) };
  return {
    ...counts, hits: total(p => p.hits), incidents: Object.values(counts).reduce((a, b) => a + b, 0),
    matches: total(p => p.matches), switches: total(p => p.switches), applied: total(p => p.applied),
    altered: total(p => p.altered), mechanical: total(p => p.mechanical),
    before, after: hash(k), frozen: store.frozen, revision: k.revision, entries: k.incidents.length,
    samples: k.samples.length, rules: k.rules.length, active: k.rules.filter(r => r.status === 'active').length,
    conflicts: k.rules.filter(r => r.status === 'review').length, changes: store.frozen ? null : k.changes.at(-1),
  };
}

/** Called by the batch parent only after it has verified inventory, time and continuity across restarts. */
export async function finishWorld(dir: string, restarted: boolean) {
  const session = batchSession();
  if (!session) throw new Error('没有指定常识文件。');
  const files = restarted ? ['before-restart.json', 'after-restart.json'] : ['report.json'];
  const parts = files.map(name => {
    const report = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (report.knowledge?.incidents.death !== report.deaths.length) throw new Error('死亡记录不一致，已停止整理。');
    return report.knowledge as Segment;
  });
  const summary = await summarize(session.store, parts);
  writeFileSync(join(dir, 'knowledge-summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
}
