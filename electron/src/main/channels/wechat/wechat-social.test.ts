import { describe, expect, it, vi } from 'vitest';
import { wechatMomentInteractionSchema } from '../../../shared/wechat-social';
import { WeChatSocialMoments } from './wechat-social';

const now = 1_800_000_000_000;
const post = { author: '测试好友', text: '今天去爬山', images: 1, at: now / 1_000 - 4 };
function fixture() {
  const binding = vi.fn(async () => 'first');
  const read = vi.fn(async () => ({ posts: [post, { ...post, text: '' }, { ...post, text: '山'.repeat(600) },
    { ...post, at: now / 1_000 - 90_000 }], truncated: true }));
  const act = vi.fn(async () => ({ status: 'sent' as const }));
  const clock = vi.fn(() => now);
  return { api: new WeChatSocialMoments({ active: () => true, binding, read, act }, clock), binding, act, clock };
}

describe('console Moments selections', () => {
  it('carries the selected unmodified worker row and discards prior lists', async () => {
    const { api, act } = fixture();
    const first = await api.listSocialMoments();
    expect(first.posts).toHaveLength(1);
    const initial = first.posts[0]!;
    expect(initial.at).toBe(post.at * 1_000);
    expect(first.truncated).toBe(true);
    const next = await api.listSocialMoments();
    await expect(api.interactMoment({ id: initial.id, action: 'like' })).resolves.toEqual({ status: 'unavailable' });
    expect(act).not.toHaveBeenCalled();
    await api.interactMoment({ id: next.posts[0]!.id, action: 'comment', comment: '一路好风景' });
    expect(act).toHaveBeenCalledExactlyOnceWith({ binding: 'first', post, action: 'comment', comment: '一路好风景' });
  });

  it('invalidates stale, expired and cross-account selections before touching WeChat', async () => {
    const { api, binding, act, clock } = fixture();
    const feed = await api.listSocialMoments();
    const input = { id: feed.posts[0]!.id, action: 'like' as const };
    binding.mockResolvedValue('second');
    await expect(api.interactMoment(input)).resolves.toEqual({ status: 'unavailable' });
    const fresh = await api.listSocialMoments();
    clock.mockReturnValue(now + 600_001);
    await expect(api.interactMoment({ ...input, id: fresh.posts[0]!.id })).resolves.toEqual({ status: 'unavailable' });
    expect(act).not.toHaveBeenCalled();
  });

  it('rejects forged targets, empty and multiline comments, and overlong text at IPC', () => {
    const id = 'd5b9658c-8079-4335-b2b2-be88aa8a67cc';
    const command = { id, action: 'comment' };
    expect(wechatMomentInteractionSchema.parse({ ...command, comment: ' 好！ ' })).toEqual({ ...command, comment: '好！' });
    for (const comment of ['', '\n你好', '好\n呀', '文'.repeat(121), '好\u2067呀']) {
      expect(wechatMomentInteractionSchema.safeParse({ ...command, comment }).success).toBe(false);
    }
    expect(wechatMomentInteractionSchema.safeParse({ id, action: 'like', post }).success).toBe(false);
  });
});
