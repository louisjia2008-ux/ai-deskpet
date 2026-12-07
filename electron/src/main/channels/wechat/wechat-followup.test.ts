// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { wechatFollowupSettingsSchema } from '../../../shared/wechat-followup';
import { DomainRepository } from '../../domain/repository';
import { TaskService } from '../../domain/task-service';
import { decryptBytes, encryptJson } from '../../persistence/encryption';
import { WeChatChannel } from './wechat-channel';
import type { WeChatDigestContext } from './wechat-digest-scheduler';
import type { WeChatFollowupEvidenceRow } from './wechat-followup-evidence';
import { WeChatFollowup } from './wechat-followup';

const binding = 'a'.repeat(64);
const otherBinding = 'b'.repeat(64);
const groupId = 'c'.repeat(64);
const otherGroup = 'd'.repeat(64);
const mentionId = 'e'.repeat(64);
const replyId = 'f'.repeat(64);
const authorId = '1'.repeat(64);
const original = '示例报名 周四下午6点前确认一下';
const groupTitle = '示例指定群';
const otherRequest = '示例材料请你发一下';
const minute = 60_000;
const start = Date.parse('2026-11-16T09:00:00+08:00');
const startSeconds = Math.floor(start / 1_000);
const roots: string[] = [];
type Host = ConstructorParameters<typeof WeChatFollowup>[2];

async function fixture({ cloud = false, secondGroup = false, startAt = start }: { cloud?: boolean; secondGroup?: boolean; startAt?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-wechat-followup-'));
  roots.push(root);
  const path = join(root, 'followup.enc.json');
  const vault = { getVaultKey: async () => Buffer.alloc(32, 218) };
  const current = { now: startAt, binding: binding as string | null, available: true, paused: false, quiet: false, truncated: false,
    otherFailure: null as 'missing' | 'truncated' | 'read' | null };
  const mention: WeChatFollowupEvidenceRow = { id: mentionId, at: startAt / 1000 + 60, role: 'member',
    author: authorId, mentionsOwner: true, text: `@示例主人 ${original}` };
  const resolved: WeChatFollowupEvidenceRow = { id: replyId, at: startAt / 1000 + 240, role: 'owner', quoteId: mention.id, text: '确认了。' };
  const rows: WeChatFollowupEvidenceRow[] = [mention];
  const otherRows: WeChatFollowupEvidenceRow[] = [{ ...mention, id: '5'.repeat(64), at: startAt / 1000 + 90,
    text: `@示例主人 ${otherRequest}` }];
  const read = vi.fn<Host['read']>(async (owner, group, since, until) => {
    expect(owner).toBe(current.binding);
    expect(group === groupId || (secondGroup && group === otherGroup)).toBe(true);
    if (group === otherGroup && current.otherFailure === 'read') throw Error('fixture read failed');
    return { rows: (group === groupId ? rows : otherRows).filter(row => row.at >= since && row.at < until),
      truncated: group === groupId ? current.truncated : current.otherFailure === 'truncated' };
  });
  const deliverOwner = vi.fn<Host['deliverOwner']>(async () => 'sent');
  const summarize = vi.fn<Host['summarize']>(async ({ text }) => text);
  const addTodo = vi.fn<NonNullable<Host['addTodo']>>(async (_input, guard) => { await guard(); });
  const host: Host = { now: () => current.now, available: () => current.available, paused: async () => current.paused,
    quiet: () => current.quiet, ownerBinding: async () => current.binding, timezone: () => 'Asia/Shanghai',
    roster: async () => [{ id: groupId, title: groupTitle },
      ...(current.otherFailure === 'missing' ? [] : [{ id: otherGroup, title: '示例第二群' }])], read, summarize, deliverOwner, addTodo };
  const reopen = (storePath = path) => new WeChatFollowup(storePath, vault, host);
  const service = reopen();
  const assertCurrent = vi.fn(async () => {
    if (!current.available || current.binding !== binding) throw Error('wechat.authorityRevoked');
  });
  const guard = (): WeChatDigestContext => ({ binding, now: current.now, dueAt: current.now, signal: new AbortController().signal, assertCurrent });
  const settings = wechatFollowupSettingsSchema.parse({ groups: [{ id: groupId, cloud }, ...(secondGroup ? [{ id: otherGroup }] : [])], waitMinutes: 10 });
  await service.configure(binding, settings, assertCurrent);
  const move = (minutes: number) => { current.now = startAt + minutes * minute; };
  const prepare = async () => {
    const output = await service.generate(guard());
    return { text: output.messages[0]!, metadata: output.metadata?.[0] };
  };
  const send = ({ text, metadata }: Awaited<ReturnType<typeof prepare>>, target = service) =>
    target.deliverReport({ binding, deliveryId: '2'.repeat(64), text }, guard(), metadata);
  return { root, vault, path, current, rows, resolved, service, reopen, guard, assertCurrent, settings, move, prepare, send, read, summarize, deliverOwner, addTodo };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

// Only replace the physical worker. Envelope construction, reply cleaning and
// sent/retry/conflict/uncertain mapping go through the production channel.
function useOwnerLedger(f: Awaited<ReturnType<typeof fixture>>) {
  const channel = new WeChatChannel(f.root, '/no-vm-worker', null);
  const observations: Array<{ previous: string | null; status: string; sends: number }> = [];
  const run = vi.spyOn(channel as unknown as { run(args: string[], request: object): Promise<unknown> }, 'run')
    .mockImplementation(async (args, request) => {
      expect(args).toEqual(['owner-deliver']);
      const result = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-B',
        resolve('tests/support/followup-owner-ledger.py'), join(f.root, 'receipts.sqlite')], {
        cwd: f.root, input: JSON.stringify(request), encoding: 'utf8', timeout: 10_000,
      });
      const observation: (typeof observations)[number] = JSON.parse(result);
      observations.push(observation);
      return { status: observation.status };
    });
  const deliver: Host['deliverOwner'] = input => channel.deliverOwner({ ...input, recordTranscript: false });
  f.deliverOwner.mockImplementation(deliver);
  return { observations, run, deliver };
}

