import { randomUUID } from 'node:crypto';
import type { WeChatMomentInteraction, WeChatMomentInteractionResult, WeChatSocialAPI } from '../../../shared/wechat-social';

export interface WorkerPost { author: string; text: string; images: number; at: number }
// At the worker's cache limit, a caption may be a prefix of a longer post.
export const canLocateMoment = (post: WorkerPost): boolean => Boolean(post.text.trim())
  && post.text.length < 600 && post.author.length <= 80 && post.images <= 18;
export interface MomentActionLease { signal: AbortSignal; validUntil: number }
export type WorkerMomentInteraction = { binding: string; post: WorkerPost } & (
  { action: 'like' } | { action: 'comment'; comment: string }
);
interface MomentsHost {
  active(): boolean;
  binding(): Promise<string>;
  read(binding: string, untilSeconds: number): Promise<{ posts: WorkerPost[]; truncated: boolean }>;
  act(input: WorkerMomentInteraction): Promise<WeChatMomentInteractionResult>;
}

/** An action can only reference a selection issued by the most recent console read. */
export class WeChatSocialMoments implements Pick<WeChatSocialAPI, 'listSocialMoments' | 'interactMoment'> {
  #selection: { binding: string; expires: number; posts: Map<string, WorkerPost> } | null = null;
  #pending: Promise<unknown> | null = null;
  constructor(private readonly host: MomentsHost, private readonly now = Date.now) {}

  async #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.host.active() || this.#pending) throw Error('wechat.unavailable');
    const pending = operation();
    this.#pending = pending;
    try { return await pending; }
    finally { this.#pending = null; }
  }

  listSocialMoments(): ReturnType<WeChatSocialAPI['listSocialMoments']> {
    return this.#exclusive(async () => {
      this.#selection = null;
      const binding = await this.host.binding();
      const until = Math.floor(this.now() / 1_000);
      const batch = await this.host.read(binding, until);
      if (await this.host.binding() !== binding || !this.host.active()) throw Error('wechat.unavailable');
      const records = new Map<string, WorkerPost>();
      for (const post of batch.posts) {
        if (canLocateMoment(post) && post.at <= until && post.at > until - 86_400) records.set(randomUUID(), post);
      }
      this.#selection = { binding, expires: this.now() + 10 * 60_000, posts: records };
      return { posts: [...records].map(([id, post]) => ({ ...post, id, at: post.at * 1_000 })), truncated: batch.truncated };
    });
  }

  interactMoment(input: WeChatMomentInteraction): Promise<WeChatMomentInteractionResult> {
    return this.#exclusive(async () => {
      const selection = this.#selection;
      const post = selection?.posts.get(input.id);
      if (!selection || !post || this.now() >= selection.expires) return { status: 'unavailable' };
      if (await this.host.binding() !== selection.binding || !this.host.active()) {
        this.#selection = null;
        return { status: 'unavailable' };
      }
      const target = { binding: selection.binding, post };
      const action = input.action === 'like' ? { action: input.action } : { action: input.action, comment: input.comment };
      // A worker may lose its reply after WeChat accepted the action.
      return this.host.act({ ...target, ...action }).catch(() => ({ status: 'uncertain' as const }));
    });
  }

  async drain(): Promise<void> {
    await this.#pending?.catch(() => undefined);
    this.#selection = null;
  }
}
