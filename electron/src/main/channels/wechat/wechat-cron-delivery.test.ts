// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ChatCronRun, WeChatCronSource } from '../../../shared/chat-cron';
import { ChatCronService } from '../../domain/chat-cron-service';
import { DomainRepository } from '../../domain/repository';
import { wechatAssistantDeliveryId } from './wechat-assistant';
import { type WeChatCronDeliveryService, type WeChatCronOrigin, cronOwnerOrigin, initialWeChatDelivery, wechatCronHealth } from './wechat-cron-delivery';
import { wechatAssistantSessionIds } from './wechat-transcript';

const binding = 'a'.repeat(64);
const sessionId = wechatAssistantSessionIds(binding)[0]!;
const source: WeChatCronSource = { binding, sourceId: randomUUID(), contentSHA256: 'b'.repeat(64), locale: 'zh-CN' };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
type Send = ConstructorParameters<typeof WeChatCronDeliveryService>[1];
async function fixture(send: Send, origin?: () => Promise<WeChatCronOrigin>) {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-wechat-cron-'));
  roots.push(root);
  const open = async () => {
    const repo = new DomainRepository(join(root, 'profile.enc.json'), { getVaultKey: async () => Buffer.alloc(32, 41) });
    await repo.initialize();
    return repo;
  };
  let now = Date.parse('2026-12-10T22:59:00Z');
  const repository = await open();
  await repository.transaction(state => {
    const at = new Date(now).toISOString();
    state.chatSessions.push({ id: sessionId, kind: 'normal', title: 'Fixture', createdAt: at, updatedAt: at });
  });
  const execute = vi.fn(async () => source);
  const service = (store: DomainRepository, driver: Send, generate = execute) =>
    new ChatCronService(store, { now: () => now, execute: generate, wechat: { available: () => true, send: driver, ...(origin ? { origin } : {}) } });
  const first = service(repository, send);
  const schedule = await first.create({ sessionId, providerId: randomUUID(), model: null },
    { title: 'Fixture', instruction: 'Fixture', expression: '0 7 * * *', timezone: 'Asia/Shanghai', missedPolicy: 'skip', allowedCapabilities: [] }, () => undefined);
  now = Date.parse(schedule.nextRunAt!);
  const settle = (s: ChatCronService) => vi.waitFor(() => expect(s.active).toBe(false));
  const tick = async (s: ChatCronService) => { await s.tick(); await settle(s); };
  const advance = (ms: number) => { now += ms; };
  return { repository, schedule, first, open, service, execute, tick, advance, now: () => now };
}

it('reopens an encrypted failed preflight, sends the original occurrence once, and keeps its first failure after recovery', async () => {
  const sent: string[] = [];
  const attempts: string[] = [];
  const busy: Send = async (run, item, begin) => {
    expect(await begin()).toBe(true);
    attempts.push(wechatAssistantDeliveryId(run.id));
    expect(item.sourceId).toBe(source.sourceId);
    return { status: 'retry', reason: 'send_window_busy' };
  };
  const f = await fixture(busy);
  await f.tick(f.first);
  const first = f.first.history(sessionId)[0]!;
  expect(first).toMatchObject({ status: 'succeeded', wechatDelivery: { status: 'retry', attempts: 1, firstErrorCode: 'wechat.send_window_busy' } });
  await f.first.shutdown();
  const repo = await f.open();
  const recovered = f.service(repo, async (run, item, begin) => {
    if (!await begin()) throw Error('fixture stale');
    const id = wechatAssistantDeliveryId(run.id);
    attempts.push(id); sent.push(id); expect(item.contentSHA256).toBe(source.contentSHA256);
    return { status: 'sent' };
  });
  await f.tick(recovered);
  expect(sent).toHaveLength(0);
  f.advance(30_000);
  await Promise.all([f.tick(recovered), f.tick(recovered)]);
  await f.tick(recovered);
  expect(sent).toEqual([attempts[0]]); expect(new Set(attempts).size).toBe(1); expect(f.execute).toHaveBeenCalledTimes(1);
  const saved = (await f.open()).read('chatCronRuns')[0]!;
  expect(saved.wechatDelivery).toMatchObject({ status: 'sent', attempts: 2, firstFailureAt: first.wechatDelivery!.updatedAt, firstErrorCode: 'wechat.send_window_busy' });
  expect(recovered.listWithDelivery(sessionId)[0]!.latestWeChat?.status).toBe('sent');
  expect(wechatCronHealth([saved])).toMatchObject({ state: 'ok', sinceLaunch: false, lastFailureAt: first.wechatDelivery!.updatedAt, lastSuccessAt: saved.wechatDelivery!.updatedAt });
});

it.each(['transport exception','explicit uncertain','crash after dispatch'] as const)('never resends after %s', async mode => {
  const driver = vi.fn<Send>(async (_run, _source, begin) => {
    expect(await begin()).toBe(true);
    if (mode === 'transport exception') throw Error('lost response');
    return { status: 'uncertain' };
  });
  const f = await fixture(driver);
  await f.tick(f.first); await f.first.shutdown();
  if (mode === 'crash after dispatch') {
    await f.repository.transaction(state => { state.chatCronRuns[0]!.wechatDelivery!.status = 'sending'; });
  }
  const repo = await f.open();
  const restored = f.service(repo, driver);
  f.advance(60_000); await f.tick(restored); await f.tick(restored);
  expect(driver).toHaveBeenCalledTimes(1);
  expect((await f.open()).read('chatCronRuns')[0]?.wechatDelivery).toMatchObject({ status: 'uncertain', attempts: 1 });
  expect(f.execute).toHaveBeenCalledTimes(1);
});

