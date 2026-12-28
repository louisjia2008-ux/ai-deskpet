import { createHash } from 'node:crypto';
import { z } from 'zod';
import { backgroundFailureCode } from './background-failure';
import { isOwnerDiaryChannel, type ChannelContext } from '../security/execution-context';
import { companionPreferencesSchema, defaultCompanionPreferences, diaryEntrySchema, diaryFailureSchema } from '../../shared/companion-journal';
import type { KnowledgeDiaryCopy } from '../../shared/knowledge';
import type { CompanionPreferences, DiaryEntry, DiaryFailure, DiaryRetry, DiaryWriteOutcome } from '../../shared/companion-journal';
import { EncryptedJsonStore } from '../persistence/encrypted-json-store';
import type { VaultKeyProvider } from '../persistence/encrypted-json-store';
import type { PersistentState } from './schemas';
import type { ContextTrace } from '../../shared';
import { memoDiaryHistory, projectContextMemories, selectAllowedHistory } from './chat-context-policy';
import { isExcludedFromMemory } from './context-provenance';
import { recentTraceAllowed, supersededChat } from './companion-recent-state';
import { proactiveDayKey, proactiveMinuteOfDay } from './proactive-policy';
import { minecraftDiaryFact } from '../../shared/minecraft-world-events';
import type { MinecraftDiaryHighlights } from '../../shared/minecraft-world-events';

const provenanceSchema = diaryEntrySchema.pick({ sources: true, memories: true, revision: true, minecraft: true });
// `removedByOwner` tells an owner deletion apart from the oldest entries rolling off the 366-day cap.
const retiredSchema = provenanceSchema.extend({ removedByOwner: z.literal(true).optional() });
const schema = z.object({ preferences: companionPreferencesSchema, entries: z.array(diaryEntrySchema).max(366), lastDate: z.string().nullable(),
  failedDates: z.array(diaryFailureSchema).max(366).optional(),
  retiredProvenance: z.record(z.string(), retiredSchema).default({}),
  lastSuccessAt: z.string().nullable(), lastFailureAt: z.string().nullable(), errorCode: z.string().nullable() }).strict();
type State = z.infer<typeof schema>;
/** The diary file as a backup carries it. */
export const diaryFileSchema = schema;
type Provenance = z.infer<typeof provenanceSchema>;
type DiaryReference = NonNullable<ContextTrace['diaryReferences']>[number];
const initial = (): State => ({ preferences: defaultCompanionPreferences(), entries: [], retiredProvenance: {}, lastDate: null, lastSuccessAt: null, lastFailureAt: null, errorCode: null });
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const previousDate = (date: string): string => new Date(Date.parse(date + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10);

/** A world day is available after local midnight. Other profiles retain the nightly schedule. */
export function companionDiaryDate(now: number, timezone: string): string {
  return previousDate(proactiveDayKey(now, timezone));
}

const dueDate = (now: number, timezone: string): string => {
  const today = proactiveDayKey(now, timezone);
  return previousDate(proactiveMinuteOfDay(now, timezone) >= 180 ? today : previousDate(today));
};
const unavailableDate = (state: State, date: string): boolean =>
  Object.hasOwn(state.retiredProvenance, date) || state.entries.some(entry => entry.date === date);

function failedDates(state: State, timezone: string): DiaryFailure[] {
  if (state.failedDates) return state.failedDates;
  // Older stores recorded just the last scheduled date and the time the failure occurred.
  // An empty night or a timezone change can make that attribution ambiguous.
  if (!state.lastFailureAt || !state.errorCode || !state.lastDate) return [];
  const time = Date.parse(state.lastFailureAt);
  if (!Number.isFinite(time)) return [];
  const date = dueDate(time, timezone);
  if (date !== state.lastDate || unavailableDate(state, date)) return [];
  return [{ date, revision: 1, code: state.errorCode }];
}

export const diaryDeadlineMs = 4 * 60_000;
/** A missed night is made up for on its own while it is recent, and never more than this many times in all. */
const CATCH_UP_DAYS = 14, CATCH_UP_ATTEMPTS = 5, CATCH_UP_PAUSE_MS = 3_600_000;
const passing = new Set(['diary.timeout', 'diary.interrupted', 'diary.contextChanged', 'provider.network', 'provider.timeout', 'provider.rateLimit', 'provider.streamInterrupted', 'provider.unavailable']);
async function withinDeadline<T>(signal: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error('diary.timeout')), diaryDeadlineMs);
  const combined = AbortSignal.any([signal, deadline.signal]);
  const stopped = (): Error => new Error(deadline.signal.aborted ? 'diary.timeout' : 'diary.interrupted');
  let onAbort: () => void = () => {};
  try {
    if (combined.aborted) throw stopped();
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(stopped());
      combined.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([aborted, operation(combined)]);
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
  }
}

