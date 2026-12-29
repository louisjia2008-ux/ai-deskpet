import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PersistentState } from './schemas';

const key = z.string().min(1).max(128);
const date = z.iso.datetime();
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
export const RECENT_WINDOW_MS = 36 * 60 * 60_000;
export const RECENT_TEXT_LIMIT = 800;
export const RECENT_ENTRY_LIMIT = 64;
/** Earlier summaries whose replies may still be in a conversation's history: a day of half-hourly ones. */
export const RECENT_PAST_LIMIT = 48;

type RecentContextState = Pick<PersistentState, 'chatSessions' | 'chatMessages' | 'companionRecent' | 'memoryTombstones' | 'memorySleep'>;

type Superseded = 'deleted' | 'corrected';
const worse = (left: Superseded | undefined, right: Superseded | undefined): Superseded | undefined =>
  left === 'deleted' || right === 'deleted' ? 'deleted' : left ?? right;

// Matches the chat evidence ID that memory-commit records for a chat-sourced memory.
const chatEvidence = (sessionId: string, messageId: string): string => recentDigest(`chat:${sessionId}:${messageId}`);
type Memory = PersistentState['memories'][number];
/** The chat evidence a memory stands on: its recorded source events and the owner messages it was taken from. */
export const evidenceOf = (memory: Memory): string[] => [...new Set([...(memory.contextMetadata?.sourceEventIds ?? []),
  ...(memory.contextMetadata?.sourceReferences ?? []).flatMap(reference => reference.kind === 'chat-user' ? [chatEvidence(reference.sessionId, reference.messageId)] : [])])];

type MergeLink = PersistentState['memorySleep']['mergeLineage'][number];
/** Every nightly merge the durable lineage or the undo reports of these profiles know of, oldest first.
 * Older merges exist only in the reports. An undo recorded on either side wins. */
export function mergeLinks(...sleeps: ReadonlyArray<PersistentState['memorySleep']>): MergeLink[] {
  const links = new Map<string, MergeLink>();
  const add = (link: MergeLink): void => {
    const key = `${link.memoryId}>${link.resultId}@${link.at}`, prior = links.get(key);
    const undoneAt = prior?.undoneAt ?? link.undoneAt;
    const released = [prior?.releasedAt, link.releasedAt].filter((value): value is string => value !== undefined).sort()[0];
    links.set(key, { ...structuredClone(prior ?? link), ...(undoneAt ? { undoneAt } : {}), ...(released ? { releasedAt: released } : {}) });
  };
  for (const sleep of sleeps) {
    for (const link of sleep.mergeLineage) add(link);
    for (const report of sleep.reports) for (const change of report.changes) {
      if (change.kind !== 'merge' || change.resultId === null) continue;
      for (const memory of change.removed) add({ memoryId: memory.id, resultId: change.resultId, at: report.at,
        eventIds: evidenceOf(memory).slice(0, 320), ...(change.undoneAt ? { undoneAt: change.undoneAt } : {}) });
    }
  }
  return [...links.values()].sort((a, b) => a.at.localeCompare(b.at));
}

type Folded = { id: string; evidence: readonly string[]; at: number; until: number };
/** Kept memory → what nightly merges (not undone) folded into it, and until when (the owner releasing the duplicate). */
export function mergedInto(sleep: PersistentState['memorySleep']): ReadonlyMap<string, ReadonlyArray<Folded>> {
  const merged = new Map<string, Folded[]>();
  for (const link of mergeLinks(sleep)) {
    if (link.undoneAt) continue;
    merged.set(link.resultId, [...(merged.get(link.resultId) ?? []), { id: link.memoryId, evidence: link.eventIds, at: Date.parse(link.at),
      until: link.releasedAt ? Date.parse(link.releasedAt) : Infinity }]);
  }
  return merged;
}

/**
 * Chat messages that speak for a memory the owner later deleted or corrected: a message a memory was
 * taken from, a remember/correct/forget request whose memory has since changed, and the reply right
 * after each. Chat history keeps them; summaries that are fed into new conversations must not.
 */
