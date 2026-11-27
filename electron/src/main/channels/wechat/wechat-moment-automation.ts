import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { wechatMomentAttemptSchema, type WeChatMomentAutomationSettings,
  type WeChatMomentAutomationState, type WeChatMomentInteractionResult } from '../../../shared/wechat-social';
import { wechatModelSchema } from '../../../shared/wechat-channel';
import { EncryptedJsonStore, type VaultKeyProvider } from '../../persistence/encrypted-json-store';
import type { WeChatArticleGuard } from './wechat-articles';
import { draftMomentComment, momentCommentKey } from './wechat-moment-comment';
export { momentCommentFormat } from './wechat-moment-comment';
import { canLocateMoment, type MomentActionLease, type WorkerMomentInteraction, type WorkerPost } from './wechat-social';

const HALF_HOUR = 30 * 60_000;
const DAY = 24 * 60 * 60_000;
const timestamp = z.number().int().nonnegative();
const stateSchema = z.strictObject({
  binding: z.string().regex(/^[a-f0-9]{64}$/u).nullable(),
  likesSince: timestamp.nullable(), commentsSince: timestamp.nullable(), model: wechatModelSchema.nullable().default(null),
  attempts: z.array(wechatMomentAttemptSchema.extend({ key: z.string().regex(/^[a-f0-9]{64}$/u), commentKey: z.string().regex(/^[a-f0-9]{64}$/u).optional() })).max(3),
});
type State = z.infer<typeof stateSchema>;
const empty = (): State => ({ binding: null, likesSince: null, commentsSince: null, model: null, attempts: [] });
const keyFor = (post: WorkerPost) => createHash('sha256').update(JSON.stringify([post.author, post.text, post.at, post.images])).digest('hex');
const chineseAction = '(?:点[赞讚]|點[赞讚]|按讚|评论|評論|留言|互动|互動)';
const englishAction = '(?:likes?|comments?|repl(?:y|ies)|interactions?)';
const chineseOptOut = new RegExp('(?:请勿|請勿|不要|別|别|不必|不用|无需|無需|谢绝|謝絕)\\s*(?:给我|給我)?\\s*'
  + '(' + chineseAction + '(?:[\\s、/，,和或及与與]*' + chineseAction + ')*)', 'gu');
const englishOptOut = new RegExp("(?:^|[.!?;:,]\\s*|\\bplease\\s+)(?:no|do not|don['’]t)\\s+"
  + '(' + englishAction + '(?:(?:\\s*[,/&]\\s*|\\s+(?:or|and)\\s+)' + englishAction + ')*)\\b', 'giu');

// Check each action before using a slot, opening WeChat, or calling the model.
function allowedMomentActions(post: WorkerPost, likesSince: number | null, commentsSince: number | null) {
  const at = post.at * 1000;
  let like = likesSince !== null && at > likesSince;
  let comment = commentsSince !== null && at > commentsSince;
  for (const refusal of [chineseOptOut, englishOptOut]) {
    for (const match of post.text.matchAll(refusal)) {
      const actions = match[1]!;
      if (/[赞讚]|互[动動]|like|interaction/iu.test(actions)) like = false;
      if (/评|評|留言|互[动動]|comment|repl|interaction/iu.test(actions)) comment = false;
    }
  }
  return { like, comment };
}

interface Host {
  active(): boolean;
  quiet(now: number): boolean;
  binding(): Promise<string>;
  read(binding: string, until: number): Promise<{ posts: WorkerPost[] }>;
  models(): Promise<string[]>;
  complete(binding: string, prompt: string, data: string, guard: WeChatArticleGuard, model?: string | null): Promise<string>;
  act(input: WorkerMomentInteraction, lease: MomentActionLease): Promise<WeChatMomentInteractionResult>;
}

export class WeChatMomentAutomation {
  readonly #store: EncryptedJsonStore<State>;
  #pending: Promise<void> | null = null;
  #controller: AbortController | null = null;
  #saving: Promise<void> | null = null;
  #nextCheck = 0;
  #view: { binding: string | null; token: string } | null = null;

  constructor(path: string, vault: VaultKeyProvider, private readonly host: Host, private readonly now = Date.now) {
    this.#store = new EncryptedJsonStore({ path, vault, schema: stateSchema, defaultValue: empty });
  }

