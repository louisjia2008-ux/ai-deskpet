import { condition, entities, lowerBound, type Condition } from './features';
import { assess } from './validation';
import { addStats, blankStats, emptyJournal, journalSchema, key, knowledgeSchema, limit, signature,
  type Change, type Entry, type Journal, type Knowledge, type Rule, type Stats } from './schema';

const decay = (age: number) => 2 ** (-age / limit.halfLife);
const clip = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
const rounded = (v: number) => Math.round(v * 1000) / 1000;

export function mergeJournals(parts: Journal[]): Journal {
  const journal = emptyJournal();
  for (const part of parts) {
    journal.incidents.push(...part.incidents);
    journal.trials.push(...part.trials);
    journal.redirected.push(...part.redirected);
    journal.choices.push(...part.choices);
    for (const name of ['hits', 'lostHealth', 'matches', 'applied', 'altered', 'mechanical'] as const) journal[name] += part[name];
  }
  return journalSchema.parse(journal);
}

function changes(revision: number): Change {
  return { revision, added: 0, merged: 0, proposed: 0, promoted: 0, demoted: 0, retired: 0, conflicts: 0,
    staleRules: 0, weakRules: 0, lostSupport: 0, staleEvidence: 0, weakEvidence: 0, worse: 0, unconfirmed: 0 };
}

function collect(k: Knowledge, data: Journal, log: Change) {
  const groups = new Map(k.incidents.map(i => [signature(i), i]));
  const values = { death: 5, burst: 3, flee: 2, failure: 1 };
  for (const i of data.incidents) {
    const id = signature(i), old = groups.get(id);
    log.added += Number(!old);
    log.merged += i.count - Number(!old);
    groups.set(id, { ...i, count: i.count + (old?.count ?? 0), lastConfirmed: k.revision });
  }
  const recent = [...groups.values()].filter(i => k.revision - i.lastConfirmed < limit.expiry);
  const value = (i: Entry) => decay(k.revision - i.lastConfirmed) * values[i.kind] * Math.log2(1 + i.count);
  k.incidents = recent.sort((a, b) => value(b) - value(a) || signature(a).localeCompare(signature(b), 'en'))
    .slice(0, limit.incidents);
  log.staleEvidence = groups.size - recent.length;
  log.weakEvidence = recent.length - k.incidents.length;
}

function aggregate(rows: Journal['trials']) {
  const fresh = new Map<string, Stats>();
  for (const { when, stats } of rows) {
    const id = key(when), recent = fresh.get(id) ?? blankStats();
    addStats(recent, stats);
    fresh.set(id, recent);
  }
  return fresh;
}

function observe(k: Knowledge, data: Journal) {
  const existing = new Map(k.samples.map(s => [key(s.when), s]));
  for (const { when, stats } of data.trials) {
    const id = key(when);
    const total = existing.get(id) ?? { when, stats: blankStats(), lastConfirmed: k.revision };
    total.lastConfirmed = k.revision;
    addStats(total.stats, stats);
    existing.set(id, total);
  }
  k.samples = [...existing.values()].filter(s => k.revision - s.lastConfirmed < limit.expiry)
    .sort((a, b) => b.lastConfirmed - a.lastConfirmed || b.stats.trials - a.stats.trials).slice(0, limit.incidents);
  return { direct: aggregate(data.trials), redirected: aggregate(data.redirected) };
}

/** A direct hit from a normal blast cannot reach beyond twice the explosion power.
 * Distance is bucketed. Quarantine uncertain variants and suspect attribution, never rewrite a fact. */
export function contradiction({ when, target }: Pick<Rule, 'when' | 'target'>) {
  if (target !== 'risk' || !when.mob || !when.distance) return false;
  const mob = entities.get(when.mob);
  return !!mob?.explosionRadius && lowerBound[when.distance] > 2 * mob.explosionRadius;
}

