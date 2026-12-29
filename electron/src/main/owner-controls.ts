import { z } from 'zod';
import { replyEffortSettingsSchema, replyPlaces } from '../shared/reply-effort';
import type { ReplyEffort, ReplyPlace } from '../shared/reply-effort';
import { AtomicJsonStore } from './persistence';

export const DAILY_SUMMARY_TIME = '21:30';
const CHANGE_LIMIT = 50;
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
const instant = z.string().datetime();
const text = z.string().max(400);

export const settingChangeSchema = z.strictObject({
  id: z.string().uuid(), setting: z.string().min(1).max(200), before: text, after: text,
  at: instant, place: z.enum(replyPlaces), undone: z.boolean(),
});
export type SettingChange = z.infer<typeof settingChangeSchema>;

/** Kept in its own file, so an older build reading settings.json never meets an unknown key. */
export const ownerControlsSchema = z.strictObject({
  effort: replyEffortSettingsSchema,
  /** Off: public searches and page reads run without a question. */
  askBeforeWeb: z.boolean(),
  summary: z.strictObject({ enabled: z.boolean(), time }),
  /** The last local day whose summary was sent or found empty. */
  summaryDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).nullable(),
  /** No check-ins before this moment. */
  quietUntil: instant.nullable(),
  /** The owner said "start over": earlier messages of that conversation no longer go to a model. */
  contextStarts: z.record(z.string().uuid(), instant),
  /** Recurring tasks still shown to the owner first, with the number of results shown so far. */
  trials: z.record(z.string().uuid(), z.strictObject({ shown: z.number().int().min(0).max(10_000), shownAt: instant.nullable() })),
  changes: z.array(settingChangeSchema).max(CHANGE_LIMIT),
  /** She answers only the owner's own chats. Written only while true, so an older build still reads this file. */
  guestsPaused: z.literal(true).optional(),
});
export type OwnerControlsState = z.infer<typeof ownerControlsSchema>;

export const defaultOwnerControls = (): OwnerControlsState => ({
  effort: {}, askBeforeWeb: false, summary: { enabled: true, time: DAILY_SUMMARY_TIME }, summaryDay: null,
  quietUntil: null, contextStarts: {}, trials: {}, changes: [],
});

/** What the owner set by talking to her or with a command. */
export class OwnerControls {
  readonly #store: AtomicJsonStore<OwnerControlsState>;
  #state = defaultOwnerControls();
  #writes: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    this.#store = new AtomicJsonStore({ path, schemaVersion: 1, schema: ownerControlsSchema, defaultValue: defaultOwnerControls });
  }

  async initialize(): Promise<void> { this.#state = await this.#store.load(); }

  get(): Readonly<OwnerControlsState> { return this.#state; }

  update<T>(mutation: (draft: OwnerControlsState) => T): Promise<T> {
    const run = this.#writes.then(async () => {
      const draft = structuredClone(this.#state);
      const result = mutation(draft);
      draft.changes = draft.changes.slice(-CHANGE_LIMIT);
      const next = ownerControlsSchema.parse(draft);
      await this.#store.save(next);
      this.#state = next;
      return result;
    });
    this.#writes = run.catch(() => undefined);
    return run;
  }

  effort(place: ReplyPlace): ReplyEffort { return this.#state.effort[place] ?? 'auto'; }
  setEffort(place: ReplyPlace, effort: ReplyEffort): Promise<void> {
    return this.update(draft => { if (effort === 'auto') delete draft.effort[place]; else draft.effort[place] = effort; });
  }

  quiet(now = Date.now()): boolean { return this.#state.quietUntil !== null && Date.parse(this.#state.quietUntil) > now; }

  /** Messages of a conversation from where the owner last said to start over. */
  fromContextStart<T extends { createdAt: string }>(sessionId: string, messages: T[]): T[] {
    const start = this.#state.contextStarts[sessionId];
    return start === undefined ? messages : messages.filter(message => message.createdAt >= start);
  }

  /** Deleted conversations and tasks leave nothing behind here. */
  prune(sessions: ReadonlySet<string>, schedules: ReadonlySet<string>): Promise<void> {
    const stale = Object.keys(this.#state.contextStarts).some(id => !sessions.has(id)) || Object.keys(this.#state.trials).some(id => !schedules.has(id));
    return !stale ? Promise.resolve() : this.update(draft => {
      for (const id of Object.keys(draft.contextStarts)) if (!sessions.has(id)) delete draft.contextStarts[id];
      for (const id of Object.keys(draft.trials)) if (!schedules.has(id)) delete draft.trials[id];
    });
  }
}