/** A cloud diary only ever sees proven owner sessions with complete, currently allowed lineage. */
export function diaryMaterial(state: PersistentState, date: string, timezone: string, suppressed: (id: string) => boolean,
  diaryAllowed?: (reference: DiaryReference) => boolean, diaryCurrent?: (reference: DiaryReference) => boolean) {
  const memories = state.memories.filter(memory => !suppressed(memory.id));
  const superseded = supersededChat(state);
  // A new diary is written only from what still stands: not a superseded message, nor anything that had one in
  // its context however indirectly, nor a reply that used a diary no longer current. Context always points back.
  const stale = new Set<string>();
  // Every conversation asks about the same diaries.
  const diaryStands = diaryCurrent && memoDiaryHistory(diaryCurrent), diaryKept = diaryAllowed && memoDiaryHistory(diaryAllowed);
  for (const message of state.chatMessages) {
    const trace = message.contextTrace;
    if (superseded.has(message.id) || (trace && (trace.historyMessageIds.some(id => stale.has(id))
      || (trace.historyLookupReferences ?? []).some(reference => stale.has(reference.messageId))
      || (diaryStands !== undefined && (trace.diaryReferences ?? []).some(reference => !diaryStands(reference)))))) stale.add(message.id);
  }
  const sources: Array<{ id: string; digest: string; text: string; role: string }> = [];
  let used = 0;
  // No local day lies further than this from noon UTC, so most messages need no calendar arithmetic.
  const noon = Date.parse(date + 'T12:00:00Z');
  const onDate = (createdAt: string): boolean => {
    const at = Date.parse(createdAt);
    return Math.abs(at - noon) <= 27 * 3_600_000 && proactiveDayKey(at, timezone) === date;
  };
  const bySession = new Map<string, PersistentState['chatMessages']>();
  for (const message of state.chatMessages) {
    const history = bySession.get(message.sessionId);
    if (history) history.push(message); else bySession.set(message.sessionId, [message]);
  }
  for (const session of state.chatSessions) {
    if (session.companionScope !== 'owner' || session.deletedAt || session.archivedAt || session.analysisSource || session.historyPrivacy === 'local-only') continue;
    const history = bySession.get(session.id) ?? [];
    // Checking a conversation costs far more than reading its dates.
    if (!history.some(message => onDate(message.createdAt))) continue;
    const allowed = selectAllowedHistory({ sessionId: session.id, history, memories, destination: 'remote', historyPrivacy: session.historyPrivacy ?? 'cloud-allowed',
      ...(diaryKept ? { diaryAllowed: diaryKept } : {}) });
    for (const message of allowed) {
      if (!onDate(message.createdAt) || !message.content.trim() || stale.has(message.id)
        || sources.length >= 120 || used + message.content.length > 24_000) continue;
      sources.push({ id: message.id, digest: digest(message.content + JSON.stringify(message.contextTrace)), text: message.content, role: message.role }); used += message.content.length;
    }
  }
  const known = projectContextMemories(memories, 'diary-global', 'remote').filter(memory => memory.contextMetadata?.scope.kind === 'global' && !memory.contextMetadata.reviewReason).slice(-30);
  return { sources, memories: known.map(memory => ({ id: memory.id, revision: memory.contextMetadata!.revision, text: memory.text.slice(0, 600) })) };
}