it.each([
  { observedClosure: true, secondText: '我明天下午四点交。', sameSecond: false },
  { observedClosure: false, secondText: '我明天下午三点交。', sameSecond: true },
])('delivers each actual promise once through the SQLite ledger (scanned while closed: $observedClosure)',
  async ({ observedClosure, secondText, sameSecond }) => {
    const f = await fixture(), { observations, deliver } = useOwnerLedger(f);
    f.rows[0]!.text = '@主人 请提交报告。';
    const promise = { ...f.resolved, text: '我明天下午三点交。' };
    f.rows.push(promise);
    f.move(12); await f.service.tick();
    const first = f.deliverOwner.mock.calls[0]![0];
    expect(observations).toEqual([{ previous: null, status: 'sent', sends: 1 }]);
    f.rows.push({ ...promise, id: '2'.repeat(64), at: startSeconds + 13 * 60, text: '报告已完成80%。' });
    f.move(16); await f.service.tick();
    expect(await f.service.list(binding)).toMatchObject([{ promised: true }]);
    expect(f.deliverOwner).toHaveBeenCalledOnce();

    const closed = { ...promise, id: '3'.repeat(64), at: startSeconds + 17 * 60, text: '报告已提交。' };
    f.rows.push(closed);
    if (observedClosure) {
      f.move(20); await f.service.tick();
      expect(await f.service.list(binding)).toEqual([]);
    }
    f.rows.push({ ...promise, id: '4'.repeat(64), at: sameSecond ? closed.at : startSeconds + 21 * 60, text: secondText });
    f.move(24); await f.service.tick();
    expect(f.deliverOwner).toHaveBeenCalledTimes(2);
    const second = f.deliverOwner.mock.calls[1]![0];
    expect(second.deliveryId).not.toBe(first.deliveryId);
    if (sameSecond) expect(second.text).toBe(first.text);
    else expect(second.text).toContain('明天下午四点');
    expect(observations).toEqual([{ previous: null, status: 'sent', sends: 1 }, { previous: null, status: 'sent', sends: 2 }]);
    expect(f.service.health().lastFailure).toBeNull();
    await f.service.drain();
    const restarted = f.reopen();
    f.move(28); await restarted.tick();
    expect(await restarted.list(binding)).toMatchObject([{ id: mentionId, promised: true }]);
    expect((await restarted.generate(f.guard())).messages).toEqual([]);
    expect(f.deliverOwner).toHaveBeenCalledTimes(2);
    // The production channel still fails closed for a real digest conflict.
    expect(await deliver({ ...first, text: first.text + ' 不同内容' })).toBe('uncertain');
    expect(observations.at(-1)).toEqual({ previous: 'conflict', status: 'conflict', sends: 2 });
  });

