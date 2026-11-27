import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { WeChatMomentInteractionResult } from '../../../shared/wechat-social';
import { encryptJson } from '../../persistence/encryption';
import type { WeChatArticleGuard } from './wechat-articles';
import { completeWeChatEvidence, wechatLocalEvidenceRoute } from './wechat-evidence';
import { WeChatMomentAutomation } from './wechat-moment-automation';
import type { MomentActionLease, WorkerMomentInteraction } from './wechat-social';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-social-test-'));
  roots.push(root);
  let now = 1_800_000_000_000;
  const post = { author: '合成好友', text: '山上的桂花开了', at: now / 1000 - 60, images: 0 };
  const binding = vi.fn(async () => 'a'.repeat(64));
  const models = vi.fn(async () => ['fixture:small', 'fixture:large']);
  const read = vi.fn(async () => ({ posts: [post] }));
  const comments = ['桂花开了，散步一定很香。', '桂花香能飘多远呀？', '桂花季散步真舒服。', '路边也有桂花吗？'];
  let replies = 0;
  const complete = vi.fn<(binding: string, prompt: string, data: string, guard: WeChatArticleGuard, model?: string | null) => Promise<string>>(async () =>
    JSON.stringify({ anchor: '桂花', comment: comments[replies++ % comments.length] }));
  const act = vi.fn<(input: WorkerMomentInteraction, lease: MomentActionLease) => Promise<WeChatMomentInteractionResult>>(async () => ({ status: 'sent' }));
  const quiet = vi.fn<(at: number) => boolean>(() => false);
  const settingsPath = join(root, 'settings.enc');
  const key = Buffer.alloc(32, 0x37);
  const make = () => new WeChatMomentAutomation(settingsPath, { getVaultKey: async () => key },
    { active: () => true, quiet, binding, read, models, complete, act }, () => now);
  const service = make();
  let token = '';
  return { service, make, binding, read, models, complete, act, quiet, post, settingsPath, key,
    advance(ms: number, newPost = false) {
      now += ms;
      if (newPost) read.mockResolvedValue({ posts: [{ ...post, at: now / 1000 - 1 }] });
    },
    set(likes: boolean, comments: boolean) { return service.set({ likes, comments, editToken: token }); },
    async enable(likes: boolean, comments: boolean) {
      token = (await service.get()).editToken;
      await service.set({ likes, comments, editToken: token });
    } };
}

it('stays idle by default and starts each enabled action only on subsequent posts', async () => {
  const f = await fixture();
  await f.service.tick();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.binding).not.toHaveBeenCalled();
  await f.enable(true, false);
  await f.service.tick();
  expect(f.act).not.toHaveBeenCalled();
  f.advance(300_000, true);
  await f.enable(true, true); // The currently visible post predates comment permission.
  await f.service.tick();
  expect(f.act.mock.calls.map(([input]) => input.action)).toEqual(['like']);
  f.advance(1_800_001, true);
  await f.service.tick();
  expect(f.act.mock.calls.map(([input]) => input.action)).toEqual(['like', 'like', 'comment']);
  expect(f.complete.mock.calls[0]?.[2]).toBe(JSON.stringify({ text: f.post.text }));
  expect((await f.service.get()).lastAttempt).toMatchObject({ like: 'sent', comment: 'sent' });
});

it('preserves the per-post reservation, cool-down and rolling three-post cap across restarts', async () => {
  const f = await fixture();
  await f.enable(true, true);
  f.advance(10_000, true);
  f.act.mockResolvedValueOnce({ status: 'uncertain' });
  await Promise.all([f.service.tick(), f.service.tick()]);
  const restarted = f.make();
  await restarted.tick();
  f.advance(1_800_001);
  await restarted.tick(); // Same post, even after an uncertain result.
  expect(f.act).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 3; i++) { f.advance(1_800_001, true); await restarted.tick(); }
  expect(f.act).toHaveBeenCalledTimes(6);
  f.advance(86_400_001, true);
  await restarted.tick();
  expect(f.act).toHaveBeenCalledTimes(8);
});