function proposal(when: Condition, samples: Stats, harm: boolean): Pick<Rule, 'target' | 'factor'> {
  if (harm && when.mob) return { target: 'risk', factor: 1.25 };
  // Two neutral pseudo-observations. Only compare completed work, with the unobserved return leg removed.
  const ratio = (samples.ratioSum / 100 + 2) / (samples.timed + 2);
  if (samples.timed >= 4 && Math.abs(ratio - 1) >= 0.1)
    return { target: 'ticks', factor: rounded(clip(ratio, 0.8, 1.25)) };
  const loss = samples.adverse / (samples.trials + 4);
  return { target: 'success', factor: rounded(clip(1 - loss, 0.75, 0.95)) };
}

type Pool = { when: Condition; count: number; harm: boolean; last: number };
function pools(rows: Entry[]) {
  const grouped = new Map<string, Pool>();
  for (const row of rows) {
    const when = condition(row.features);
    if (!when.need || !when.skill || !when.method) continue;
    const id = key(when), group = grouped.get(id) ?? { when, count: 0, harm: false, last: 0 };
    group.count += row.count;
    group.harm ||= row.kind === 'death' || row.kind === 'burst';
    group.last = Math.max(group.last, row.lastConfirmed);
    grouped.set(id, group);
  }
  return grouped;
}

function renew(old: Rule | undefined, group: Pool, total: Stats, trials: ReturnType<typeof observe>, log: Change): Rule {
  const { when, count, harm, last } = group;
  const rule: Rule = old ?? { when, ...proposal(when, total, harm), status: 'candidate', lastConfirmed: last,
    support: count, confidence: 0, shadow: blankStats(), applied: blankStats(), recent: blankStats() };
  if (!old) log.proposed++;
  rule.support = count;
  rule.lastConfirmed = Math.max(last, rule.lastConfirmed);
  if (contradiction(rule)) {
    rule.status = 'review';
    log.conflicts++;
  } else if (old) {
    const id = key(when);
    assess(rule, log, trials.direct.get(id), trials.redirected.get(id));
  }
  rule.confidence = rounded(count / (count + limit.minimum) * decay(log.revision - rule.lastConfirmed));
  return rule;
}

function organize(k: Knowledge, fresh: ReturnType<typeof observe>, log: Change) {
  const old = new Map(k.rules.map(r => [key(r.when), r]));
  const samples = new Map(k.samples.map(s => [key(s.when), s.stats]));
  const eligible: Rule[] = [];
  for (const [id, group] of pools(k.incidents)) {
    const rule = old.get(id);
    if (group.count < limit.minimum || (!rule && group.last !== k.revision)) continue;
    eligible.push(renew(rule, group, samples.get(id) ?? blankStats(), fresh, log));
    old.delete(id);
  }
  for (const rule of old.values()) {
    if (k.revision - rule.lastConfirmed >= limit.expiry) log.staleRules++;
    else log.lostSupport++;
  }
  const value = (rule: Rule) => rule.confidence * Math.log2(1 + rule.support) * (rule.status === 'active' ? 2 : 1);
  k.rules = eligible.sort((a, b) => value(b) - value(a) || key(a.when).localeCompare(key(b.when), 'en'))
    .slice(0, limit.rules);
  log.weakRules = eligible.length - k.rules.length;
  log.retired = log.staleRules + log.lostSupport + log.weakRules;
  log.conflicts = k.rules.filter(r => r.status === 'review').length;
}

/** The sequence is a monotonically advancing consolidation cursor, independent of worlds and clocks. */
export function consolidate(previous: Knowledge, batch: { revision: number; data: Journal }): Knowledge {
  const k = knowledgeSchema.parse(previous);
  if (batch.revision <= k.revision) return k;
  if (batch.revision !== k.revision + 1) throw new Error('常识整理顺序不连续。');
  const data = journalSchema.parse(batch.data);
  const log = changes(++k.revision);
  collect(k, data, log);
  organize(k, observe(k, data), log);
  k.changes = [...k.changes, log].slice(-limit.changes);
  return knowledgeSchema.parse(k);
}