it('replays a frozen pending promise after a lost receipt without sending twice or changing its summary', async () => {
  const f = await fixture({ cloud: true }), { observations, run, deliver } = useOwnerLedger(f);
  f.rows[0]!.text = '@主人 请提交报告。';
  f.rows.push({ ...f.resolved, text: '我明天下午三点交。' });
  f.summarize.mockResolvedValueOnce('第一次的摘要');
  run.mockResolvedValueOnce({ status: 'busy' }); // Safe preflight; persists the batch, no ledger reservation.
  f.move(12); await f.service.tick();
  const pending = f.deliverOwner.mock.calls[0]![0];
  expect(pending.text).toContain('第一次的摘要');
  const checkpoint = join(f.root, 'pre-receipt.enc.json');
  await copyFile(f.path, checkpoint);
  f.summarize.mockResolvedValue('完全不同的摘要');
  f.deliverOwner.mockImplementationOnce(async input => {
    expect(await deliver(input)).toBe('sent');
    throw Error('lost upper-layer receipt');
  });
  f.move(16); await f.service.tick();
  expect(f.service.health().lastFailure?.code).toBe('wechat.digest_delivery_uncertain');
  await f.service.drain();
  f.move(20); await f.reopen().tick(); // A persisted uncertain result never retries.
  expect(f.deliverOwner).toHaveBeenCalledTimes(2);
  // Independently replay the pre-receipt checkpoint against the same SQLite
  // database, as if only the worker's successful receipt survived recovery.
  const recovery = f.reopen(checkpoint);
  await recovery.tick();
  expect(recovery.health().lastFailure).toBeNull();
  expect(f.deliverOwner.mock.calls.map(([input]) => input)).toEqual([pending, pending, pending]);
  expect(observations).toEqual([{ previous: null, status: 'sent', sends: 1 }, { previous: 'sent', status: 'sent', sends: 1 }]);
  await recovery.drain();
  f.move(24); await f.reopen(checkpoint).tick();
  expect(f.deliverOwner).toHaveBeenCalledTimes(3);
  expect(f.summarize).toHaveBeenCalledOnce();
});

it('revalidates each promise in a frozen mixed batch even when the new promise has identical text', async () => {
  const f = await fixture(), { observations, run } = useOwnerLedger(f);
  const another = '3'.repeat(64);
  const promise = { ...f.resolved, text: '我明天下午三点交。' };
  f.rows[0]!.text = '@主人 请提交报告。';
  f.rows.push(promise, { ...f.rows[0]!, id: another, text: '@主人 请提交文件。' },
    { ...promise, id: '4'.repeat(64), quoteId: another });
  run.mockResolvedValueOnce({ status: 'busy' });
  f.move(12); await f.service.tick();
  const [queued] = f.deliverOwner.mock.calls[0]!;
  expect(queued.text).toContain(mentionId.slice(0, 12)); expect(queued.text).toContain(another.slice(0, 12));
  f.rows.push({ ...promise, id: '5'.repeat(64), at: startSeconds + 13 * 60, text: '报告已提交。' },
    { ...promise, id: '6'.repeat(64), at: startSeconds + 14 * 60 });
  await f.service.drain();
  const restarted = f.reopen();
  f.move(16); await restarted.tick();
  const [remaining] = f.deliverOwner.mock.calls[1]!;
  expect(remaining.text).not.toContain(mentionId.slice(0, 12)); expect(remaining.text).toContain(another.slice(0, 12));
  f.move(20); await restarted.tick();
  const [renewal] = f.deliverOwner.mock.calls[2]!;
  expect(renewal.text).toContain(mentionId.slice(0, 12)); expect(renewal.text).not.toContain(another.slice(0, 12));
  expect(renewal.deliveryId).not.toBe(queued.deliveryId);
  expect(observations).toEqual([{ previous: null, status: 'sent', sends: 1 }, { previous: null, status: 'sent', sends: 2 }]);
});