it('keeps quiet hours, a changed binding and unusable model output from posting a comment', async () => {
  const f = await fixture();
  await f.enable(false, true);
  f.advance(60_000, true);
  f.quiet.mockReturnValue(true);
  await f.service.tick();
  expect(f.read).not.toHaveBeenCalled();
  f.quiet.mockReturnValue(false);
  f.advance(300_000);
  f.complete.mockResolvedValueOnce('{"anchor":null,"comment":null}');
  await f.service.tick();
  expect((await f.service.get()).lastAttempt?.comment).toBe('skipped');
  f.advance(1_800_001, true);
  f.complete.mockResolvedValueOnce('model diagnostic text');
  await f.service.tick();
  expect((await f.service.get()).lastAttempt?.comment).toBe('model-error');
  f.advance(1_800_001, true);
  f.binding.mockResolvedValue('b'.repeat(64));
  await expect(f.service.tick()).rejects.toThrow('wechat.unavailable');
  expect(await f.service.get()).toMatchObject({ likes: false, comments: false, available: true });
  expect(f.act).not.toHaveBeenCalled();
});

it('revokes an in-progress draft before a send and allows disabling while the worker is offline', async () => {
  const f = await fixture();
  await f.enable(false, true);
  f.advance(60_000, true);
  let notifyStarted!: () => void;
  let finish!: (text: string) => void;
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  f.complete.mockImplementationOnce(() => { notifyStarted(); return new Promise<string>(resolve => { finish = resolve; }); });
  const running = f.service.tick();
  await started;
  const disabling = f.set(false, false);
  finish('{"anchor":"桂花","comment":"桂花的香气。"}');
  await Promise.allSettled([running]);
  await disabling;
  expect(f.act).not.toHaveBeenCalled();
  await f.enable(true, true);
  f.binding.mockRejectedValue(new Error('offline'));
  await expect(f.service.get()).resolves.toMatchObject({ likes: true, comments: true, available: false });
  await f.set(false, true);
  await expect(f.set(true, true)).rejects.toThrow('wechat.unavailable');
  await f.set(false, false);
  expect((await f.service.get()).comments).toBe(false);
});

it('rejects an old console edit token after switching accounts even if another view read the new settings', async () => {
  const f = await fixture();
  const original = await f.service.get();
  await f.service.set({ ...original, model: 'fixture:large' });
  f.binding.mockResolvedValue('b'.repeat(64));
  const replacement = await f.service.get();
  expect(replacement.model).toBeNull();
  await expect(f.service.set({ editToken: original.editToken, likes: true, comments: true })).rejects.toThrow();
  expect(replacement.editToken).not.toEqual(original.editToken);
  await f.service.set({ editToken: replacement.editToken, likes: true, comments: false });
  expect((await f.service.get()).likes).toBe(true);
});

it('opens older encrypted settings, keeps a pinned model across older console saves and restarts, and clears it on explicit null', async () => {
  const f = await fixture();
  const legacy = { binding: await f.binding(), likesSince: 1000, commentsSince: null, attempts: [] };
  await writeFile(f.settingsPath, JSON.stringify(encryptJson(legacy, f.key)));
  const view = await f.service.get();
  expect(view).toMatchObject({ model: null, likes: true, comments: false });
  await f.service.set({ editToken: view.editToken, likes: false, comments: true, model: 'fixture:large' });
  await f.service.set({ editToken: view.editToken, likes: true, comments: true });
  expect(f.models).toHaveBeenCalledTimes(1);
  const reopened = f.make();
  const next = await reopened.get();
  expect(next).toMatchObject({ likes: true, comments: true, model: 'fixture:large' });
  f.advance(60_000, true);
  await reopened.tick();
  expect(f.complete.mock.calls.map(call => call[4])).toEqual(['fixture:large']);
  await reopened.set({ editToken: next.editToken, likes: true, comments: true, model: null });
  expect((await f.make().get()).model).toBeNull();
  f.advance(1_800_001, true);
  await reopened.tick();
  expect(f.complete.mock.calls.at(-1)?.[4]).toBeNull();
  expect(f.models).toHaveBeenCalledTimes(1);
});

