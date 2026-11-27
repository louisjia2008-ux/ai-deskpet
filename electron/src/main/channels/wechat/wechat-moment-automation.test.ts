import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { WeChatMomentInteractionResult } from '../../../shared/wechat-social';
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
  const read = vi.fn(async () => ({ posts: [post] }));
  const complete = vi.fn<(binding: string, prompt: string, data: string) => Promise<string>>(async () => '{"anchor":"桂花","comment":"桂花开了，散步一定很香。"}');
  const act = vi.fn<(input: WorkerMomentInteraction, lease: MomentActionLease) => Promise<WeChatMomentInteractionResult>>(async () => ({ status: 'sent' }));
  const quiet = vi.fn<(at: number) => boolean>(() => false);
  const make = () => new WeChatMomentAutomation(join(root, 'settings.enc'), { getVaultKey: async () => Buffer.alloc(32, 0x37) },
    { active: () => true, quiet, binding, read, complete, act }, () => now);
  const service = make();
  let token = '';
  return { service, make, binding, read, complete, act, quiet, post,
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
  f.binding.mockResolvedValue('b'.repeat(64));
  const replacement = await f.service.get();
  await expect(f.service.set({ editToken: original.editToken, likes: true, comments: true })).rejects.toThrow();
  expect(replacement.editToken).not.toEqual(original.editToken);
  await f.service.set({ editToken: replacement.editToken, likes: true, comments: false });
  expect((await f.service.get()).likes).toBe(true);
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