it('keeps the existing ledger key for an unversioned pending promise across an upgrade', async () => {
  const f = await fixture(), { observations, run, deliver } = useOwnerLedger(f);
  f.rows[0]!.text = '@主人 请提交报告。';
  f.rows.push({ ...f.resolved, text: '我明天下午三点交。' });
  run.mockResolvedValueOnce({ status: 'busy' });
  f.move(12); await f.service.tick(); await f.service.drain();
  const key = await f.vault.getVaultKey();
  const old = JSON.parse(decryptBytes(JSON.parse(await readFile(f.path, 'utf8')), key).toString());
  delete old.items[0].promiseId;
  delete old.snoozeQueue[0].lines[0].item.promiseId;
  await writeFile(f.path, JSON.stringify(encryptJson(old, key)));
  const deliveryId = createHash('sha256').update(JSON.stringify(['wechat-followup-snooze', binding, [[mentionId, null]]])).digest('hex');
  const previous = { ...f.deliverOwner.mock.calls[0]![0], deliveryId };
  expect(await deliver(previous)).toBe('sent');
  const restarted = f.reopen();
  f.move(16); await restarted.tick();
  expect(f.deliverOwner.mock.calls[1]![0]).toEqual(previous);
  expect(observations.at(-1)).toEqual({ previous: 'sent', status: 'sent', sends: 1 });
  f.rows.push({ ...f.resolved, id: '2'.repeat(64), at: startSeconds + 17 * 60, text: '报告已提交。' },
    { ...f.resolved, id: '3'.repeat(64), at: startSeconds + 18 * 60, text: '我明天下午四点交。' });
  f.move(20); await restarted.tick();
  expect(f.deliverOwner.mock.calls[2]![0].deliveryId).not.toBe(deliveryId);
  expect(observations.at(-1)).toEqual({ previous: null, status: 'sent', sends: 2 });
});
it('keeps a quoted promise, privately offers once, and creates a dated desktop to-do only after approval', async () => {
  const f = await fixture();
  f.rows[0]!.text = '@主人 明天17:00前提交报告。';
  f.rows.push({ ...f.resolved, text: '收到，明天交。' });
  f.move(12); await f.service.tick();
  expect(f.deliverOwner).toHaveBeenCalledOnce();
  expect(f.deliverOwner.mock.calls[0]![0].text).toContain('记为待办');
  expect(f.addTodo).not.toHaveBeenCalled();
  const reopened = f.reopen();
  expect(await reopened.list(binding)).toMatchObject([{ promised: true }]);
  f.move(18); await reopened.tick();
  expect(f.deliverOwner).toHaveBeenCalledOnce();
  const command = `记为待办 ${mentionId.slice(0, 12)}`;
  f.addTodo.mockRejectedValueOnce(Error('no write receipt'));
  await expect(reopened.command(binding, command, f.assertCurrent)).rejects.toThrow('no write receipt');
  await expect(reopened.command(binding, command, f.assertCurrent)).resolves.toContain('已记入桌面待办');
  expect(f.addTodo.mock.calls[1]![0]).toEqual(f.addTodo.mock.calls[0]![0]);
  expect(f.addTodo.mock.calls[1]![0].dueAt).toBe('2026-11-17T09:00:00.000Z');
  expect(await reopened.list(binding)).toEqual([]);
  await expect(reopened.command(binding, command, f.assertCurrent)).resolves.toContain('已处理');
  expect(f.addTodo).toHaveBeenCalledTimes(2); // One failed write and one actual receipt.
  f.move(21); await reopened.tick();
  expect(await reopened.list(binding)).toEqual([]);
});

it('offers a later promise after an ordinary reply and rechecks for submission before creating the to-do', async () => {
  const f = await fixture();
  f.rows.push({ ...f.resolved, text: '看到了' });
  f.move(12); await f.service.tick();
  expect(await f.service.list(binding)).toEqual([]);
  f.rows.push({ ...f.resolved, id: '2'.repeat(64), at: startSeconds + 13 * 60, text: '我明天提交。' });
  f.move(16); await f.service.tick();
  expect(await f.service.list(binding)).toMatchObject([{ promised: true }]);
  f.rows.push({ ...f.resolved, id: '3'.repeat(64), at: startSeconds + 17 * 60, text: '已提交。' });
  f.move(18);
  await expect(f.service.act(binding, { id: mentionId, action: 'add-todo' })).rejects.toThrow('wechat.followup_not_found');
  expect(await f.service.list(binding)).toEqual([]);
  expect(f.addTodo).not.toHaveBeenCalled();
});

it('retains one persisted promise through progress scans and removes it only after submission', async () => {
  const f = await fixture();
  f.rows[0]!.text = '@主人 请提交报告。';
  f.rows.push({ ...f.resolved, text: '收到，我明天下午三点交。' });
  f.move(12); await f.service.tick();
  const offered = await f.service.list(binding);
  expect(offered).toMatchObject([{ id: mentionId, promised: true }]);
  f.rows.push({ ...f.resolved, id: '2'.repeat(64), at: startSeconds + 13 * 60, text: '报告已完成80%。' });
  f.move(16); await f.service.tick();
  expect(await f.service.list(binding)).toEqual(offered);
  await f.service.drain();
  const restarted = f.reopen();
  expect(await restarted.list(binding)).toEqual(offered);
  f.rows.push({ ...f.resolved, id: '3'.repeat(64), at: startSeconds + 17 * 60, text: '已完成初稿，尚未提交。' });
  f.move(20); await restarted.tick();
  expect(await restarted.list(binding)).toEqual(offered);
  f.rows.push({ ...f.resolved, id: '4'.repeat(64), at: startSeconds + 21 * 60, text: '报告已提交。' });
  f.move(24); await restarted.tick();
  expect(await f.reopen().list(binding)).toEqual([]);
  expect(f.addTodo).not.toHaveBeenCalled();
  expect(f.deliverOwner).toHaveBeenCalledOnce();
});