it.each(['cancel','expired','revision','archived','permission'] as const)('suppresses a previously unsent item after %s', async mode => {
  const driver = vi.fn<Send>(async () => ({ status: 'retry', reason: 'send_listener_paused' }));
  const f = await fixture(driver);
  await f.tick(f.first);
  if (mode === 'cancel') await f.first.cancel(sessionId, f.schedule.id, () => undefined);
  if (mode === 'revision') await f.first.update(sessionId, f.schedule.id, { title: 'Changed', allowedCapabilities: [] }, () => undefined);
  if (mode === 'permission') await f.first.revokeCapability('chat.cron');
  if (mode === 'archived') await f.repository.transaction(s => { s.chatSessions[0]!.archivedAt = new Date(f.now()).toISOString(); });
  f.advance(mode === 'expired' ? 2 * 3_600_000 : 30_000);
  await f.tick(f.first);
  expect(driver).toHaveBeenCalledTimes(1);
  expect(f.first.history(sessionId)[0]!.wechatDelivery).toMatchObject({
    status: 'failed', attempts: 0, lastErrorCode: mode === 'expired' ? 'wechat.cronExpired' : 'wechat.cronRevoked',
    firstErrorCode: 'wechat.send_listener_paused',
  });
});

it('requires the original owner for new and legacy WeChat sessions, and leaves desktop sessions local', () => {
  const otherV8 = wechatAssistantSessionIds('c'.repeat(64))[0]!;
  expect(cronOwnerOrigin(randomUUID(), binding, undefined, false)).toEqual({ kind: 'desktop' });
  expect(cronOwnerOrigin(otherV8, null, undefined, false)).toEqual({ kind: 'desktop' });
  expect(cronOwnerOrigin(otherV8, binding, undefined, false)).toEqual({ kind: 'desktop' });
  expect(cronOwnerOrigin(sessionId, binding, undefined, false)).toEqual({ kind: 'owner', binding });
  expect(cronOwnerOrigin(sessionId, null, undefined, true)).toEqual({ kind: 'waiting' });
  expect(cronOwnerOrigin(sessionId, null, binding, false)).toEqual({ kind: 'waiting' });
  expect(cronOwnerOrigin(sessionId, 'b'.repeat(64), binding, false)).toEqual({ kind: 'revoked' });
});

it('expires before the next scheduled occurrence when it falls within two hours', () => {
  const dueAt = '2026-12-10T23:00:00.000Z', next = '2026-12-10T23:10:00.000Z';
  expect(initialWeChatDelivery(source, { dueAt } as ChatCronRun, next, Date.parse(dueAt)).expiresAt).toBe(next);
});

it('stops a dispatch cancelled while its preflight is in progress', async () => {
  let start!: () => void, release!: () => void;
  const preflight = new Promise<void>(resolve => { start = resolve; });
  const proceed = new Promise<void>(resolve => { release = resolve; });
  const physicalSend = vi.fn();
  const f = await fixture(async (_run, _source, begin) => {
    start(); await proceed;
    if (!await begin()) return { status: 'retry' };
    physicalSend(); return { status: 'sent' };
  });
  await f.first.tick(); await preflight;
  await f.first.cancel(sessionId, f.schedule.id, () => undefined); release();
  await f.tick(f.first);
  expect(physicalSend).not.toHaveBeenCalled();
  expect(f.first.history(sessionId)[0]!.wechatDelivery?.status).toBe('failed');
});

it.each(['recovered', 'rebound', 'expired'] as const)('persists an unavailable owner before any model call (%s)', async mode => {
  let result: WeChatCronOrigin = { kind: 'waiting' };
  const send = vi.fn<Send>(async (_run, _item, begin) => {
    expect(await begin()).toBe(true);
    return { status: 'sent' };
  });
  const f = await fixture(send, async () => result);
  await f.tick(f.first);
  const original = f.first.history(sessionId)[0]!;
  expect(original).toMatchObject({ status: 'reserved', startedAt: null, errorCode: 'wechat.send_target_unbound' });
  expect(f.execute).not.toHaveBeenCalled();
  await f.first.shutdown();
  if (mode !== 'expired') result = mode === 'recovered' ? { kind: 'owner', binding } : { kind: 'revoked' };
  f.advance(mode === 'expired' ? 7_200_000 : 30_000);
  const restored = f.service(await f.open(), send);
  await f.tick(restored); await f.tick(restored);
  const run = restored.history(sessionId)[0]!;
  expect(run.id).toBe(original.id);
  if (mode === 'recovered') {
    expect(run).toMatchObject({ status: 'succeeded', wechatDelivery: { status: 'sent', attempts: 1,
      firstErrorCode: 'wechat.send_target_unbound', firstFailureAt: original.wechatBindingWait!.firstAt } });
    expect(f.execute).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledTimes(1);
  } else {
    expect(run).toMatchObject({ status: 'failed', errorCode: mode === 'expired' ? 'wechat.cronExpired' : 'wechat.cronRevoked' });
    expect(f.execute).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  }
});