it('validates a changed pin and a re-enabled pin, while allowing comments to be disabled when the pinned model is gone', async () => {
  const f = await fixture();
  const { editToken } = await f.service.get();
  const turn = { editToken, likes: false, comments: true };
  await expect(f.service.set({ ...turn, comments: false, model: 'not-installed' })).rejects.toThrow('wechat.modelUnavailable');
  expect(await f.service.get()).toMatchObject({ comments: false, model: null });
  await f.service.set({ ...turn, model: 'fixture:small' });
  f.models.mockResolvedValue([]);
  f.advance(60_000, true);
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ remote_model: 'cloud-only', details: { format: 'gguf' } }));
  const captureBinding = vi.fn(async () => { throw Error('Unexpected remote lookup'); });
  f.complete.mockImplementation((_binding, prompt, data, guard, model) => completeWeChatEvidence({
    prompt, data, guard, providers: { acquireLocalEmbeddingSlot: async () => () => {}, captureBinding },
    select: async () => wechatLocalEvidenceRoute(model ?? 'fixture:default'),
  }));
  try {
    await f.service.tick();
    expect(network.mock.calls.map(([url, init]) => [String(url), JSON.parse(String(init?.body))])).toEqual([
      ['http://127.0.0.1:11434/api/show', { model: 'fixture:small', verbose: false }],
    ]);
    expect(captureBinding).not.toHaveBeenCalled();
  } finally { network.mockRestore(); }
  expect(f.complete.mock.calls.map(call => call[4])).toEqual(['fixture:small']);
  expect((await f.service.get()).lastAttempt?.comment).toBe('model-error');
  expect(f.act).not.toHaveBeenCalled();
  await f.service.set({ ...turn, comments: false, model: 'fixture:small' });
  expect(f.models).toHaveBeenCalledTimes(2);
  await expect(f.service.set(turn)).rejects.toThrow('wechat.modelUnavailable');
  expect(await f.service.get()).toMatchObject({ comments: false, model: 'fixture:small' });
});

it('rechecks the account after listing models before saving a new pin', async () => {
  const f = await fixture();
  const { editToken } = await f.service.get();
  f.models.mockImplementationOnce(async () => {
    f.binding.mockResolvedValue('b'.repeat(64));
    return ['fixture:large'];
  });
  await expect(f.service.set({ editToken, likes: true, comments: true, model: 'fixture:large' })).rejects.toThrow('wechat.unavailable');
  expect(await f.service.get()).toMatchObject({ likes: false, comments: false, model: null });
  f.binding.mockResolvedValue('a'.repeat(64));
  expect(await f.service.get()).toMatchObject({ likes: false, comments: false, model: null });
});

it('bounds the worker lease at the next quiet minute and cancels an open menu when disabled', async () => {
  const f = await fixture();
  await f.enable(true, true);
  f.advance(10_000, true);
  const boundary = 1_800_000_060_000;
  f.quiet.mockImplementation((at: number) => at >= boundary);
  let ready!: () => void;
  const waitingForClick = new Promise<void>(resolve => { ready = resolve; });
  f.act.mockImplementationOnce(async (_input, lease) => {
    expect(lease.validUntil).toBe(boundary);
    ready();
    await new Promise<void>(resolve => lease.signal.addEventListener('abort', () => resolve(), { once: true }));
    return { status: 'unavailable' };
  });
  const running = f.service.tick();
  await waitingForClick;
  await Promise.all([f.set(false, false), running.catch(() => undefined)]);
  expect(f.act).toHaveBeenCalledTimes(1);
  expect(f.complete).not.toHaveBeenCalled();
  expect((await f.service.get()).lastAttempt?.like).toBe('unavailable');
});

it('rewrites an echoed post once and skips a draft whose supposed anchor is absent', async () => {
  const f = await fixture();
  await f.enable(false, true);
  f.advance(30_000, true);
  f.complete.mockResolvedValueOnce(JSON.stringify({ anchor: '桂花', comment: f.post.text }))
    .mockResolvedValueOnce('{"anchor":"玫瑰","comment":"玫瑰真香。"}');
  await f.service.tick();
  expect(f.complete).toHaveBeenCalledTimes(2);
  expect(f.act).not.toHaveBeenCalled();
  expect((await f.service.get()).lastAttempt?.comment).toBe('skipped');
});