export function supersededChat(state: Pick<PersistentState, 'chatMessages' | 'memoryTombstones' | 'memorySleep'>): ReadonlyMap<string, Superseded> {
  const result = new Map<string, Superseded>();
  if (!state.memoryTombstones.length) return result;
  // A nightly merge into a kept memory leaves that memory's sources as they were; the duplicates merged into it
  // stand or fall with it. Read here only, so the memory guards themselves are unchanged.
  const merged = mergedInto(state.memorySleep);
  const byEvidence = new Map<string, Superseded>(), byMemory = new Map<string, Array<{ kind: Superseded; at: number }>>();
  const guarded = (id: string, kind: Superseded, at: number): void => { byMemory.set(id, [...(byMemory.get(id) ?? []), { kind, at }]); };
  for (const guard of state.memoryTombstones) {
    guarded(guard.memoryId, guard.kind, Date.parse(guard.deletedAt));
    for (const source of guard.sourceEventIds) byEvidence.set(source, worse(byEvidence.get(source), guard.kind)!);
    // Only a guard recorded after the merge speaks for what was merged; an earlier correction predates it.
    const after = Date.parse(guard.deletedAt), mergedBefore = (id: string) => (merged.get(id) ?? []).filter(item => item.at <= after && after < item.until);
    const pending = mergedBefore(guard.memoryId), seen = new Set<string>([guard.memoryId]);
    while (pending.length) {
      const duplicate = pending.pop()!;
      if (seen.has(duplicate.id)) continue;
      seen.add(duplicate.id);
      guarded(duplicate.id, guard.kind, Date.parse(guard.deletedAt));
      for (const source of duplicate.evidence) byEvidence.set(source, worse(byEvidence.get(source), guard.kind)!);
      pending.push(...mergedBefore(duplicate.id));
    }
  }
  const mark = (id: string, kind: Superseded | undefined): void => { const next = worse(result.get(id), kind); if (next) result.set(id, next); };
  // What a reply's memory request touched, including the candidates it offered (a backup may predate the choice).
  // Only what happened to the memory at or after the request acted on it: a fact re-saved after an earlier
  // correction is the new fact (the save reuses the memory), not the corrected one.
  const outcome = (message: PersistentState['chatMessages'][number]): Superseded | undefined => {
    const touched: Array<[string, string]> = [];
    const receipt = message.memoryReceipts?.[0];
    if (receipt) touched.push([receipt.memoryId, receipt.savedAt]);
    const forget = message.memoryForget, edit = message.memoryEdit;
    if (forget?.kind === 'deleted') touched.push([forget.memoryId, forget.deletedAt]);
    if (forget?.kind === 'choices') for (const item of forget.candidates) touched.push([item.id, message.createdAt]);
    if (edit?.kind === 'updated') touched.push([edit.memoryId, edit.updatedAt]);
    if (edit?.kind === 'choices') for (const item of edit.candidates) touched.push([item.id, message.createdAt]);
    let kind: Superseded | undefined;
    for (const [id, at] of touched) for (const guard of byMemory.get(id) ?? []) if (guard.at >= Date.parse(at)) kind = worse(kind, guard.kind);
    return kind;
  };
  // A request is every user message since the previous reply (follow-ups sit before the reply they join).
  const requests = new Map<string, { ids: string[]; kind: Superseded | undefined }>();
  for (const message of state.chatMessages) {
    if (message.role === 'user') {
      const kind = byEvidence.get(chatEvidence(message.sessionId, message.id));
      mark(message.id, kind);
      const request = requests.get(message.sessionId) ?? { ids: [], kind: undefined };
      request.ids.push(message.id); request.kind = worse(request.kind, kind);
      requests.set(message.sessionId, request);
    } else if (message.role === 'assistant') {
      const request = requests.get(message.sessionId), result = outcome(message);
      requests.delete(message.sessionId);
      if (request && result) for (const id of request.ids) mark(id, result);
      mark(message.id, worse(request?.kind, result));
    }
  }
  return result;
}

const common = { id: key, at: date };
const entry = z.discriminatedUnion('source', [
  z.strictObject({ ...common, source: z.enum(['desktop', 'qq', 'wechat']), sessionId: key, sha: hash }),
  z.strictObject({ ...common, source: z.literal('minecraft'), text: z.string().min(1).max(800) }),
]);

const summarySchema = z.strictObject({
  text: z.string().max(RECENT_TEXT_LIMIT * 2),
  revision: hash,
  updatedAt: date,
  refs: z.array(key).min(1).max(RECENT_ENTRY_LIMIT),
  localOnly: z.boolean(),
});

export const companionRecentSchema = z.strictObject({
  entries: z.array(entry).max(RECENT_ENTRY_LIMIT),
  localOnly: z.boolean(),
  clearedAt: date.nullable(),
  summary: summarySchema.nullable(),
  sharedSummary: summarySchema.nullable().default(null),
  /** What earlier summaries were built on, without their text. A reply that saw one stays in its conversation while
   * every message behind it still stands; writing a newer summary withdraws nothing. */
  past: z.array(z.strictObject({ revision: hash, refs: z.array(key).max(RECENT_ENTRY_LIMIT), localOnly: z.boolean() })).max(RECENT_PAST_LIMIT).default([]),
  /** Off unless the owner turns it on: writing the summary with their model is a background model call. */
  modelSummary: z.boolean().default(false),
});
export type CompanionRecentState = z.infer<typeof companionRecentSchema>;

export const defaultCompanionRecent = (): CompanionRecentState => ({
  entries: [], localOnly: false, clearedAt: null, summary: null, sharedSummary: null, past: [], modelSummary: false,
});

export const recentDigest = (value: string): string => createHash('sha256').update(value).digest('hex');

interface RecentSource {
  id: string;
  source: CompanionRecentState['entries'][number]['source'];
  text: string;
  localOnly: boolean;
}