/** What every diary's sources are checked against. Building it reads all of the state, so one pass builds it once. */
function sourceIndex(state: PersistentState) {
  const sessions = new Map(state.chatSessions.map(session => [session.id, session]));
  const messages = new Map(state.chatMessages.map(message => [message.id, message]));
  const memories = new Map(state.memories.map(memory => [memory.id, memory]));
  const deletedMemories = new Set(state.memoryTombstones.filter(item => item.kind === 'deleted').map(item => item.memoryId));
  // Backward compatibility for cleanups recorded before the durable IDs existed.
  const recentReplacements = new Map<string, string | null>();
  for (const report of state.memorySleep.reports) {
    for (const change of report.changes) {
      if (change.undoneAt || change.kind === 'promote') continue;
      for (const item of change.removed) recentReplacements.set(item.id, change.resultId);
    }
  }
  const superseded = supersededChat(state);
  const correctedAt = new Map<string, number>();
  for (const guard of state.memoryTombstones) {
    if (guard.kind === 'corrected') correctedAt.set(guard.memoryId, Math.max(guard.memoryRevision ?? 0, correctedAt.get(guard.memoryId) ?? 0));
  }
  return { state, sessions, messages, memories, deletedMemories, recentReplacements, superseded, correctedAt };
}
type SourceIndex = ReturnType<typeof sourceIndex>;