it.each(['请把报告交给我。', '麻烦交一下报告。'])('keeps the handoff on the encrypted list until delivery: %s', async request => {
  const f = await fixture();
  f.rows[0]!.text = `@主人 ${request}`;
  f.rows.push({ ...f.resolved, text: '我明天下午三点交。' });
  f.move(12); await f.service.tick();
  const offered = await f.service.list(binding);
  expect(offered).toMatchObject([{ id: mentionId, promised: true, deadline: '明天下午三点' }]);
  f.rows.push({ ...f.resolved, id: '2'.repeat(64), at: startSeconds + 13 * 60, text: '报告已完成。' });
  f.move(16); await f.service.tick();
  expect(await f.service.list(binding)).toEqual(offered);
  await f.service.drain();
  const restarted = f.reopen();
  expect(await restarted.list(binding)).toEqual(offered);
  f.rows.push({ ...f.resolved, id: '3'.repeat(64), at: startSeconds + 17 * 60, text: '报告已交给你。' });
  f.move(20); await restarted.tick();
  expect(await restarted.list(binding)).toEqual([]);
  expect(await f.reopen().list(binding)).toEqual([]);
  expect(f.deliverOwner).toHaveBeenCalledOnce();
  expect(f.addTodo).not.toHaveBeenCalled();
});

it.each([
  { renewed: true, dueAt: '2026-12-06T07:00:00.000Z' },
  { renewed: false, dueAt: '2026-12-05T07:00:00.000Z' },
])('anchors an approved desktop to-do to the source, including after a restart (renewed: $renewed)', async ({ renewed, dueAt }) => {
  const f = await fixture({ startAt: Date.parse('2026-12-04T09:00:00+08:00') });
  const repository = new DomainRepository(join(f.root, 'profile.enc.json'), f.vault);
  await repository.initialize();
  const tasks = new TaskService(repository);
  const accept: NonNullable<Host['addTodo']> = (input, guard) => tasks.accept({ ...input, fromWeChat: true }, guard);
  f.addTodo.mockImplementation(accept);
  const promise = { ...f.resolved, text: '我明天下午三点交。' };
  f.rows[0]!.text = '@主人 请提交报告。';
  f.rows.push(promise);
  f.move(12); await f.service.tick();
  const offered = await f.service.list(binding);
  expect(offered).toMatchObject([{ id: mentionId, deadline: '明天下午三点', promised: true }]);
  await f.service.drain();
  const restarted = f.reopen();
  if (renewed) f.rows.push({ ...promise, id: '2'.repeat(64), at: promise.at + 86_400 });
  f.move(1440 + 12); await restarted.tick();
  f.move(1440 + 16); await restarted.tick();
  expect(await restarted.list(binding)).toEqual(offered);
  expect(tasks.list()).toEqual([]);
  const command = `记为待办 ${mentionId.slice(0, 12)}`;
  // Simulate losing the acknowledgement after the desktop store committed.
  f.addTodo.mockImplementationOnce(async (input, guard) => { await accept(input, guard); throw Error('lost receipt'); });
  await expect(restarted.command(binding, command, f.assertCurrent)).rejects.toThrow('lost receipt');
  const [saved] = tasks.list();
  expect(saved).toMatchObject({ status: 'todo', dueAt, fromWeChat: true });
  await restarted.drain();
  const retry = f.reopen();
  await expect(retry.command(binding, command, f.assertCurrent)).resolves.toContain('已记入桌面待办');
  await expect(retry.command(binding, command, f.assertCurrent)).resolves.toContain('已处理');
  expect(tasks.list()).toEqual([saved]);
  expect(await retry.list(binding)).toEqual([]);
});

it('does not let a slower scan replace a newer promise outside its read window', async () => {
  const f = await fixture();
  f.rows[0]!.text = '@主人 请提交报告。';
  f.rows.push({ ...f.resolved, text: '我明天下午三点交。' });
  f.move(12); await f.service.tick();
  let started!: () => void, release!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  const oldRows = [...f.rows];
  f.read.mockImplementationOnce(async () => { started(); await resume; return { rows: oldRows, truncated: false }; });
  const earlier = f.service.generate(f.guard());
  await reading;
  try {
    f.move(1440 + 12);
    f.rows.push({ ...f.resolved, at: f.resolved.at + 86_400, id: '2'.repeat(64), text: '我明天下午四点交。' });
    await f.service.generate(f.guard());
  } finally { release(); await earlier; }
  expect(await f.reopen().list(binding)).toMatchObject([{ id: mentionId, promised: true, deadline: '明天下午四点' }]);
});