it('honors author requests per action, choosing the next eligible post without consuming a slot on an opt-out', async () => {
  const f = await fixture();
  await f.enable(true, true);
  f.advance(60_000);
  const at = f.post.at + 100;
  const noReactions = { ...f.post, text: '这条仅做记录，请不要点赞，也不要评论。', at };
  const noEnglishReactions = { ...f.post, text: 'No likes or comments please.', at };
  const onlyLike = { ...f.post, text: '准备把画册送人，请勿评论。', at };
  f.read.mockResolvedValueOnce({ posts: [noReactions, noEnglishReactions] });
  await f.service.tick();
  expect((await f.service.get()).lastAttempt).toBeUndefined();
  f.advance(300_000);
  f.read.mockResolvedValueOnce({ posts: [noReactions, onlyLike] });
  await f.service.tick();
  expect(f.act.mock.calls.map(([input]) => [input.post.text, input.action])).toEqual([[onlyLike.text, 'like']]);
  expect(f.complete).not.toHaveBeenCalled();
  f.advance(1_800_000);
  const onlyComment = { ...f.post, text: '今天在公园闻到了桂花香。请勿点赞。', at };
  f.read.mockResolvedValueOnce({ posts: [onlyComment] });
  await f.service.tick();
  expect(f.act.mock.calls.at(-1)?.[0]).toMatchObject({ action: 'comment', post: onlyComment });
});

it('rewrites a repeated public comment after restart without storing the original text', async () => {
  const f = await fixture();
  await f.enable(false, true);
  f.advance(30_000, true);
  const repeated = JSON.stringify({ anchor: '桂花', comment: '桂花香能飘多远呀！' });
  f.complete.mockResolvedValueOnce(repeated);
  await f.service.tick();
  const reopened = f.make();
  f.advance(1_800_001, true);
  f.complete.mockResolvedValueOnce(repeated.replace('！', '。'))
    .mockResolvedValueOnce('{"anchor":"桂花","comment":"散步遇到桂花也太幸福了。"}');
  await reopened.tick();
  expect(f.act.mock.calls.map(([input]) => input.action === 'comment' && input.comment)).toEqual([
    '桂花香能飘多远呀！', '散步遇到桂花也太幸福了。',
  ]);
  expect(JSON.parse(f.complete.mock.calls.at(-1)![2])).toMatchObject({ text: f.post.text, rejectedDraft: '桂花香能飘多远呀。' });
});

it('requires a whole English topic and accepts capitalization differences', async () => {
  const f = await fixture();
  await f.enable(false, true);
  f.advance(60_000);
  const post = { ...f.post, text: 'Our party moved to the garden.', at: f.post.at + 100 };
  f.read.mockResolvedValueOnce({ posts: [post] });
  f.complete.mockResolvedValueOnce('{"anchor":"art","comment":"Art sounds fun!"}')
    .mockResolvedValueOnce('{"anchor":"Garden","comment":"Garden parties are my favorite."}');
  await f.service.tick();
  expect(f.act.mock.calls[0]?.[0]).toMatchObject({ action: 'comment', comment: 'Garden parties are my favorite.' });
  expect(f.complete).toHaveBeenCalledTimes(2);
});

it('drops invented dates, unfinished lines and claims about an unseen picture before sending', async () => {
  for (const bad of ['This record player must be from the 1970s.', 'That record player sounds warm,', 'The record player looks so new!']) {
    const f = await fixture();
    await f.enable(false, true);
    f.advance(60_000);
    f.read.mockResolvedValue({ posts: [{ ...f.post, text: 'My record player works again.', at: f.post.at + 100 }] });
    f.complete.mockResolvedValue(JSON.stringify({ anchor: 'record player', comment: bad }));
    await f.service.tick();
    expect(f.act).not.toHaveBeenCalled();
    expect((await f.service.get()).lastAttempt?.comment).toBe('skipped');
  }
});