/** Housekeeping can retire a summary without retracting previously approved text. */
function sourceStatus(entry: Provenance, index: SourceIndex, suppressed: (id: string) => boolean,
  resolveDiary: (reference: DiaryReference) => Provenance | undefined,
  ownerChanged: (reference: DiaryReference) => boolean = () => false): 'current' | 'superseded' | 'retired' | 'withdrawn' {
  const { state, sessions, messages, memories, deletedMemories, recentReplacements, superseded, correctedAt } = index;
  let retired = false;
  // A later correction: the entry is no longer fed into new conversations, but it is still the owner's diary of that day.
  let corrected = false;
  // Each memory with the oldest revision any source relied on.
  const memorySources = new Map<string, number>();
  const relyOn = (id: string, revision: number): void => { memorySources.set(id, Math.min(revision, memorySources.get(id) ?? revision)); };
  for (const item of entry.memories) relyOn(item.id, item.revision);
  const seenDiaries = new Set<Provenance>([entry]);
  // Most replies carry the same few diary references, and resolving one hashes its summary.
  const seenReferences = new Set<string>();
  const seenMessages = new Set<string>();
  const pending = entry.sources.map(source => ({ id: source.id, owner: true }));
  while (pending.length > 0) {
    const { id, owner } = pending.pop()!;
    const message = messages.get(id);
    const session = message && sessions.get(message.sessionId);
    if (!message || isExcludedFromMemory(message) || !session || session.deletedAt || session.historyPrivacy === 'local-only'
      || message.contextTrace?.privacy !== 'cloud-allowed' || (owner && session.companionScope !== 'owner')
      || (message.contextTrace.recentRevision !== undefined && !recentTraceAllowed(state, message.contextTrace.recentRevision, 'remote'))) return 'withdrawn';
    if (seenMessages.has(id)) continue;
    seenMessages.add(id);
    // A deleted memory withdraws what was written from its message; a correction only stops new use.
    const changed = superseded.get(id);
    if (changed === 'deleted') return 'withdrawn';
    if (changed === 'corrected') corrected = true;
    if (session.archivedAt || session.analysisSource) retired = true;
    for (const reference of message.contextTrace.memoryReferences) relyOn(reference.id, reference.revision);
    for (const id of message.contextTrace.historyMessageIds) pending.push({ id, owner: false });
    for (const reference of message.contextTrace.historyLookupReferences ?? []) pending.push({ id: reference.messageId, owner: false });
    for (const reference of message.contextTrace.diaryReferences ?? []) {
      const key = `${reference.date}:${reference.revision}:${reference.summarySHA256}`;
      if (seenReferences.has(key)) continue;
      seenReferences.add(key);
      const diary = resolveDiary(reference);
      if (!diary) return 'withdrawn';
      // The owner later rewrote or deleted that diary: like a corrected memory, its old wording stops spreading.
      if (ownerChanged(reference)) corrected = true;
      if (seenDiaries.has(diary)) continue;
      seenDiaries.add(diary);
      for (const source of diary.sources) pending.push({ id: source.id, owner: true });
      for (const memory of diary.memories) relyOn(memory.id, memory.revision);
    }
  }
  const replacementOf = (id: string): string | null | undefined => Object.hasOwn(state.memorySleep.recallReplacements, id)
    ? state.memorySleep.recallReplacements[id] : recentReplacements.get(id);
  const checkedMemories = new Set<string>();
  for (const [id, revision] of memorySources) {
    // A later correction leaves the old wording out of new conversations without retracting past replies.
    if ((correctedAt.get(id) ?? -1) >= revision) corrected = true;
    // So does a correction anywhere along what it was merged into. Walked on its own, whatever was checked first.
    for (let next = replacementOf(id), walked = new Set<string>(); typeof next === 'string' && !walked.has(next);
      walked.add(next), next = memories.has(next) ? null : replacementOf(next)) {
      if (correctedAt.has(next)) corrected = true;
    }
    let current = id;
    const seen = new Set<string>();
    while (!checkedMemories.has(current)) {
      if (seen.has(current) || suppressed(current) || deletedMemories.has(current)) return 'withdrawn';
      seen.add(current);
      const memory = memories.get(current);
      if (memory) {
        const metadata = memory.contextMetadata;
        if (!metadata || metadata.privacy !== 'cloud-allowed') return 'withdrawn';
        if (metadata.expiresAt && Date.parse(metadata.expiresAt) <= Date.now()) retired = true;
        break;
      }
      const replacement = replacementOf(current);
      if (replacement === undefined) return 'withdrawn';
      if (replacement === null) { retired = true; break; }
      current = replacement;
    }
    for (const checked of seen) checkedMemories.add(checked);
  }
  return retired ? 'retired' : corrected ? 'superseded' : 'current';
}