it.each(['submission', 'same-second submission', 'manual completion', 'to-do transfer'] as const)(
  'never reopens a persisted %s when an earlier group read finishes last', async closure => {
    const f = await fixture();
    const tasks = new DomainRepository(join(f.root, 'profile.enc.json'), f.vault);
    await tasks.initialize();
    const todos = new TaskService(tasks);
    f.addTodo.mockImplementation((input, guard) => todos.accept({ ...input, fromWeChat: true }, guard));
    f.rows[0]!.text = '@主人 请提交报告。';
    f.rows.push({ ...f.resolved, text: '我明天下午三点交。' });
    f.move(12);
    await f.service.generate(f.guard());
    expect(await f.reopen().list(binding)).toMatchObject([{ id: mentionId, promised: true }]);

    let started!: () => void, release!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    const oldRows = [...f.rows];
    f.read.mockImplementationOnce(async () => { started(); await resume; return { rows: oldRows, truncated: false }; });
    const earlier = f.service.generate(f.guard());
    await reading;
    try {
      if (closure === 'manual completion' || closure === 'to-do transfer') {
        await f.service.act(binding, { id: mentionId, action: closure === 'manual completion' ? 'done' : 'add-todo' });
      } else {
        // The same-second variant has identical message timestamps AND read
        // upper bounds. Only the second snapshot contains the fulfillment.
        const sameTime = closure === 'same-second submission';
        f.rows.push({ ...f.resolved, id: '2'.repeat(64), at: sameTime ? f.resolved.at : startSeconds + 17 * 60, text: '报告已提交。' });
        if (!sameTime) f.move(20);
        expect((await f.service.generate(f.guard())).messages).toEqual([]);
      }
      expect(await f.service.list(binding)).toEqual([]);
      expect(await f.reopen().list(binding)).toEqual([]);
    } finally { release(); await earlier; }
    expect((await earlier).messages).toEqual([]);
    expect(await f.service.list(binding)).toEqual([]);
    await f.service.drain();
    const restarted = f.reopen();
    expect(await restarted.list(binding)).toEqual([]);
    if (closure === 'submission' || closure === 'same-second submission') {
      // The persisted evidence still wins if the restarted reader sees just
      // the older window (or an older snapshot of the same whole second).
      f.move(12);
      if (closure === 'same-second submission') f.read.mockResolvedValueOnce({ rows: oldRows, truncated: false });
      expect((await restarted.generate(f.guard())).messages).toEqual([]);
      expect(await f.reopen().list(binding)).toEqual([]);
      // A genuinely later promise is still eligible.
      f.rows.push({ ...f.resolved, id: '3'.repeat(64), at: startSeconds + 21 * 60, text: '我明天下午四点交。' });
      f.move(24); await restarted.generate(f.guard());
      expect(await f.reopen().list(binding)).toMatchObject([{ id: mentionId, deadline: '明天下午四点', promised: true }]);
    } else {
      // A new owner promise against the same mention cannot reopen an item
      // the owner completed or already transferred to a real desktop to-do.
      f.rows.push({ ...f.resolved, id: '3'.repeat(64), at: startSeconds + 21 * 60, text: '我明天下午四点交。' });
      f.move(24);
      await restarted.generate(f.guard());
      await restarted.tick();
      expect(await restarted.list(binding)).toEqual([]);
    }
    expect(f.deliverOwner).not.toHaveBeenCalled();
    expect(f.addTodo).toHaveBeenCalledTimes(closure === 'to-do transfer' ? 1 : 0);
    expect(todos.list()).toHaveLength(closure === 'to-do transfer' ? 1 : 0);
  });

it('waits for the configured interval, reads only selected groups, and delivers only through the owner private channel by default', async () => {
  const f = await fixture();
  expect(f.settings.groups).toEqual([{ id: groupId, cloud: false }]);
  f.move(10);
  expect(await f.service.generate(f.guard())).toEqual({ entries: [], messages: [] });
  expect(f.deliverOwner).not.toHaveBeenCalled();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(binding, groupId, startSeconds, startSeconds + 600);
  f.move(11);
  const prepared = await f.prepare();
  const { text } = prepared;
  expect(text).toContain('群里还没看到你的回复');
  expect(text).toContain(groupTitle);
  expect(text).toContain('周四下午6点前');
  expect(f.summarize).not.toHaveBeenCalled();
  expect(f.deliverOwner).not.toHaveBeenCalled();
  expect(await f.send(prepared, f.reopen())).toBe('sent');
  expect(f.deliverOwner).toHaveBeenCalledExactlyOnceWith({ binding, deliveryId: '2'.repeat(64), text });
  expect(f.read.mock.calls.every(([, id]) => id === groupId)).toBe(true);
  expect(await readFile(f.path, 'utf8')).not.toContain(original);
});