  async get(): Promise<WeChatMomentAutomationState> {
    const current = await this.#store.load();
    const binding = this.host.active() ? await this.host.binding().catch(() => null) : null;
    const effectiveBinding = binding ?? current.binding;
    if (!this.#view || this.#view.binding !== effectiveBinding) this.#view = { binding: effectiveBinding, token: randomUUID() };
    const shown = !binding || binding === current.binding ? current : empty();
    const last = shown.attempts.at(-1);
    return { editToken: this.#view.token, model: shown.model, likes: shown.likesSince !== null, comments: shown.commentsSince !== null,
      available: Boolean(binding) && this.host.active(),
      ...(last && binding ? { lastAttempt: { at: last.at, like: last.like, comment: last.comment } } : {}) };
  }

  async set(input: WeChatMomentAutomationSettings): Promise<void> {
    if (this.#saving || input.editToken !== this.#view?.token || !this.host.active()) throw Error('wechat.unavailable');
    this.#controller?.abort();
    this.#saving = this.#configure(input);
    try { await this.#saving; }
    finally { this.#saving = null; this.#nextCheck = 0; }
  }

  async #configure(input: WeChatMomentAutomationSettings): Promise<void> {
    await this.#pending?.catch(() => undefined);
    const current = await this.#store.load();
    const binding = await this.host.binding().catch(() => null);
    if (input.editToken !== this.#view?.token || (binding ?? current.binding) !== this.#view.binding || !this.host.active()) throw Error('wechat.unavailable');
    const same = binding === null || current.binding === binding;
    const old = same ? current : empty();
    const enabling = (input.likes && old.likesSince === null) || (input.comments && old.commentsSince === null);
    if (enabling && !binding) throw Error('wechat.unavailable');
    const model = input.model === undefined ? old.model : input.model;
    if (model !== null && (model !== old.model || (input.comments && old.commentsSince === null))) {
      if (!binding) throw Error('wechat.unavailable');
      if (!(await this.host.models()).includes(model)) throw Error('wechat.modelUnavailable');
      // Listing local models can outlive the account or settings view that initiated this change.
      if (await this.host.binding() !== binding || input.editToken !== this.#view?.token || !this.host.active()) throw Error('wechat.unavailable');
    }
    await this.#store.save({ ...old, model, binding: binding ?? current.binding,
      likesSince: input.likes ? old.likesSince ?? this.now() : null,
      commentsSince: input.comments ? old.commentsSince ?? this.now() : null });
  }

  tick(): Promise<void> {
    const now = this.now();
    if (this.#pending) {
      if (!this.host.active() || this.host.quiet(now)) this.#controller?.abort();
      return this.#pending;
    }
    if (this.#saving || !this.host.active() || now < this.#nextCheck) return Promise.resolve();
    this.#nextCheck = now + 5 * 60_000;
    if (this.host.quiet(now)) return Promise.resolve();
    const controller = this.#controller = new AbortController();
    this.#pending = this.#run(controller.signal).finally(() => { this.#pending = null; this.#controller = null; });
    return this.#pending;
  }

  async #run(signal: AbortSignal): Promise<void> {
    const state = await this.#store.load();
    const { binding, likesSince, commentsSince } = state;
    if (!binding || (likesSince === null && commentsSince === null)) return;
    const now = this.now();
    const recent = state.attempts.filter(attempt => attempt.at > now - DAY);
    if (recent.length >= 3 || recent.some(attempt => attempt.at > now - HALF_HOUR)) return;
    const assertCurrent = async (): Promise<void> => {
      signal.throwIfAborted();
      if (!this.host.active() || await this.host.binding() !== binding || !this.host.active() || this.host.quiet(this.now())) throw Error('wechat.unavailable');
      signal.throwIfAborted();
    };
    const act = (input: WorkerMomentInteraction) => {
      const start = this.now();
      // Quiet hours change at a local minute boundary. The worker checks this deadline at the click.
      let validUntil = start + 180_000;
      for (let minute = start - start % 60_000 + 60_000; minute < validUntil; minute += 60_000) {
        if (this.host.quiet(minute)) validUntil = minute;
      }
      return this.host.act(input, { signal, validUntil });
    };
    await assertCurrent();
    const batch = await this.host.read(binding, Math.floor(now / 1000));
    let selected: { post: WorkerPost; like: boolean; comment: boolean } | undefined;
    for (const post of batch.posts) {
      const at = post.at * 1000;
      if (!canLocateMoment(post) || at > now || at <= now - DAY || recent.some(attempt => attempt.key === keyFor(post))) continue;
      const actions = allowedMomentActions(post, likesSince, commentsSince);
      if (actions.like || actions.comment) { selected = { post, ...actions }; break; }
    }
    if (!selected) return;
    const { post } = selected;
    await assertCurrent();
    const attempt: State['attempts'][number] = { key: keyFor(post), at: this.now() };
    const save = () => this.#store.save({ ...state, attempts: [...recent, attempt] });
    // Reserve before model generation or any UI action. An interrupted operation is never replayed.
    await save();
    if (selected.like) {
      attempt.like = 'uncertain';
      await save();
      await assertCurrent();
      try { attempt.like = (await act({ binding, post, action: 'like' })).status; }
      finally { await save(); }
    }
    if (!selected.comment) return;
    await assertCurrent();
    let draft: string | null;
    try {
      const previous = new Set(recent.flatMap(item =>
        item.commentKey && (item.comment === 'sent' || item.comment === 'already' || item.comment === 'uncertain') ? [item.commentKey] : []));
      draft = await draftMomentComment(post.text, previous,
        (prompt, data) => this.host.complete(binding, prompt, data, { signal, assertCurrent }, state.model), assertCurrent);
    } catch {
      signal.throwIfAborted();
      attempt.comment = 'model-error';
      await save();
      return;
    }
    if (!draft) { attempt.comment = 'skipped'; await save(); return; }
    await assertCurrent();
    attempt.comment = 'uncertain';
    attempt.commentKey = momentCommentKey(draft);
    await save();
    await assertCurrent();
    try { attempt.comment = (await act({ binding, post, action: 'comment', comment: draft })).status; }
    finally { await save(); }
  }

  async drain(): Promise<void> {
    this.#controller?.abort();
    await Promise.allSettled([this.#pending, this.#saving]);
    this.#view = null;
    this.#nextCheck = 0;
  }
}