export class CompanionJournal {
  readonly #store: EncryptedJsonStore<State>;
  #state = initial(); #writes: Promise<unknown> = Promise.resolve(); #running: Promise<DiaryWriteOutcome> | null = null;
  #retryingTimeout: string | null = null;
  #closed = false; #controller: AbortController | null = null;
  #loadFailed = false;
  constructor(path: string, vault: VaultKeyProvider) { this.#store = new EncryptedJsonStore({ path, vault, schema, defaultValue: initial }); }
  async initialize(): Promise<void> {
    try { this.#state = await this.#store.load(); }
    catch { this.#loadFailed = true; this.#state.errorCode = 'diary.storage'; this.#state.lastFailureAt = new Date().toISOString(); return; }
    // Builds before `removedByOwner` recorded an owner deletion like a roll-off. Entries roll off oldest first and only
    // once 366 newer dates exist, and retired records are never pruned, so a retired date older than a kept entry, or
    // with fewer newer dates, was deleted by the owner. Decide once and store it: later diaries must not turn the
    // answer back into a roll-off.
    const legacy = (state: State): string[] => Object.entries(state.retiredProvenance).filter(([date, record]) => record.removedByOwner !== true
      && (state.entries.some(item => item.date < date) || state.entries.filter(item => item.date > date).length
        + Object.keys(state.retiredProvenance).filter(other => other > date).length < 366)).map(([date]) => date);
    if (legacy(this.#state).length > 0) {
      await this.#update(state => { for (const date of legacy(state)) state.retiredProvenance[date]!.removedByOwner = true; }).catch(() => {
        for (const date of legacy(this.#state)) this.#state.retiredProvenance[date]!.removedByOwner = true;
      });
    }
  }
  status(now = Date.now(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    const { preferences, lastSuccessAt, lastFailureAt } = this.#state;
    let { errorCode } = this.#state;
    // A different day's success is not a backfill. Keep a timeout through the next
    // night (including the 03:00 cutoff), then leave it in the manual list only.
    if (errorCode === 'diary.timeout' || !errorCode) {
      const oldest = previousDate(dueDate(now, timezone));
      errorCode = failedDates(this.#state, timezone).some(item => (item.code === 'diary.timeout' || item.date === this.#retryingTimeout)
        && item.date >= oldest && !unavailableDate(this.#state, item.date)) ? 'diary.timeout' : null;
    }
    return { enabled: this.#loadFailed || preferences.diaryEnabled, running: this.#running !== null, lastSuccessAt, lastFailureAt, errorCode };
  }
  preferences(): CompanionPreferences { return structuredClone(this.#state.preferences); }
  list(): DiaryEntry[] { return structuredClone(this.#state.entries).sort((a, b) => b.date.localeCompare(a.date)); }
  failures(timezone: string): DiaryFailure[] {
    return structuredClone(failedDates(this.#state, timezone)).filter(item => !unavailableDate(this.#state, item.date)).sort((a, b) => b.date.localeCompare(a.date));
  }
  #update<T>(change: (draft: State) => T): Promise<T> {
    if (this.#loadFailed) return Promise.reject(new Error('diary.storage')); // Never overwrite an unreadable encrypted diary.
    const work = this.#writes.then(async () => { const next = structuredClone(this.#state); const result = change(next); await this.#store.save(next); this.#state = next; return result; });
    this.#writes = work.catch(() => undefined); return work;
  }
  async configure(value: CompanionPreferences): Promise<CompanionPreferences> { const parsed = companionPreferencesSchema.parse(value); if (!parsed.diaryEnabled) this.#controller?.abort(); await this.#update(state => { state.preferences = parsed; }); return this.preferences(); }
  async edit(input: { date: string; revision: number; text: string }): Promise<void> {
    const text = z.string().trim().min(1).max(6000).parse(input.text);
    await this.#update(state => { const entry = state.entries.find(item => item.date === input.date); if (!entry || entry.revision !== input.revision) throw new Error('diary.stale'); entry.text = text; entry.summary = text.slice(0, 600); entry.edited = true; entry.revision++; });
  }
  async remove(input: { date: string; revision: number }): Promise<void> {
    await this.#update(state => {
      const entry = state.entries.find(item => item.date === input.date);
      if (!entry || entry.revision !== input.revision) throw new Error('diary.stale');
      state.retiredProvenance[entry.date] = retiredSchema.parse({ sources: entry.sources, memories: entry.memories, revision: entry.revision,
        ...(entry.minecraft ? { minecraft: entry.minecraft } : {}), removedByOwner: true });
      state.entries = state.entries.filter(item => item !== entry);
    });
  }
  referenceCurrent(reference: DiaryReference, state: PersistentState, destination: 'local' | 'remote', suppressed: (id: string) => boolean, index = sourceIndex(state)): boolean {
    const entry = this.#state.entries.find(item => item.date === reference.date);
    return !!entry && entry.revision === reference.revision && digest(entry.summary) === reference.summarySHA256
      && (!entry.edited || destination === 'local') && this.#sourceStatus(entry, index, suppressed) === 'current';
  }
  #provenance(reference: DiaryReference): Provenance | undefined {
    const entry = this.#state.entries.find(item => item.date === reference.date);
    const provenance = entry ?? this.#state.retiredProvenance[reference.date];
    return provenance && reference.revision <= provenance.revision
      && (!entry || entry.revision !== reference.revision || digest(entry.summary) === reference.summarySHA256)
      ? provenance : undefined;
  }
  /** The owner edited this diary after the reference was taken, or deleted it. */
  #ownerChanged(reference: DiaryReference): boolean {
    const entry = this.#state.entries.find(item => item.date === reference.date);
    if (entry) return entry.revision > reference.revision;
    // An entry that rolled off the cap keeps its last revision, so an edit made before then still counts.
    const retired = this.#state.retiredProvenance[reference.date];
    if (retired === undefined) return false;
    // Deletions recorded before `removedByOwner` existed are marked on load.
    return retired.removedByOwner === true || retired.revision > reference.revision;
  }
  #sourceStatus(provenance: Provenance, index: SourceIndex, suppressed: (id: string) => boolean) {
    return sourceStatus(provenance, index, suppressed, reference => this.#provenance(reference), reference => this.#ownerChanged(reference));
  }
  /** Completed turns already carry their own privacy mark and can outlive the summary revision. */
  referenceRetained(reference: DiaryReference, state: PersistentState, suppressed: (id: string) => boolean, index = sourceIndex(state)): boolean {
    const provenance = this.#provenance(reference);
    return !!provenance && this.#sourceStatus(provenance, index, suppressed) !== 'withdrawn';
  }
  /** An unreadable journal cannot establish that any existing copy was withdrawn. */
  exportableCopies(state: PersistentState, suppressed: (id: string) => boolean): KnowledgeDiaryCopy[] | null {
    if (this.#loadFailed) return null;
    const index = sourceIndex(state);
    return this.#state.entries.filter(entry => ['current', 'superseded'].includes(this.#sourceStatus(entry, index, suppressed)))
      .map(({ date, createdAt, text }) => ({ date, createdAt, text }));
  }
  context(state: PersistentState, destination: 'local' | 'remote', suppressed: (id: string) => boolean) {
    const entries: DiaryEntry[] = [], index = sourceIndex(state);
    for (const entry of [...this.#state.entries].sort((a, b) => b.date.localeCompare(a.date))) {
      if ((!entry.edited || destination === 'local') && this.#sourceStatus(entry, index, suppressed) === 'current') entries.push(entry);
      if (entries.length === 3) break;
    }
    return { summaries: entries.map(entry => `${entry.date}: ${entry.summary}`),
      references: entries.map(entry => ({ date: entry.date, revision: entry.revision, summarySHA256: digest(entry.summary) })),
      privacy: entries.some(entry => entry.edited) ? 'local-only' as const : 'cloud-allowed' as const };
  }

  chatContext(channel: ChannelContext, state: PersistentState, destination: 'local' | 'remote', suppressed: (id: string) => boolean) {
    if (!isOwnerDiaryChannel(channel)) return undefined;
    // QQ and WeChat delivery leaves the device even when using a local model.
    return this.context(state, channel.origin === 'desktop' ? destination : 'remote', suppressed);
  }

  async tick(input: { now: number; timezone: string; available(): boolean; state(): PersistentState; suppressed(id: string): boolean;
    /** Changes whenever `state` or `suppressed` may answer differently. Without it every check reads everything again. */
    version?(): unknown;
    minecraft?(date: string): MinecraftDiaryHighlights | undefined | Promise<MinecraftDiaryHighlights | undefined>;
    complete(material: string, signal: AbortSignal, assertCurrent: () => void, date: string): Promise<{ text: string; summary: string }> },
    retry?: DiaryRetry): Promise<DiaryWriteOutcome> {
    if (this.#running) return 'busy';
    if (this.#closed || this.#loadFailed || !this.#state.preferences.diaryEnabled || !input.available()) return 'unavailable';
    const due = (input.minecraft ? companionDiaryDate : dueDate)(input.now, input.timezone);
    // Only an explicitly dated night that failed for a passing reason qualifies, oldest first. A claim cut off by a crash
    // waits for the next night: its request may already have been paid for. The durable claim below
    // consumes one attempt without advancing lastDate. The next tick can take the next night or write the regular entry.
    if (!retry && this.#state.entries.length < 366 && !(input.now - Date.parse(this.#state.lastFailureAt ?? '') < CATCH_UP_PAUSE_MS)) {
      const oldest = new Date(Date.parse(due + 'T12:00:00Z') - CATCH_UP_DAYS * 86_400_000).toISOString().slice(0, 10);
      retry = this.#state.failedDates?.filter(item => (item.date < due || (item.date === due && item.code !== 'diary.interrupted')) && item.date >= oldest && item.revision < CATCH_UP_ATTEMPTS
        && passing.has(item.code) && !unavailableDate(this.#state, item.date)).sort((a, b) => a.date.localeCompare(b.date))[0];
    }
    const date = retry?.date ?? due;
    const canStart = (state: State): boolean => date <= due && !unavailableDate(state, date) && (retry
      ? failedDates(state, input.timezone).some(item => item.date === date && item.revision === retry.revision)
      : !state.lastDate || state.lastDate < date);
    if (!canStart(this.#state)) return 'stale';
    // Backfilling must never evict another diary or immediately retire the paid-for result.
    if (retry && this.#state.entries.length >= 366) return 'full';
    const controller = new AbortController(); this.#controller = controller;
    this.#running = (async (): Promise<DiaryWriteOutcome> => {
      let highlights: MinecraftDiaryHighlights | undefined;
      const collect = () => {
        const state = input.state(), index = sourceIndex(state);
        const chat = diaryMaterial(state, date, input.timezone, input.suppressed, reference => this.referenceRetained(reference, state, input.suppressed, index),
          reference => this.referenceCurrent(reference, state, 'remote', input.suppressed, index));
        const minecraft = highlights;
        // A caller cannot accidentally attach another real day's events to this diary.
        if (minecraft && minecraft.date !== date) throw new Error('diary.contextChanged');
        return { ...chat, ...(minecraft?.highlights.length ? { minecraft: {
          worldId: minecraft.worldId, firstGameDay: minecraft.firstGameDay, lastGameDay: minecraft.lastGameDay,
          events: minecraft.highlights.map(event => ({ id: event.id, digest: digest(JSON.stringify(event)),
            at: event.at, gameDay: event.gameDay, fact: minecraftDiaryFact(event) })),
        } } : {}) };
      };
      // A late world event may still arrive. Never reserve an empty day or consume a retry.
      if (input.minecraft && !retry) {
        highlights = await input.minecraft(date);
        if (controller.signal.aborted || !input.available()) return 'unavailable';
        try {
          const preview = collect();
          if (!preview.sources.length && !preview.minecraft) return 'no-material';
        } catch { return 'failed'; }
      }
      const claimed = await this.#update(state => {
        if (!state.preferences.diaryEnabled || !canStart(state)) return false;
        const failures = failedDates(state, input.timezone);
        // The in-flight claim replaces the timeout on disk. Keep it visible until this attempt settles.
        if (retry && failures.some(item => item.date === date && item.code === 'diary.timeout')) this.#retryingTimeout = date;
        const records = failures.filter(item => item.date !== date);
        // Claim durably before dispatch. A crash leaves one explicit recovery action.
        records.push({ date, revision: (retry?.revision ?? 0) + 1, code: 'diary.interrupted' });
        state.failedDates = records.slice(-366);
        if (!retry) state.lastDate = date;
        return true;
      });
      if (!claimed) return 'stale';
      try {
        if (retry) highlights = await input.minecraft?.(date);
        const material = collect(), approved = JSON.stringify(material);
        if (!material.sources.length && !material.minecraft) {
          await this.#update(state => {
            if (retry) state.failedDates!.find(item => item.date === date)!.code = 'diary.noMaterial';
            else state.failedDates = state.failedDates!.filter(item => item.date !== date);
          });
          return 'no-material';
        }
        // This runs for every word the model writes. Reading the whole history again is only needed once something changed.
        let checked: { version: unknown; diary: State } | null = null;
        const assertCurrent = (): void => {
          if (this.#closed || controller.signal.aborted || !this.#state.preferences.diaryEnabled || !input.available()) throw new Error('diary.contextChanged');
          const version = input.version?.();
          if (version !== undefined && checked?.version === version && checked.diary === this.#state) return;
          if (approved !== JSON.stringify(collect())) throw new Error('diary.contextChanged');
          checked = { version, diary: this.#state };
        };
        assertCurrent();
        const result = await withinDeadline(controller.signal, signal => input.complete(JSON.stringify({ date, ...material }), signal, () => {
          signal.throwIfAborted();
          assertCurrent();
        }, date));
        if (controller.signal.aborted || !input.available()) throw new Error('diary.interrupted');
        if (approved !== JSON.stringify(collect())) throw new Error('diary.contextChanged');
        const minecraft = material.minecraft;
        // This factual heading is fixed by local events; a model cannot omit or invent the day span.
        const heading = minecraft ? `今天在 MC 里过了第 ${minecraft.firstGameDay} 天到第 ${minecraft.lastGameDay} 天。\n\n` : '';
        const entry = diaryEntrySchema.parse({ date, ...result, ...(minecraft ? { text: heading + result.text.slice(0, 6000 - heading.length),
          minecraft: { worldId: minecraft.worldId, firstGameDay: minecraft.firstGameDay, lastGameDay: minecraft.lastGameDay,
            events: minecraft.events.map(({ id, digest }) => ({ id, digest })) } } : {}),
          revision: 1, edited: false, createdAt: new Date(input.now).toISOString(),
          sources: material.sources.map(({ id, digest }) => ({ id, digest })), memories: material.memories.map(({ id, revision }) => ({ id, revision })) });
        await this.#update(state => {
          if (!state.preferences.diaryEnabled) throw new Error('diary.disabled');
          assertCurrent();
          if (unavailableDate(state, date)) throw new Error('diary.stale');
          state.failedDates = state.failedDates!.filter(item => item.date !== date);
          state.entries.push(entry);
          state.entries.sort((a, b) => a.date.localeCompare(b.date));
          for (const old of state.entries.splice(0, Math.max(0, state.entries.length - 366))) {
            state.retiredProvenance[old.date] = { sources: old.sources, memories: old.memories, revision: old.revision,
              ...(old.minecraft ? { minecraft: old.minecraft } : {}) };
          }
          state.lastSuccessAt = entry.createdAt; state.errorCode = null;
        });
        return 'written';
      } catch (error) {
        const code = backgroundFailureCode(error, 'diary.failed', [
          'diary.noCloud', 'diary.contextChanged', 'diary.interrupted', 'diary.disabled',
          'diary.invalid', 'diary.tooLarge', 'diary.incomplete', 'diary.timeout',
        ]);
        const reason = code === 'provider.timeout' || (error instanceof Error && error.name === 'TimeoutError') ? 'diary.timeout' : code;
        await this.#update(state => {
          const failure = state.failedDates!.find(item => item.date === date);
          if (failure) failure.code = reason;
          state.lastFailureAt = new Date(input.now).toISOString(); state.errorCode = reason;
        });
        return 'failed';
      }
    })().finally(() => { this.#running = null; this.#controller = null; this.#retryingTimeout = null; });
    return this.#running;
  }
  async shutdown(): Promise<void> { this.#closed = true; this.#controller?.abort(); await this.#running; await this.#writes; }
}