it('suppresses reports when paused or when the source is truncated, including truncation at the send boundary', async () => {
  const f = await fixture();
  f.move(12);
  f.current.paused = true;
  expect(await f.service.generate(f.guard())).toEqual({ entries: [], messages: [] });
  expect(f.read).not.toHaveBeenCalled();
  f.current.paused = false;
  f.current.truncated = true;
  expect(await f.service.generate(f.guard())).toEqual({ entries: [], messages: [], issue: 'read', failures: 1 });
  expect(await f.service.list(binding)).toEqual([]);
  f.current.truncated = false;
  const prepared = await f.prepare();
  expect(prepared.text).toContain(original);
  f.current.truncated = true;
  expect(await f.send(prepared)).toBe('retry');
  expect(f.deliverOwner).not.toHaveBeenCalled();
});

it.each(['missing', 'truncated', 'read'] as const)('sends only reverified lines when the other group fails at delivery (%s)', async failure => {
  const f = await fixture({ secondGroup: true });
  f.move(12);
  const prepared = await f.prepare();
  expect(prepared.text).toContain(original);
  expect(prepared.text).toContain(otherRequest);

  f.current.otherFailure = failure;
  expect(await f.send(prepared)).toBe('sent');
  expect(f.deliverOwner).toHaveBeenCalledOnce();
  const sent = f.deliverOwner.mock.calls[0]![0].text;
  expect(sent).toContain(original);
  expect(sent).not.toContain(otherRequest);

  f.current.otherFailure = null;
  const next = await f.prepare();
  expect(next.text).toContain(otherRequest);
  expect(next.text).not.toContain(original);
});

it('retains snooze and manual completion across restarts and subsequent successful scans', async () => {
  const f = await fixture();
  f.move(12);
  await f.service.tick();
  const number = mentionId.slice(0, 12);
  expect(await f.service.command(binding, `展开跟进 ${number}`, f.assertCurrent)).toContain(original);
  expect(await f.service.command(binding, `稍后跟进 ${number} 15`, f.assertCurrent)).toBe('已延后 15 分钟。');
  await f.service.drain();
  const restarted = f.reopen();
  await expect(restarted.list(binding)).resolves.toMatchObject([{ id: mentionId, snoozedUntil: start + 27 * minute }]);
  f.move(26);
  await restarted.tick();
  expect(f.deliverOwner).not.toHaveBeenCalled();
  f.move(29);
  await restarted.tick();
  expect(f.deliverOwner).toHaveBeenCalledExactlyOnceWith({ binding, deliveryId: expect.stringMatching(/^[a-f0-9]{64}$/u),
    text: expect.stringContaining(original) });
  expect(await restarted.command(binding, `完成跟进 ${number}`, f.assertCurrent)).toBe('已标为处理完成。');
  await restarted.drain();
  const review = f.reopen();
  f.move(35);
  expect(await review.generate(f.guard())).toEqual({ entries: [], messages: [] });
  expect(await review.command(binding, '待跟进', f.assertCurrent)).toBe('目前没有待跟进事项。');
  expect(f.deliverOwner).toHaveBeenCalledOnce();
});

it('refreshes evidence at delivery and drops a source answered while opted-in summarization ran', async () => {
  const f = await fixture({ cloud: true });
  f.move(12);
  f.summarize.mockImplementationOnce(async ({ guard }) => {
    await guard.assertCurrent();
    f.rows.push(f.resolved);
    return '合成简报';
  });
  const prepared = await f.prepare();
  expect(prepared.text).toContain('合成简报');
  expect(f.summarize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ binding, groupId, text: original }));
  expect(await f.send(prepared)).toBe('skipped');
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.deliverOwner).not.toHaveBeenCalled();
  expect(await f.service.list(binding)).toEqual([]);
});

it('persists uncertain deliveries before the send and does not retry them after reopening', async () => {
  const f = await fixture();
  f.move(12);
  f.deliverOwner.mockResolvedValueOnce('uncertain');
  const prepared = await f.prepare();
  expect(await f.send(prepared)).toBe('uncertain');
  expect(await f.send(prepared)).toBe('skipped');
  await f.service.drain();
  const restarted = f.reopen();
  f.move(15);
  expect(await restarted.generate(f.guard())).toEqual({ entries: [], messages: [] });
  expect(await restarted.list(binding)).toMatchObject([{ id: mentionId }]);
  expect(f.deliverOwner).toHaveBeenCalledOnce();
});

