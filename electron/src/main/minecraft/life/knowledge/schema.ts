import { z } from 'zod';
import { conditionSchema, incidentSchema, type Condition } from './features';
import mechanics from './mechanics.json';

export const limit = { incidents: 384, rules: 64, changes: 16, halfLife: 6, expiry: 24, minimum: 3 } as const;
const n = z.number().int().nonnegative();
const statsSchema = z.strictObject({
  trials: n, adverse: n, timed: n, ratioSum: n, priorError: n, ruleError: n, kept: n, keptAdverse: n,
}).refine(s => s.trials >= s.adverse && s.trials >= s.timed && s.trials >= s.kept
  && s.adverse >= s.keptAdverse && s.kept >= s.keptAdverse && s.trials - s.kept >= s.adverse - s.keptAdverse
  && s.ratioSum <= s.timed * 400);
export type Stats = z.infer<typeof statsSchema>;
export const blankStats = (): Stats => ({
  trials: 0, adverse: 0, timed: 0, ratioSum: 0, priorError: 0, ruleError: 0, kept: 0, keptAdverse: 0,
});

export function addStats(to: Stats, from: Stats) {
  for (const key of Object.keys(to) as (keyof Stats)[]) to[key] += from[key];
}

const trialSchema = z.strictObject({ when: conditionSchema, stats: statsSchema });
const groupSchema = incidentSchema.extend({ count: n.positive() });
const shadowSchema = z.strictObject({
  chosen: conditionSchema, alternative: conditionSchema.nullable(), count: n.positive(),
});
export const journalSchema = z.strictObject({
  incidents: z.array(groupSchema), trials: z.array(trialSchema), choices: z.array(shadowSchema),
  redirected: z.array(trialSchema).default([]), altered: n.default(0), mechanical: n.default(0),
  hits: n, lostHealth: z.number().nonnegative(), matches: n, applied: n,
});
export type Journal = z.infer<typeof journalSchema>;
export function emptyJournal(): Journal {
  return { incidents: [], trials: [], choices: [], redirected: [], hits: 0, lostHealth: 0, matches: 0,
    applied: 0, altered: 0, mechanical: 0 };
}

const ruleSchema = z.strictObject({
  when: conditionSchema, target: z.enum(['risk', 'ticks', 'success']),
  factor: z.number().min(0.75).max(1.5),
  status: z.enum(['candidate', 'active', 'demoted', 'review']),
  lastConfirmed: n, support: n.positive(), confidence: z.number().min(0).max(1),
  shadow: statsSchema, applied: statsSchema, recent: statsSchema.default(blankStats),
}).refine(r => r.when.skill && r.when.method && r.when.need && r.support >= limit.minimum
  && (r.target === 'risk' ? r.factor >= 1 : r.target === 'success' ? r.factor <= 1
    : r.factor >= 0.8 && r.factor <= 1.25));
export type Rule = z.infer<typeof ruleSchema>;

const entrySchema = groupSchema.extend({ lastConfirmed: n });
export type Entry = z.infer<typeof entrySchema>;
const changeSchema = z.strictObject({
  revision: n, added: n, merged: n, proposed: n, promoted: n, demoted: n, retired: n, conflicts: n,
  staleRules: n, weakRules: n, lostSupport: n, staleEvidence: n, weakEvidence: n, worse: n, unconfirmed: n,
});
export type Change = z.infer<typeof changeSchema>;

export function key({ need, skill, method, terrain, mob, distance }: Condition) {
  return JSON.stringify([need, skill, method, terrain, mob, distance]);
}

export function signature(i: Journal['incidents'][number]) {
  return JSON.stringify([i.kind, i.features]);
}

const unique = <T>(rows: T[], id: (row: T) => string) => new Set(rows.map(id)).size === rows.length;
export const knowledgeSchema = z.strictObject({
  version: z.literal(1), gameVersion: z.literal(mechanics.gameVersion), revision: n,
  incidents: z.array(entrySchema).max(limit.incidents),
  samples: z.array(trialSchema.extend({ lastConfirmed: n })).max(limit.incidents),
  rules: z.array(ruleSchema).max(limit.rules),
  changes: z.array(changeSchema).max(limit.changes),
}).refine(k => unique(k.incidents, signature) && unique(k.rules, r => key(r.when)) && unique(k.samples, s => key(s.when))
  && [...k.incidents, ...k.samples, ...k.rules].every(r => r.lastConfirmed <= k.revision)
  && (k.changes.at(-1)?.revision ?? 0) === k.revision
  && k.rules.every(rule => k.incidents.reduce((sum, i) =>
    sum + (key(i.features) === key(rule.when) ? i.count : 0), 0) === rule.support));
export type Knowledge = z.infer<typeof knowledgeSchema>;

export function emptyKnowledge(): Knowledge {
  return { version: 1, gameVersion: mechanics.gameVersion, revision: 0, incidents: [], samples: [], rules: [], changes: [] };
}

export function evidence(k: Knowledge, rule: Rule) {
  return k.incidents.filter(item => key(item.features) === key(rule.when));
}