type Session = PersistentState['chatSessions'][number];
type Message = PersistentState['chatMessages'][number];
/** The owner's own words in a private conversation, neither deleted, archived nor taken back. */
const stands = (session: Session | undefined, message: Message | undefined, superseded: ReadonlyMap<string, unknown>): message is Message =>
  !!session && !session.deletedAt && !session.archivedAt && !session.analysisSource && session.companionScope !== 'group'
  && session.wechatTranscript !== 'group' && session.wechatTranscript !== 'friend'
  && !!message && message.sessionId === session.id && message.role === 'user' && message.status === 'complete'
  && !message.automationTriggerId && !message.wechatFriend && !message.wechatDigest && !superseded.has(message.id);
const isLocalOnly = (session: Session | undefined, message: Message): boolean =>
  session?.historyPrivacy === 'local-only' || message.contextTrace?.privacy === 'local-only';

export function recentSources(state: RecentContextState, now: number): RecentSource[] {
  const sessions = new Map(state.chatSessions.map(session => [session.id, session]));
  const messages = new Map(state.chatMessages.map(message => [message.id, message]));
  const clearedAt = Date.parse(state.companionRecent.clearedAt ?? '');
  const superseded = supersededChat(state);
  return state.companionRecent.entries.flatMap<RecentSource>(entry => {
    const at = Date.parse(entry.at);
    if (at > now || at <= now - RECENT_WINDOW_MS || at <= clearedAt) return [];
    if (entry.source === 'minecraft') return [{ id: entry.id, source: entry.source, text: entry.text, localOnly: true }];
    const session = sessions.get(entry.sessionId), message = messages.get(entry.id);
    if (!stands(session, message, superseded) || recentDigest(message.content) !== entry.sha) return [];
    return [{ id: entry.id, source: entry.source, text: message.content, localOnly: isLocalOnly(session, message) }];
  });
}

function validateSummary(state: RecentContextState, summary: CompanionRecentState['summary'], now: number) {
  if (!summary) return null;
  const current = new Map(recentSources(state, now).map(source => [source.id, source]));
  if (summary.refs.some(id => !current.has(id))) return null;
  const restricted = state.companionRecent.localOnly || summary.refs.some(id => current.get(id)?.localOnly);
  // A restriction changed after summarization. Invalidate the original version
  // so replies that used it cannot carry it into a later provider request.
  if (restricted && !summary.localOnly) return null;
  return summary;
}

export function currentRecent(state: RecentContextState, now = Date.now()) {
  return validateSummary(state, state.companionRecent.summary, now);
}

/** When the full summary contains local material, a cloud request only sees
 * an independent projection produced from the shareable source messages. */
export function recentForDestination(state: RecentContextState, destination: string, now = Date.now()) {
  const summary = currentRecent(state, now);
  if (destination === 'local') return summary;
  if (state.companionRecent.localOnly) return null;
  return summary && !summary.localOnly
    ? summary : validateSummary(state, state.companionRecent.sharedSummary, now);
}

/** The outgoing summaries, for replies that already saw them. One that no longer holds is not kept. */
export function retireRecent(state: RecentContextState, now: number): CompanionRecentState['past'] {
  const { past, entries, summary, sharedSummary } = state.companionRecent;
  // Minecraft lines are no chat messages; a summary with one is local-only already.
  const elsewhere = new Set(entries.flatMap(item => item.source === 'minecraft' ? [item.id] : []));
  const outgoing = [summary, sharedSummary].flatMap(item => {
    const valid = validateSummary(state, item, now);
    return valid ? [{ revision: valid.revision, refs: valid.refs.filter(id => !elsewhere.has(id)), localOnly: valid.localOnly }] : [];
  });
  const seen = new Set(outgoing.map(item => item.revision));
  return [...past.filter(item => !seen.has(item.revision)), ...outgoing].slice(-RECENT_PAST_LIMIT);
}

export const recentTraceAllowed = (state: Omit<RecentContextState, 'companionRecent'> & Partial<Pick<RecentContextState, 'companionRecent'>>,
  revision: string, destination: string): boolean => {
  const { companionRecent, chatSessions, chatMessages, memoryTombstones, memorySleep } = state;
  if (companionRecent === undefined) return false;
  if (recentForDestination({ companionRecent, chatSessions, chatMessages, memoryTombstones, memorySleep }, destination)?.revision === revision) return true;
  const past = companionRecent.past.find(item => item.revision === revision);
  if (!past || (destination !== 'local' && (past.localOnly || companionRecent.localOnly))) return false;
  const superseded = supersededChat(state), wanted = new Set(past.refs);
  const messages = new Map(chatMessages.flatMap(message => wanted.has(message.id) ? [[message.id, message] as const] : []));
  return past.refs.every(id => {
    const message = messages.get(id), session = chatSessions.find(item => item.id === message?.sessionId);
    return stands(session, message, superseded) && (past.localOnly || !isLocalOnly(session, message));
  });
};