it('removes a newly answered item from its bubble while sending the remaining follow-up', async () => {
  const f = await fixture();
  const another = '下周比赛的名单请你发一下';
  f.rows.push({ id: '3'.repeat(64), at: startSeconds + 90, role: 'member', author: '4'.repeat(64), mentionsOwner: true,
    text: `@示例主人 ${another}` });
  f.move(14);
  const prepared = await f.prepare();
  expect(prepared.text).toContain(original);
  expect(prepared.text).toContain(another);
  f.rows.push(f.resolved);
  expect(await f.send(prepared)).toBe('sent');
  const delivered = f.deliverOwner.mock.calls[0]![0].text;
  expect(delivered).toContain(another);
  expect(delivered).not.toContain(original);
});

it('rejects a replaced owner binding before a prepared report can leave the app', async () => {
  const f = await fixture();
  f.move(12);
  const prepared = await f.prepare();
  expect(prepared.text).toContain(original);
  f.current.binding = otherBinding;
  expect(await f.send(prepared)).toBe('retry');
  expect(f.read).toHaveBeenCalledOnce();
  expect(f.deliverOwner).not.toHaveBeenCalled();
  await expect(f.service.list(binding)).rejects.toThrow('wechat.authorityRevoked');
  expect(await f.service.list(otherBinding)).toEqual([]);
  expect((await f.service.settings(otherBinding)).groups).toEqual([]);
});

it('resumes the same snooze bubble on the next eligible scan after a safe retry', async () => {
  const f = await fixture();
  f.move(12);
  await f.service.tick();
  await f.service.act(binding, { id: mentionId, action: 'snooze', minutes: 5 });
  f.deliverOwner.mockResolvedValueOnce('retry');
  f.move(18);
  await f.service.tick();
  expect(f.deliverOwner).toHaveBeenCalledOnce();
  expect(f.service.health().lastFailure).toBeNull();
  const restarted = f.reopen();
  f.current.quiet = true;
  f.move(21);
  await restarted.tick();
  expect(f.deliverOwner).toHaveBeenCalledOnce();
  f.current.quiet = false;
  f.move(24);
  await restarted.tick();
  expect(f.deliverOwner.mock.calls[0]).toEqual(f.deliverOwner.mock.calls[1]);
  f.move(27);
  await restarted.tick();
  expect(f.deliverOwner).toHaveBeenCalledTimes(2);
});

it('drops a snooze bubble after three retries across restart and lets later bubbles and new reminders through', async () => {
  const f = await fixture();
  const earlier = [mentionId, ...['3', '4'].map(digit => digit.repeat(64))];
  const later = '6'.repeat(64), newlySnoozed = '7'.repeat(64);
  for (const [i, id] of [...earlier.slice(1), later, newlySnoozed].entries()) f.rows.push({
    id, at: startSeconds + 100 + i, role: 'member', author: authorId, mentionsOwner: true,
    text: `@示例主人 请你核对第${i + 1}份示例资料`,
  });
  f.move(14);
  await f.service.tick();
  for (const id of [...earlier, later]) await f.service.act(binding, { action: 'snooze', id, minutes: 5 });
  f.deliverOwner.mockResolvedValueOnce('retry').mockResolvedValueOnce('retry').mockResolvedValueOnce('retry');

  f.move(20);
  await f.service.tick();
  f.move(23);
  await f.service.tick();
  expect(f.deliverOwner).toHaveBeenCalledTimes(2);
  expect(f.service.health().lastFailure).toBeNull();
  await f.service.act(binding, { action: 'snooze', id: newlySnoozed, minutes: 5 });
  const restarted = f.reopen();
  f.move(26);
  await restarted.tick();
  expect(f.deliverOwner).toHaveBeenCalledTimes(4);
  const attempted = f.deliverOwner.mock.calls.map(([part]) => part);
  expect(attempted.slice(0, 3)).toEqual([attempted[0], attempted[0], attempted[0]]);
  expect(attempted[3]?.text).toContain(later.slice(0, 12));
  expect(restarted.health().lastFailure).toEqual({ at: f.current.now, code: 'wechat.digest_delivery_failed' });

  f.move(29);
  await restarted.tick();
  expect(f.deliverOwner).toHaveBeenCalledTimes(5);
  expect(f.deliverOwner.mock.calls[4]?.[0].text).toContain(newlySnoozed.slice(0, 12));
  expect(restarted.health().lastFailure).toBeNull();
  expect((await restarted.generate(f.guard())).messages[0]).toContain(original); // Not marked successfully sent.
});
