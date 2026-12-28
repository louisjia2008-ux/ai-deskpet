// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ChatMessage, ChatSession, ContextTrace, MemoryItem, ProviderConfig } from '../../shared';
import { birthdayPrompt, defaultCharacterProfile } from '../../shared/character';
import { qqGroupSender } from '../../shared/qq-channel';
import type { ProviderAdapter, ProviderChatRequest } from '../providers/types';
import { EncryptedJsonStore } from '../persistence/encrypted-json-store';
import { CompanionJournal, diaryDeadlineMs, diaryMaterial } from './companion-journal';
import { createDefaultState } from './schemas';
import { prepareChatContext } from './chat-context';
import { selectAllowedHistory } from './chat-context-policy';
import { mergeTurnContextTrace } from '../providers/chat-request-policy';
import { assertProactiveContext, proactiveContext } from './proactive-context';
import { ChatService } from './chat-service';
import { DomainRepository } from './repository';
import { createHistoryLookupResolver, historyLookupReference } from './chat-history-lineage';
import { recentDigest } from './companion-recent-state';
import { MemorySleepService } from './memory-sleep';
import { MemoryService } from './memory-service';
import { assertDeliverableToQq } from '../security/channel-disclosure-policy';
import { qqChannel } from '../security/execution-context';
import { selectMinecraftDiaryHighlights } from '../../shared/minecraft-world-events';
import type { MinecraftWorldEvent } from '../../shared/minecraft-world-events';
import { companionDiaryDate } from './companion-journal';

const roots: string[] = [], vault = { getVaultKey: async () => Buffer.alloc(32, 8) };
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const date = '2026-11-14', stamp = `${date}T12:00:00.000Z`;
const trace = (): ContextTrace => ({ version: 1, privacy: 'cloud-allowed', scope: { kind: 'global' }, lineage: 'complete', memoryReferences: [], historyMessageIds: [] });
const globalMemory = (text: string): MemoryItem => ({ id: randomUUID(), text, tags: [], source: 'user', createdAt: stamp, updatedAt: stamp,
  contextMetadata: { version: 1, revision: 1, origin: 'auto-profile', layer: 'shallow', trust: 'host-confirmed', privacy: 'cloud-allowed', scope: { kind: 'global' },
    sourceReferences: [{ kind: 'manual-user', actionId: randomUUID() }], sentCount: 0, lastSentAt: null } });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-diary-')); roots.push(root);
  const path = join(root, 'diary.enc.json'), journal = new CompanionJournal(path, vault); await journal.initialize();
  await journal.configure({ ...journal.preferences(), diaryEnabled: true });
  const state = createDefaultState(); state.memorySleep.settings.timezone = 'UTC';
  const session: ChatSession = { id: randomUUID(), title: 'Synthetic owner', kind: 'normal', companionScope: 'owner', createdAt: stamp, updatedAt: stamp };
  const message: ChatMessage = { id: randomUUID(), sessionId: session.id, role: 'user', content: '今天完成了合成测试，明天想散步。', createdAt: stamp, status: 'complete', errorCode: null, contextTrace: trace() };
  state.chatSessions.push(session); state.chatMessages.push(message);
  const complete = vi.fn(async () => ({ text: '今天听主人说完成了合成测试，我也替他开心。惦记着他明天想散步的事。', summary: '主人完成了测试，明天想散步。' }));
  const input = { now: Date.parse('2026-11-15T03:01:00Z'), timezone: 'UTC', available: () => true, state: () => state, suppressed: () => false, complete };
  return { journal, state, session, message, input, path, complete };
}

function minecraftHighlights() {
  const events: MinecraftWorldEvent[] = [
    { version: 1, id: '11111111-1111-4111-8111-111111111111', worldId: '22222222-2222-4222-8222-222222222222',
      at: stamp, gameDay: 31, gameTime: 200, dimension: 'minecraft:overworld', position: { x: 0, y: 64, z: 0 },
      actor: 'god', type: 'structure_generated', description: '在我家旁边放了一座村庄' },
    { version: 1, id: '33333333-3333-4333-8333-333333333333', worldId: '22222222-2222-4222-8222-222222222222',
      at: `${date}T23:00:00.000Z`, gameDay: 60, gameTime: 18_000, dimension: 'minecraft:overworld', position: { x: 0, y: 64, z: 0 },
      actor: 'her', type: 'sleep', description: '回家睡觉了' },
  ];
  return selectMinecraftDiaryHighlights(events, date, 'UTC')!;
}

it('combines selected Minecraft facts with owner conversations in the existing single diary request', async () => {
  const f = await fixture(), minecraft = minecraftHighlights();
  await f.journal.tick({ ...f.input, minecraft: () => minecraft });
  expect(f.complete).toHaveBeenCalledOnce();
  const material = JSON.parse((f.complete.mock.calls[0] as unknown as [string])[0]) as { minecraft: { events: { fact: string }[] }; sources: unknown[] };
  expect(material.minecraft.events[0]!.fact).toContain('主人（以上帝身份）');
  expect(material.sources).toHaveLength(1);
  expect(f.journal.list()[0]).toMatchObject({ text: expect.stringContaining('今天在 MC 里过了第 31 天到第 60 天。'),
    minecraft: { worldId: minecraft.worldId, firstGameDay: 31, lastGameDay: 60, events: [{ id: minecraft.highlights[0]!.id, digest: expect.any(String) },
      { id: minecraft.highlights[1]!.id, digest: expect.any(String) }] } });
  expect(f.journal.list()[0]!.sources.map(source => source.id)).toEqual([f.message.id]);
  expect(await readFile(f.path, 'utf8')).not.toContain('村庄');
});

it('can write a Minecraft-only day and keeps its lineage after reopening and owner deletion', async () => {
  const f = await fixture(); f.state.chatMessages = [];
  await f.journal.tick({ ...f.input, minecraft: () => minecraftHighlights() });
  expect(f.complete).toHaveBeenCalledOnce(); expect(f.journal.list()[0]!.sources).toEqual([]);
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  expect(reopened.list()[0]!.minecraft?.events).toHaveLength(2);
  expect(reopened.context(f.state, 'remote', () => false).summaries).toHaveLength(1);
  await reopened.remove({ date, revision: 1 });
  expect(reopened.context(f.state, 'remote', () => false).summaries).toEqual([]);
});

it('counts one Minecraft diary attempt across concurrent ticks, model failure, and restart', async () => {
  const f = await fixture(); f.state.chatMessages = []; f.complete.mockRejectedValueOnce(new Error('synthetic offline'));
  const input = { ...f.input, minecraft: () => minecraftHighlights() };
  await Promise.all([f.journal.tick(input), f.journal.tick(input)]);
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize(); await reopened.tick(input);
  expect(f.complete).toHaveBeenCalledOnce(); expect(reopened.list()).toEqual([]);
});

it('makes no Minecraft diary request while disabled or when the real day has no events', async () => {
  const f = await fixture(); f.state.chatMessages = [];
  await f.journal.configure({ ...f.journal.preferences(), diaryEnabled: false });
  await f.journal.tick({ ...f.input, minecraft: () => minecraftHighlights() });
  expect(f.complete).not.toHaveBeenCalled();
  await f.journal.configure({ ...f.journal.preferences(), diaryEnabled: true });
  await f.journal.tick({ ...f.input, minecraft: () => undefined });
  expect(f.complete).not.toHaveBeenCalled(); expect(f.journal.list()).toEqual([]);
});

it('rechecks Minecraft material before saving and does not attach another real day', async () => {
  const f = await fixture(), minecraft = minecraftHighlights();
  await f.journal.tick({ ...f.input, minecraft: () => minecraft, complete: async (_material, _signal, assertCurrent) => {
    minecraft.highlights = [];
    expect(assertCurrent).toThrow('diary.contextChanged');
    return { text: '必须丢弃', summary: '必须丢弃' };
  } });
  expect(f.journal.list()).toEqual([]);
  const other = await fixture();
  await other.journal.tick({ ...other.input, minecraft: () => ({ ...minecraftHighlights(), date: '2026-11-15' }) });
  expect(other.complete).not.toHaveBeenCalled();
});

it('uses the same calendar cutoff for loading world facts and scheduling the diary', () => {
  expect(companionDiaryDate(Date.parse('2026-12-09T03:00:00+08:00'), 'Asia/Shanghai')).toBe('2026-12-08');
  expect(companionDiaryDate(Date.parse('2026-12-09T00:00:00+08:00'), 'Asia/Shanghai')).toBe('2026-12-08');
  expect(companionDiaryDate(Date.parse('2026-12-08T23:59:00+08:00'), 'Asia/Shanghai')).toBe('2026-12-07');
});

it('catches up yesterday just after midnight and does not request it again after 03:00', async () => {
  const f = await fixture(); f.state.chatMessages = [];
  await f.journal.tick({ ...f.input, now: Date.parse('2026-11-15T00:01:00Z'), minecraft: () => minecraftHighlights() });
  await f.journal.tick({ ...f.input, now: Date.parse('2026-11-15T03:01:00Z'), minecraft: () => minecraftHighlights() });
  expect(f.complete).toHaveBeenCalledOnce(); expect(f.journal.list()[0]!.date).toBe(date);
});

it('does not consume an empty day before the final local event arrives, then makes only one durable attempt', async () => {
  const f = await fixture(); f.state.chatMessages = [];
  await f.journal.tick({ ...f.input, minecraft: () => undefined });
  expect(f.complete).not.toHaveBeenCalled();
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  await reopened.tick({ ...f.input, minecraft: () => minecraftHighlights() });
  await reopened.tick({ ...f.input, minecraft: () => minecraftHighlights() });
  expect(f.complete).toHaveBeenCalledOnce(); expect(reopened.list()).toHaveLength(1);
});

it('never re-uploads raw Minecraft chat after the original chat source became private', async () => {
  const f = await fixture(); f.session.historyPrivacy = 'local-only';
  const chat: MinecraftWorldEvent = { ...minecraftHighlights().highlights[0]!, type: 'chat', actor: 'her', description: 'PRIVATE_SOURCE_MODEL_REPLY' };
  const selected = selectMinecraftDiaryHighlights([chat], date, 'UTC');
  await f.journal.tick({ ...f.input, minecraft: () => selected });
  expect(f.complete).not.toHaveBeenCalled(); expect(f.journal.list()).toEqual([]);
});

it('withdraws a combined Minecraft diary when its owner conversation source becomes private', async () => {
  const f = await fixture();
  await f.journal.tick({ ...f.input, minecraft: () => minecraftHighlights() });
  const context = f.journal.context(f.state, 'remote', () => false);
  expect(context.references).toHaveLength(1);
  f.session.historyPrivacy = 'local-only';
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(f.journal.referenceRetained(context.references[0]!, f.state, () => false)).toBe(false);
  expect(f.journal.exportableCopies(f.state, () => false)).toEqual([]);
});

it('keeps startup usable and exposes an unreadable diary without overwriting encrypted data', async () => {
  const f = await fixture(), original = await readFile(f.path);
  const locked = new CompanionJournal(f.path, { getVaultKey: async () => { throw Error('synthetic locked vault'); } });
  await expect(locked.initialize()).resolves.toBeUndefined();
  expect(locked.status()).toMatchObject({ enabled: true, errorCode: 'diary.storage' });
  expect(locked.list()).toEqual([]);
  await expect(locked.configure(locked.preferences())).rejects.toThrow('diary.storage');
  await locked.tick(f.input); expect(f.complete).not.toHaveBeenCalled();
  expect(await readFile(f.path)).toEqual(original); await locked.shutdown();
});

it('uses the date the diary describes for birthday facts, not the next morning it generates', async () => {
  const f = await fixture();
  const onDiaryDate = vi.fn((entryDate: string) => birthdayPrompt({ today: entryDate,
    profile: { ...defaultCharacterProfile(), age: 16, ageSince: '2025-11-14', ownerBirthday: '11-14' }, addressUser: '队长' }));
  await f.journal.tick({ ...f.input, complete: async (_material, _signal, _assertCurrent, entryDate) => {
    const hints = onDiaryDate(entryDate);
    return { text: '合成记录', summary: hints };
  } });
  expect(onDiaryDate).toHaveBeenCalledExactlyOnceWith(date);
  expect(f.journal.list()[0]?.summary).toBe("Today is your birthday: you just turned 17. Today is 队长's birthday.");
});

it('includes a revocable diary only for owner private QQ and never includes local-only edits there', async () => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const auth = { bindingId: randomUUID(), senderId: 'synthetic-owner', authorityId: randomUUID() };
  const privateChannel = qqChannel(auth), group = qqChannel({ ...auth, senderId: qqGroupSender('fixture') });
  const qqSession = { ...f.session, id: randomUUID(), channelBindingId: auth.bindingId };
  f.state.chatSessions.push(qqSession);
  const diary = f.journal.chatContext(privateChannel, f.state, 'remote', () => false)!;
  expect(diary.summaries).toHaveLength(1);
  expect(f.journal.chatContext(group, f.state, 'remote', () => false)).toBeUndefined();
  expect(f.journal.chatContext(qqChannel({ bindingId: auth.bindingId, senderId: auth.senderId }), f.state, 'remote', () => false)).toBeUndefined();
  expect(f.journal.chatContext({ origin: 'telegram', bindingId: auth.bindingId, chatId: 'fixture', userId: 'fixture', memoryAllowed: true },
    f.state, 'remote', () => false)).toBeUndefined();
  const current = (ref: typeof diary.references[number]) => f.journal.referenceCurrent(ref, f.state, 'remote', () => false);
  const prepare = (withDiary?: typeof diary) => prepareChatContext({ sessionId: qqSession.id, history: [], memories: [], query: '合成问候', locale: 'zh-CN',
    ...(withDiary ? { diary: withDiary } : {}), diaryAllowed: current,
    binding: { providerId: randomUUID(), kind: 'openai', model: 'fixture', baseUrl: 'https://fixture.invalid/v1' },
    requiredMessages: [{ role: 'user', content: 'SYNTHETIC_TURN' }], maxOutputTokens: 512,
    contextBudget: { contextWindowTokens: 8192, safetyMarginTokens: 256, capacitySource: 'configured' } });
  const request = prepare(diary);
  expect(request.messages.some(message => message.content.includes(diary.summaries[0]!))).toBe(true);
  expect(prepare().messages.some(message => message.content.includes(diary.summaries[0]!))).toBe(false);
  const answer = { contextTrace: request.projection };
  expect(() => assertDeliverableToQq(answer, f.state, qqSession.id)).toThrow('qq.disclosureBlocked');
  expect(() => assertDeliverableToQq(answer, f.state, qqSession.id, () => false, null, current)).not.toThrow();
  await f.journal.edit({ date, revision: 1, text: '合成本地修改' });
  for (const destination of ['local', 'remote'] as const)
    expect(f.journal.chatContext(privateChannel, f.state, destination, () => false)?.summaries).toEqual([]);
  expect(() => assertDeliverableToQq(answer, f.state, qqSession.id, () => false, null, current)).toThrow('qq.disclosureBlocked');
});

it('excludes unmarked/group/local/archived sessions, incomplete lineage and revoked memories before cloud generation', async () => {
  const f = await fixture();
  for (const change of [{ companionScope: undefined }, { companionScope: 'group' as const }, { historyPrivacy: 'local-only' as const }, { archivedAt: stamp }]) {
    const session = { ...f.session, ...change, id: randomUUID() }; f.state.chatSessions.push(session);
    f.state.chatMessages.push({ ...f.message, id: randomUUID(), sessionId: session.id, content: 'DO_NOT_UPLOAD' });
  }
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), content: 'UNKNOWN_TRACE', contextTrace: { ...trace(), lineage: 'unknown' } });
  const memory: MemoryItem = { id: randomUUID(), text: 'ALLOWED_MEMORY', tags: [], source: 'user', createdAt: stamp, updatedAt: stamp,
    contextMetadata: { version: 1, revision: 1, origin: 'manual-user', trust: 'host-confirmed', privacy: 'cloud-allowed', scope: { kind: 'global' }, sourceReferences: [], sentCount: 0, lastSentAt: null } };
  f.state.memories.push(memory);
  const material = diaryMaterial(f.state, date, 'UTC', id => id === memory.id);
  expect(material.sources.map(item => item.id)).toEqual([f.message.id]); expect(material.memories).toEqual([]);
  await f.journal.tick(f.input); expect(f.complete).toHaveBeenCalledOnce();
  expect(f.complete.mock.calls[0]).not.toContain('DO_NOT_UPLOAD');
  expect(f.journal.list()).toHaveLength(1); expect(await readFile(f.path, 'utf8')).not.toContain('散步');
});

it('omits delivered WeChat summaries and their follow-ups from the diary', async () => {
  const f = await fixture();
  const scope = { kind: 'session' as const, sessionId: f.session.id };
  f.state.chatMessages.push(
    { ...f.message, id: randomUUID(), content: '今天发过的合成群精华', wechatDigest: true },
    { ...f.message, id: randomUUID(), content: '从合成群精华衍生的回答', role: 'assistant',
      contextTrace: { ...trace(), scope, wechatDigestUntil: new Date(Date.now() + 60_000).toISOString() } },
  );
  expect(diaryMaterial(f.state, date, 'UTC', () => false).sources.map(item => item.text)).toEqual([f.message.content]);
});

it('omits both sides of a marked WeChat friend chat from diary material', async () => {
  const f = await fixture();
  f.state.chatMessages.push(
    { ...f.message, id: randomUUID(), content: '合成好友的来信', wechatFriend: true },
    { ...f.message, id: randomUUID(), content: '给合成好友的回复', role: 'assistant', wechatFriend: true },
  );
  expect(diaryMaterial(f.state, date, 'UTC', () => false).sources.map(item => item.text)).toEqual([f.message.content]);
});

it('makes at most one catch-up attempt across concurrent ticks and restart, including a failed request', async () => {
  const f = await fixture(); f.complete.mockRejectedValueOnce(new Error('offline'));
  await Promise.all([f.journal.tick(f.input), f.journal.tick(f.input)]);
  expect(f.complete).toHaveBeenCalledOnce(); expect(f.journal.status()).toMatchObject({ errorCode: 'diary.failed' });
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  await reopened.tick(f.input); expect(f.complete).toHaveBeenCalledOnce();
  await reopened.tick({ ...f.input, now: Date.parse('2026-11-20T03:01:00Z') });
  expect(f.complete).toHaveBeenCalledOnce(); // missed dates are never replayed as a burst
});

it('retries a timed-out diary after a pause without taking the new day’s slot', async () => {
  const f = await fixture();
  f.complete.mockRejectedValueOnce(new Error('provider.timeout'));
  const input = { ...f.input, timezone: 'Asia/Shanghai', now: Date.parse('2026-11-15T03:01:00+08:00') };
  expect(await f.journal.tick(input)).toBe('failed');
  const retry = f.journal.failures(input.timezone)[0]!;
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  const next = { ...input, now: Date.parse('2026-11-16T03:00:00+08:00') };
  expect(await reopened.tick({ ...input, now: input.now + 59 * 60_000 })).toBe('stale');
  expect(await reopened.tick({ ...next, available: () => false })).toBe('unavailable');
  expect(f.complete).toHaveBeenCalledOnce();
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: '2026-11-15T03:00:00Z' });
  f.complete.mockImplementationOnce(async () => {
    expect(reopened.status(next.now, next.timezone).errorCode).toBe('diary.timeout');
    return { text: '补写', summary: '补写' };
  });
  expect(await Promise.all([reopened.tick(next), reopened.tick(next)])).toEqual(['written', 'busy']);
  expect(reopened.list().map(entry => entry.date)).toEqual([date]);
  expect(reopened.status(next.now, next.timezone).errorCode).toBeNull();
  expect(await reopened.tick(next, retry)).toBe('stale');
  expect(await reopened.tick(next)).toBe('written');
  expect(reopened.list().map(entry => entry.date)).toEqual(['2026-11-15', date]);
  expect(await reopened.tick(next)).toBe('stale');
  expect(f.complete).toHaveBeenCalledTimes(3);
});

it('reloads the timed-out Minecraft day at midnight, even with no new events or chats', async () => {
  const f = await fixture(); f.state.chatMessages = [];
  f.complete.mockRejectedValueOnce(new Error('diary.timeout'));
  const minecraft = vi.fn(async (day: string) => day === date ? minecraftHighlights() : undefined);
  const input = { ...f.input, minecraft, now: Date.parse('2026-11-15T00:01:00Z') };
  expect(await f.journal.tick(input)).toBe('failed');
  const next = { ...input, now: Date.parse('2026-11-16T00:00:00Z') };
  expect(await f.journal.tick(next)).toBe('written');
  expect(minecraft).toHaveBeenLastCalledWith(date);
  expect(f.journal.list()[0]).toMatchObject({ date, minecraft: { firstGameDay: 31 } });
  expect(await f.journal.tick(next)).toBe('no-material');
  expect(minecraft).toHaveBeenLastCalledWith('2026-11-15');
  expect(f.complete).toHaveBeenCalledTimes(2);
});

it('bounds repeat timeouts across restart and ages out the warning while retaining manual recovery', async () => {
  const f = await fixture();
  f.complete.mockRejectedValueOnce(new Error('provider.timeout')).mockRejectedValueOnce(new Error('provider.timeout'));
  expect(await f.journal.tick(f.input)).toBe('failed');
  const next = { ...f.input, now: f.input.now + 86_400_000 };
  expect(await f.journal.tick(next)).toBe('failed');
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: '2026-11-15T03:00:00Z' });
  expect(await reopened.tick(next)).toBe('written');
  expect(await reopened.tick(next)).toBe('stale');
  const failure = { date, revision: 2, code: 'diary.timeout' };
  expect(reopened.failures('UTC')).toEqual([failure]);
  expect(reopened.status(next.now, 'UTC').errorCode).toBe('diary.timeout');
  const old = { ...next, now: next.now + 86_400_000 };
  expect(reopened.status(old.now, 'UTC').errorCode).toBeNull();
  expect(reopened.failures('UTC')).toEqual([failure]);
  expect(f.complete).toHaveBeenCalledTimes(3);
  expect(await reopened.tick(old, failure)).toBe('written');
  expect(reopened.failures('UTC')).toEqual([]);
});

it('drops a stale timeout from health and leaves an old night to the owner', async () => {
  const f = await fixture();
  f.complete.mockRejectedValueOnce(new Error('provider.timeout'));
  await f.journal.tick(f.input);
  const later = { ...f.input, now: f.input.now + 16 * 86_400_000 };
  expect(await f.journal.tick(later)).toBe('no-material');
  expect(f.journal.status(later.now, 'UTC').errorCode).toBeNull();
  expect(f.journal.failures('UTC')).toEqual([{ date, revision: 1, code: 'diary.timeout' }]);
  expect(f.complete).toHaveBeenCalledOnce();
});

it('makes up for recent missed nights on its own, oldest first, with a pause after a failure and a limit', async () => {
  const f = await fixture(), day = 86_400_000, nights = [0, 1, 2].map(offset => new Date(Date.parse(stamp) + offset * day).toISOString());
  f.state.chatMessages.push(...nights.slice(1).map(createdAt => ({ ...f.message, id: randomUUID(), createdAt })));
  f.complete.mockRejectedValue(new Error('provider.network'));
  for (const offset of [0, 1, 2]) for (const minute of [0, 1]) await f.journal.tick({ ...f.input, now: f.input.now + offset * day + minute * 60_000 });
  // The pause after a failure keeps an outage from using every attempt up at once.
  expect(f.journal.failures('UTC')).toHaveLength(3); expect(f.complete).toHaveBeenCalledTimes(5);
  f.complete.mockResolvedValue({ text: '补写的合成日记。', summary: '补写。' }); f.complete.mockClear();
  const back = f.input.now + 2 * day + 2 * 3_600_000, written: string[] = [];
  for (let minute = 0; minute < 6; minute++) {
    await f.journal.tick({ ...f.input, now: back + minute * 60_000 });
    for (const entry of f.journal.list()) if (!written.includes(entry.date)) written.push(entry.date);
  }
  expect(written).toEqual(nights.map(value => value.slice(0, 10)));
  expect(f.complete).toHaveBeenCalledTimes(3); expect(f.journal.failures('UTC')).toEqual([]); expect(f.journal.status(back, 'UTC').errorCode).toBeNull();
});

it('gives up on one night after five attempts, at most one an hour', async () => {
  const f = await fixture(); f.complete.mockRejectedValue(new Error('provider.timeout'));
  for (let minutes = 0; minutes < 240; minutes += 10) await f.journal.tick({ ...f.input, now: f.input.now + minutes * 60_000 });
  expect(f.complete).toHaveBeenCalledTimes(4);
  for (let offset = 1; offset < 8; offset++) await f.journal.tick({ ...f.input, now: f.input.now + offset * 86_400_000 });
  expect(f.complete).toHaveBeenCalledTimes(5);
  expect(f.journal.failures('UTC')).toEqual([{ date, revision: 5, code: 'diary.timeout' }]);
});

it('reads the whole history again only when something changed, however many words the model writes', async () => {
  const f = await fixture(); let version = 1;
  const state = vi.fn(() => f.state), words = vi.fn();
  f.complete.mockImplementation((async (_material: string, _signal: AbortSignal, assertCurrent: () => void) => {
    for (let word = 0; word < 300; word++) { assertCurrent(); words(); }
    return { text: '合成日记。', summary: '合成。' };
  }) as never);
  const input = { ...f.input, state, version: () => version };
  expect(await f.journal.tick(input)).toBe('written');
  expect(words).toHaveBeenCalledTimes(300); expect(state.mock.calls.length).toBeLessThanOrEqual(4);

  // A withdrawal in the middle still stops the very next word.
  const g = await fixture(); words.mockClear();
  g.complete.mockImplementation((async (_material: string, _signal: AbortSignal, assertCurrent: () => void) => {
    for (let word = 0; word < 300; word++) {
      if (word === 20) { g.session.historyPrivacy = 'local-only'; version++; }
      assertCurrent(); words();
    }
    return { text: '不该保存。', summary: '不该保存。' };
  }) as never);
  expect(await g.journal.tick({ ...g.input, version: () => version })).toBe('failed');
  expect(words).toHaveBeenCalledTimes(20); expect(g.journal.list()).toEqual([]);
});

it('rechecks permission before automatic recovery and never replays withdrawn material', async () => {
  const f = await fixture();
  f.complete.mockRejectedValueOnce(new Error('provider.timeout'));
  await f.journal.tick(f.input);
  const next = { ...f.input, now: f.input.now + 86_400_000 };
  await f.journal.configure({ ...f.journal.preferences(), diaryEnabled: false });
  expect(await f.journal.tick(next)).toBe('unavailable');
  await f.journal.configure({ ...f.journal.preferences(), diaryEnabled: true });
  f.session.historyPrivacy = 'local-only';
  expect(await f.journal.tick(next)).toBe('no-material');
  expect(f.journal.failures('UTC')).toEqual([{ date, revision: 2, code: 'diary.noMaterial' }]);
  expect(f.journal.status(next.now, 'UTC').errorCode).toBeNull();
  expect(f.complete).toHaveBeenCalledOnce();
});

it('recovers only the failed date on an explicit, current request; edits and deletions cannot be replayed', async () => {
  const f = await fixture();
  f.complete.mockRejectedValueOnce(new Error('provider.timeout'));
  expect(await f.journal.tick(f.input)).toBe('failed');
  const record = f.journal.failures('UTC')[0]!;
  expect(record).toEqual({ date, revision: 1, code: 'diary.timeout' });
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  expect(await reopened.tick(f.input)).toBe('stale');
  expect(await reopened.tick(f.input, { ...record, date: '2026-11-13' })).toBe('stale');
  expect(f.complete).toHaveBeenCalledOnce();
  f.complete.mockRejectedValueOnce(new Error('diary.noCloud'));
  expect(await Promise.all([reopened.tick(f.input, record), reopened.tick(f.input, record)])).toEqual(['failed', 'busy']);
  expect(await reopened.tick(f.input, record)).toBe('stale');
  const next = reopened.failures('UTC')[0]!;
  expect(next).toEqual({ date, revision: 2, code: 'diary.noCloud' });
  expect(await reopened.tick(f.input, next)).toBe('written');
  await reopened.edit({ date, revision: 1, text: 'Owner revision' });
  expect(await reopened.tick(f.input, next)).toBe('stale');
  expect(reopened.list()[0]?.text).toBe('Owner revision');
  await reopened.remove({ date, revision: 2 });
  expect(await reopened.tick(f.input, next)).toBe('stale');
  expect(reopened.failures('UTC')).toEqual([]);
  expect(f.complete).toHaveBeenCalledTimes(3);
});

it('keeps every existing entry when all diary slots are full and skips the model request', async () => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const template = f.journal.list()[0]!;
  const raw = new EncryptedJsonStore<Record<string, unknown>>({ path: f.path, vault,
    schema: z.record(z.string(), z.unknown()), defaultValue: () => ({}) });
  const saved = await raw.load();
  const entries = Array.from({ length: 366 }, (_, index) => ({ ...template, edited: true,
    date: new Date(Date.parse(stamp) - (index + 1) * 86_400_000).toISOString().slice(0, 10) }));
  const record = { date, revision: 1, code: 'diary.timeout' };
  await raw.save({ ...saved, entries, failedDates: [record] });
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  expect(await reopened.tick(f.input, record)).toBe('full');
  expect(f.complete).toHaveBeenCalledOnce();
  expect(reopened.list()).toEqual(entries);
});

it('reads a legacy failure, keeps it through an empty night, and rechecks permission on each explicit retry', async () => {
  const f = await fixture();
  const raw = new EncryptedJsonStore<Record<string, unknown>>({ path: f.path, vault,
    schema: z.record(z.string(), z.unknown()), defaultValue: () => ({}) });
  const legacy = await raw.load();
  delete legacy.failedDates;
  await raw.save({ ...legacy, lastDate: date, lastFailureAt: new Date(f.input.now).toISOString(), errorCode: 'diary.failed' });
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  const record = reopened.failures('UTC')[0]!;
  expect(record).toEqual({ date, revision: 1, code: 'diary.failed' });
  expect(await reopened.tick({ ...f.input, now: f.input.now + 86_400_000 })).toBe('no-material');
  expect(reopened.failures('UTC')).toEqual([record]);
  expect(await reopened.tick({ ...f.input, available: () => false }, record)).toBe('unavailable');
  await reopened.configure({ ...reopened.preferences(), diaryEnabled: false });
  expect(await reopened.tick(f.input, record)).toBe('unavailable');
  await reopened.configure({ ...reopened.preferences(), diaryEnabled: true });
  f.session.historyPrivacy = 'local-only';
  expect(await reopened.tick(f.input, record)).toBe('no-material');
  expect(f.complete).not.toHaveBeenCalled();
  delete f.session.historyPrivacy;
  const fresh = reopened.failures('UTC')[0]!;
  expect(fresh).toEqual({ date, revision: 2, code: 'diary.noMaterial' });
  expect(await reopened.tick({ ...f.input, complete: async (_material, _signal, guard) => {
    f.session.historyPrivacy = 'local-only';
    guard();
    return { text: 'must not persist', summary: 'unsafe' };
  } }, fresh)).toBe('failed');
  expect(reopened.failures('UTC')[0]?.code).toBe('diary.contextChanged');
  expect(reopened.list()).toEqual([]);
});

it('admits a 92 second model and reports the overall deadline even if the adapter turns abort into a generic AbortError', async () => {
  const slow = await fixture(), stalled = await fixture();
  const signals: AbortSignal[] = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const run = (f: typeof slow) => {
      let started!: () => void;
      const entered = new Promise<void>(resolve => { started = resolve; });
      const outcome = f.journal.tick({ ...f.input, complete: async (_material, signal) => {
        signals.push(signal); started();
        return new Promise((resolve, reject) => {
          if (f === slow) setTimeout(() => resolve({ text: 'Synthetic slow success', summary: 'Synthetic' }), 92_000);
          signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
        });
      } });
      return { entered, outcome };
    };
    const first = run(slow); await first.entered; await vi.advanceTimersByTimeAsync(92_000);
    expect(await first.outcome).toBe('written');
    const second = run(stalled); await second.entered; await vi.advanceTimersByTimeAsync(diaryDeadlineMs);
    expect(await second.outcome).toBe('failed');
    expect(signals[1]?.aborted).toBe(true);
    expect(stalled.journal.failures('UTC')[0]?.code).toBe('diary.timeout');
  } finally { vi.useRealTimers(); }
});

it('leaves an interrupted claim recoverable after a crash without submitting a second model request at startup', async () => {
  const f = await fixture();
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const interrupted = f.journal.tick({ ...f.input, complete: async (_material, signal) => {
    started();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('interrupted')), { once: true }));
  } });
  await entered;
  const savedAtDispatch = f.path + '.crash';
  await copyFile(f.path, savedAtDispatch);
  await f.journal.shutdown(); expect(await interrupted).toBe('failed');
  const restarted = new CompanionJournal(savedAtDispatch, vault); await restarted.initialize();
  expect(await restarted.tick(f.input)).toBe('stale');
  expect(f.complete).not.toHaveBeenCalled();
  const record = restarted.failures('UTC')[0]!;
  expect(record).toEqual({ date, revision: 1, code: 'diary.interrupted' });
  expect(await restarted.tick(f.input, record)).toBe('written');
  expect(f.complete).toHaveBeenCalledOnce();
});

it('rechecks at the actual request boundary and discards a revoked in-flight diary', async () => {
  const f = await fixture();
  await f.journal.tick({ ...f.input, complete: async (_material, _signal, assertCurrent) => {
    f.session.historyPrivacy = 'local-only'; expect(assertCurrent).toThrow('diary.contextChanged');
    return { text: 'must not persist', summary: 'must not persist' };
  } });
  expect(f.journal.list()).toEqual([]); expect(f.journal.status().errorCode).toBe('diary.contextChanged');
});

it('edits with CAS, encrypts, persists, restricts edited text to local models, invalidates old references, and deletes', async () => {
  const f = await fixture(); await f.journal.tick(f.input);
  const original = f.journal.context(f.state, 'remote', () => false), entry = f.journal.list()[0]!;
  await f.journal.edit({ date, revision: entry.revision, text: 'EDITED_LOCAL_ONLY' });
  await expect(f.journal.edit({ date, revision: entry.revision, text: 'stale' })).rejects.toThrow('diary.stale');
  expect(f.journal.referenceCurrent(original.references[0]!, f.state, 'local', () => false)).toBe(false);
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(f.journal.context(f.state, 'local', () => false)).toMatchObject({ privacy: 'local-only', summaries: [`${date}: EDITED_LOCAL_ONLY`] });
  expect(await readFile(f.path, 'utf8')).not.toContain('EDITED_LOCAL_ONLY');
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  expect(reopened.list()[0]?.text).toBe('EDITED_LOCAL_ONLY');
  await reopened.remove({ date, revision: 2 }); expect(reopened.list()).toEqual([]);
});

it('projects only current local diary copy material and withdraws archives, private sources and deleted entries', async () => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const exportable = () => f.journal.exportableCopies(f.state, () => false);
  const entry = f.journal.list()[0]!;
  expect(exportable()).toEqual([{ date, createdAt: entry.createdAt, text: entry.text }]);
  f.session.archivedAt = stamp;
  expect(exportable()).toEqual([]);
  delete f.session.archivedAt;
  f.session.historyPrivacy = 'local-only';
  expect(exportable()).toEqual([]);
  delete f.session.historyPrivacy;
  await f.journal.remove({ date, revision: entry.revision });
  expect(exportable()).toEqual([]);
});

it('withdraws even edited local summaries when a source is deleted or made private', async () => {
  const f = await fixture(); await f.journal.tick(f.input); await f.journal.edit({ date, revision: 1, text: 'edited' });
  f.session.deletedAt = stamp;
  expect(f.journal.context(f.state, 'local', () => false).summaries).toEqual([]);
});

it('withdraws retained diary material when a rolling-summary dependency is cleared', async () => {
  const f = await fixture();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(f.input.now);
  try {
    await f.journal.tick(f.input);
    // Simulate an already-retained diary source with a valid summary dependency.
    const original = { ...f.message, id: randomUUID(), content: 'Synthetic continuity source.' };
    const revision = recentDigest('diary retained fixture revision');
    f.state.chatMessages.push(original);
    f.state.companionRecent.entries = [{ source: 'desktop', id: original.id, sessionId: original.sessionId,
      at: stamp, sha: recentDigest(original.content) }];
    f.state.companionRecent.summary = { revision, text: original.content, updatedAt: stamp, refs: [original.id], localOnly: false };
    f.message.contextTrace!.recentRevision = revision;
    expect(f.journal.context(f.state, 'remote', () => false).summaries).toHaveLength(1);
    f.state.companionRecent.summary = null;
    expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  } finally { clock.mockRestore(); }
});

it('puts diary summaries in the moment before the current turn and carries revocable provenance through history and tool rounds', async () => {
  const f = await fixture(); await f.journal.tick(f.input);
  const diary = f.journal.context(f.state, 'remote', () => false);
  const diaryAllowed = (ref: typeof diary.references[number]) => f.journal.referenceCurrent(ref, f.state, 'remote', () => false);
  const historyDiaryAllowed = (ref: typeof diary.references[number]) => f.journal.referenceRetained(ref, f.state, () => false);
  const result = prepareChatContext({ sessionId: f.session.id, history: [], memories: [], query: '你好', locale: 'zh-CN', moment: 'CURRENT_MOMENT', diary, diaryAllowed,
    binding: { providerId: randomUUID(), kind: 'openai', model: 'fixture', baseUrl: 'https://fixture.invalid/v1' },
    requiredMessages: [{ role: 'user', content: 'CURRENT_TURN' }], maxOutputTokens: 512, contextBudget: { contextWindowTokens: 8192, safetyMarginTokens: 256, capacitySource: 'configured' } });
  expect(result.messages.at(-2)?.content).toContain('明天想散步'); expect(result.messages.at(-1)?.content).toBe('CURRENT_TURN');
  expect(mergeTurnContextTrace(result.projection, trace()).diaryReferences).toEqual(diary.references);
  const answer = { ...f.message, id: randomUUID(), role: 'assistant' as const, contextTrace: result.projection };
  const allowed = () => selectAllowedHistory({ sessionId: f.session.id, history: [answer], memories: [], destination: 'remote', diaryAllowed: historyDiaryAllowed });
  const lookup = () => createHistoryLookupResolver({ sessionId: f.session.id, state: f.state, destination: 'remote', diaryAllowed: historyDiaryAllowed })(historyLookupReference(answer));
  f.state.chatMessages.push(answer);
  expect(allowed()).toEqual([answer]); expect(lookup()).toBe('cloud-allowed');
  await f.journal.edit({ date, revision: 1, text: '新编辑内容仅本地可见' });
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(allowed()).toEqual([answer]); expect(lookup()).toBe('cloud-allowed');
  const local = prepareChatContext({ sessionId: f.session.id, history: [{ ...f.message, id: randomUUID() }, answer], memories: [], query: '你好', locale: 'zh-CN',
    diary: f.journal.context(f.state, 'local', () => false), diaryAllowed: reference => f.journal.referenceCurrent(reference, f.state, 'local', () => false), historyDiaryAllowed,
    binding: { providerId: randomUUID(), kind: 'ollama', model: 'fixture', baseUrl: 'http://localhost:11434', localExecutionConfirmed: true },
    requiredMessages: [{ role: 'user', content: 'NEXT_TURN' }], maxOutputTokens: 512, contextBudget: { contextWindowTokens: 8192, safetyMarginTokens: 256, capacitySource: 'configured' } });
  expect(local.projection.diaryReferences?.map(reference => reference.revision)).toEqual([2]);
  expect(local.projection.historyMessageIds).toContain(answer.id);
  await f.journal.remove({ date, revision: 2 });
  expect(allowed()).toEqual([answer]); expect(lookup()).toBe('cloud-allowed');
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  expect(reopened.referenceRetained(diary.references[0]!, f.state, () => false)).toBe(true);
  f.session.historyPrivacy = 'local-only';
  expect(allowed()).toEqual([]); expect(lookup()).toBeNull();
  expect(reopened.referenceRetained(diary.references[0]!, f.state, () => false)).toBe(false);
});

it('preserves a diary and its chat history when new memory shifts the window and nightly cleanup actually merges a referenced memory', async () => {
  const f = await fixture(), repository = new DomainRepository(f.path + '.profile', vault);
  await repository.initialize();
  const remembered = Array.from({ length: 30 }, (_, index) => globalMemory(`主人偏好 ${index + 1}：合成测试记录。`));
  f.state.memories.push(...remembered);
  await repository.transaction(state => { Object.assign(state, f.state); });
  const state = () => repository.snapshot();
  await f.journal.tick({ ...f.input, state });
  expect(f.journal.list()[0]!.memories).toHaveLength(30);
  const original = f.journal.context(state(), 'remote', () => false);
  const answer = { ...f.message, id: randomUUID(), role: 'assistant' as const, contextTrace: { ...trace(), diaryReferences: original.references } };
  const allowed = () => selectAllowedHistory({ sessionId: f.session.id, history: [answer], destination: 'remote', memories: state().memories,
    diaryAllowed: reference => f.journal.referenceRetained(reference, state(), () => false) });
  await repository.transaction(value => { value.memories.push(globalMemory('新增一条合成记忆。')); });
  expect(diaryMaterial(state(), date, 'UTC', () => false).memories.map(memory => memory.id)).not.toContain(remembered[0]!.id);
  expect(f.journal.context(state(), 'remote', () => false)).toEqual(original);
  expect(allowed()).toEqual([answer]);
  const provider: ProviderConfig = { id: randomUUID(), enabled: true, name: 'Synthetic Fixture', model: 'm', kind: 'openai-compatible',
    baseUrl: 'https://fixture.invalid/v1', supportsTools: false, secretState: 'missing' };
  const adapter = { async *streamChat(request: ProviderChatRequest) {
    const { entries } = JSON.parse(request.messages[1]!.content as string) as { entries: Array<{ n: number; text: string }> };
    const ids = remembered.slice(0, 2).map(memory => entries.find(entry => entry.text === memory.text)!.n);
    yield { type: 'text', text: JSON.stringify({ merge: [{ ids, text: '主人喜欢整理合成测试记录。' }] }) };
    yield { type: 'done', finishReason: 'stop' };
  } } as unknown as ProviderAdapter;
  const sleep = new MemorySleepService(repository, { available: () => true, provider: () => ({ provider, model: 'm', destination: 'remote' }),
    adapter: async () => adapter, now: () => new Date(f.input.now + 86_400_000) });
  const cleaned = await sleep.runNow();
  expect(cleaned.reports[0]?.changes.map(change => change.kind)).toEqual(['merge']);
  expect(state().memories.some(memory => memory.id === remembered[0]!.id)).toBe(false);
  await repository.transaction(value => { value.memorySleep.reports = []; });  // Undo history has a shorter lifetime than chat history.
  expect(f.journal.context(state(), 'remote', () => false)).toEqual(original);
  expect(allowed()).toEqual([answer]);
  const replacement = state().memorySleep.recallReplacements[remembered[0]!.id]!;
  expect(f.journal.context(state(), 'remote', id => id === replacement).summaries).toEqual([]);
  await new MemoryService(repository).remove(replacement);
  expect(f.journal.context(state(), 'remote', () => false).summaries).toEqual([]);
  expect(allowed()).toEqual([]);
});

it.each(['archive', 'private', 'delete'] as const)('stops injecting a summary when the source is %s and removes history only for privacy withdrawals', async change => {
  const f = await fixture(); await f.journal.tick(f.input);
  const [reference] = f.journal.context(f.state, 'remote', () => false).references;
  if (change === 'archive') f.session.archivedAt = stamp;
  if (change === 'private') f.session.historyPrivacy = 'local-only';
  if (change === 'delete') f.state.chatMessages = [];
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(f.journal.referenceRetained(reference!, f.state, () => false)).toBe(change === 'archive');
});

it('binds proactive context to current journal sources, privacy and identity at dispatch and publication', async () => {
  const f = await fixture(); await f.journal.tick(f.input);
  const policy = { ...f.state.proactivePolicy, privacy: 'cloud-allowed' as const };
  const input = { state: f.state, policy, journal: f.journal, identity: 'Synthetic companion', now: f.input.now, suppressed: () => false };
  const context = proactiveContext(input), material = JSON.stringify({ context });
  expect(context.diary).toHaveLength(1); expect(assertProactiveContext(material, input).diaryReferences).toEqual(context.trace.diaryReferences);
  expect(() => assertProactiveContext(material, { ...input, identity: 'changed' })).toThrow('automation.contextStale');
  f.session.historyPrivacy = 'local-only'; expect(() => assertProactiveContext(material, input)).toThrow('automation.contextStale');
});

it.each(['edit', 'remove'] as const)('leaves out an earlier check-in that drew on a diary the owner then chose to %s', async (change) => {
  const f = await fixture(); await f.journal.tick(f.input);
  const policy = { ...f.state.proactivePolicy, privacy: 'cloud-allowed' as const };
  const input = { state: f.state, policy, journal: f.journal, identity: 'Synthetic companion', now: f.input.now, suppressed: () => false };
  const triggerId = randomUUID(), at = '2026-11-15T09:00:00.000Z';
  f.state.automationTriggers.push({ id: triggerId, key: `proactive:${triggerId}`, kind: 'proactive', sourceId: triggerId, dueAt: at, policyRevision: 1,
    status: 'succeeded', jobId: null, messageId: null, createdAt: at, updatedAt: at, publishedAt: at, errorCode: null } as never);
  f.state.chatMessages.push({ id: randomUUID(), sessionId: f.session.id, role: 'assistant', content: '合成问候复述了日记。', createdAt: at, status: 'complete',
    errorCode: null, automationTriggerId: triggerId, contextTrace: { ...trace(), diaryReferences: proactiveContext(input).trace.diaryReferences } });
  const before = proactiveContext(input);
  expect(before.recent).toEqual(['合成问候复述了日记。']);
  const material = JSON.stringify({ context: before });
  if (change === 'edit') await f.journal.edit({ date, revision: 1, text: '主人改写后的日记。' });
  else await f.journal.remove({ date, revision: 1 });
  expect(proactiveContext(input).recent).toEqual([]);
  expect(() => assertProactiveContext(material, input)).toThrow('automation.contextStale');
});

it.each(['edit', 'delete', 'source-private'] as const)('withdraws a live ChatService request receipt after diary %s, even between tool rounds', async change => {
  const f = await fixture();
  const repository = new DomainRepository(f.path + '.profile', vault); await repository.initialize();
  await repository.transaction(state => { Object.assign(state, f.state); });
  await f.journal.tick({ ...f.input, state: () => repository.snapshot() });
  const chat = new ChatService(repository, {
    current: (reference, state, destination) => f.journal.referenceCurrent(reference, state, destination, () => false),
    retained: (reference, state) => f.journal.referenceRetained(reference, state, () => false),
  });
  const question = await chat.addMessage({ sessionId: f.session.id, role: 'user', content: 'Tell me about yesterday', status: 'complete', errorCode: null });
  const assistant = await chat.addMessage({ sessionId: f.session.id, role: 'assistant', content: '', status: 'streaming', errorCode: null });
  const contextTrace = { ...trace(), diaryReferences: f.journal.context(repository.snapshot(), 'remote', () => false).references };
  expect(contextTrace.diaryReferences).toHaveLength(1);
  const preparation = { requestId: randomUUID(), runId: randomUUID(), userMessageId: question.id, bindingDigest: 'a'.repeat(64), expectedBodySHA256: 'b'.repeat(64), inputEstimate: 24,
    maxInputTokens: 1024, maxOutputTokens: 128, capacitySource: 'configured' as const, contextTrace };
  await chat.prepareRequest(assistant.id, preparation);
  chat.assertPreparedRequest(assistant.id, preparation.requestId);
  const completed = await chat.addMessage({ sessionId: f.session.id, role: 'assistant', content: '', status: 'streaming', errorCode: null });
  await chat.prepareRequest(completed.id, { ...preparation, requestId: randomUUID(), runId: randomUUID() });
  await chat.updateMessage(completed.id, { content: 'Synthetic completed result', status: 'complete', errorCode: null });
  expect(() => chat.assertMessageContextCurrent(completed.id)).not.toThrow();
  // Consumers without the live encrypted journal cannot authorize these summaries.
  expect(() => new ChatService(repository).assertPreparedRequest(assistant.id, preparation.requestId)).toThrow('chat.contextStale');
  if (change === 'edit') await f.journal.edit({ date, revision: 1, text: 'changed local diary' });
  if (change === 'delete') await f.journal.remove({ date, revision: 1 });
  if (change === 'source-private') await repository.transaction(state => { state.chatSessions[0]!.historyPrivacy = 'local-only'; });
  expect(() => chat.assertPreparedRequest(assistant.id, preparation.requestId)).toThrow('chat.contextStale');
  expect(() => chat.assertMessageContextCurrent(completed.id)).toThrow('chat.contextStale');
  await expect(chat.prepareRequest(assistant.id, { ...preparation, requestId: randomUUID() })).rejects.toThrow('chat.contextStale');
  const nextQuestion = await chat.addMessage({ sessionId: f.session.id, role: 'user', content: 'A new turn', status: 'complete', errorCode: null });
  const nextAnswer = await chat.addMessage({ sessionId: f.session.id, role: 'assistant', content: '', status: 'streaming', errorCode: null });
  const next = { ...preparation, requestId: randomUUID(), runId: randomUUID(), userMessageId: nextQuestion.id,
    contextTrace: { ...trace(), historyMessageIds: [completed.id] } };
  if (change === 'source-private') {
    await expect(chat.prepareRequest(nextAnswer.id, next)).rejects.toThrow('chat.contextStale');
  } else {
    await chat.prepareRequest(nextAnswer.id, next);
    expect(() => chat.assertPreparedRequest(nextAnswer.id, next.requestId)).not.toThrow();
  }
});

it('stops injecting a diary built on a memory that was later corrected, while replies that used it stay valid', async () => {
  const f = await fixture();
  const memory = globalMemory('主人住在合成旧城。');
  f.state.memories.push(memory);
  await f.journal.tick(f.input);
  expect(f.journal.list()[0]!.memories.map(item => item.id)).toContain(memory.id);
  const [reference] = f.journal.context(f.state, 'remote', () => false).references;
  // As MemoryService records a correction: the guard holds the revision the old text had.
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: memory.id, textDigest: 'b'.repeat(64), sourceEventIds: [], identityKey: null,
    scope: { kind: 'global' }, deletedAt: stamp, kind: 'corrected', memoryRevision: 1 });
  memory.text = '主人住在合成新城。'; memory.contextMetadata!.revision = 2;
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(f.journal.referenceRetained(reference!, f.state, () => false)).toBe(true);
  // Still the owner's diary of that day: the synced copy stays.
  expect(f.journal.exportableCopies(f.state, () => false)).toHaveLength(1);
});

it('leaves a message out of new diaries once the memory taken from it is deleted, and withdraws a diary written from it', async () => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const [reference] = f.journal.context(f.state, 'remote', () => false).references;
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: randomUUID(), textDigest: 'c'.repeat(64),
    sourceEventIds: [recentDigest(`chat:${f.session.id}:${f.message.id}`)], identityKey: null, scope: { kind: 'global' }, deletedAt: stamp, kind: 'deleted' });
  expect(diaryMaterial(f.state, date, 'UTC', () => false).sources).toEqual([]);
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(f.journal.referenceRetained(reference!, f.state, () => false)).toBe(false);
});

it('stops injecting a diary whose memory was merged into one that was corrected afterwards', async () => {
  const f = await fixture();
  const merged = globalMemory('主人喜欢合成旧茶。');
  f.state.memories.push(merged);
  await f.journal.tick(f.input);
  const into = globalMemory('主人喜欢合成茶。');
  f.state.memories = f.state.memories.filter(item => item.id !== merged.id).concat(into);
  f.state.memorySleep.recallReplacements[merged.id] = into.id;
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toHaveLength(1);
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: into.id, textDigest: 'd'.repeat(64), sourceEventIds: [], identityKey: null,
    scope: { kind: 'global' }, deletedAt: stamp, kind: 'corrected', memoryRevision: 1 });
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
});

it('leaves out of a new diary a later reply that had a superseded message in its context', async () => {
  const f = await fixture();
  const reply: ChatMessage = { id: randomUUID(), sessionId: f.session.id, role: 'assistant', content: '合成回复里复述了那件事。', createdAt: stamp,
    status: 'complete', errorCode: null, contextTrace: { ...trace(), historyMessageIds: [f.message.id] } };
  // An unrelated exchange in between, so the reply is not simply the one right after the superseded message.
  const between = (role: 'user' | 'assistant'): ChatMessage => ({ id: randomUUID(), sessionId: f.session.id, role, content: `合成${role}`, createdAt: stamp,
    status: 'complete', errorCode: null, contextTrace: trace() });
  f.state.chatMessages.push(between('assistant'), between('user'), reply);
  expect(diaryMaterial(f.state, date, 'UTC', () => false).sources.map(source => source.id)).toContain(reply.id);
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: randomUUID(), textDigest: 'f'.repeat(64),
    sourceEventIds: [recentDigest(`chat:${f.session.id}:${f.message.id}`)], identityKey: null, scope: { kind: 'global' }, deletedAt: stamp, kind: 'deleted' });
  expect(diaryMaterial(f.state, date, 'UTC', () => false).sources.map(source => source.id)).not.toContain(reply.id);
});

it('retires a diary for a correction along a merge chain whichever memory is checked first', async () => {
  const f = await fixture();
  const into = globalMemory('主人喜欢合成茶。'), merged = globalMemory('主人喜欢合成旧茶。');
  f.state.memories.push(into, merged);
  await f.journal.tick(f.input);
  expect(f.journal.list()[0]!.memories.map(item => item.id)).toEqual(expect.arrayContaining([into.id, merged.id]));
  f.state.memories = f.state.memories.filter(item => item.id !== merged.id);
  f.state.memorySleep.recallReplacements[merged.id] = into.id;
  // The direct reference to the current memory is checked first and does not retire (the guard predates its revision),
  // so only the walk from the merged memory can.
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: into.id, textDigest: '0'.repeat(64), sourceEventIds: [], identityKey: null,
    scope: { kind: 'global' }, deletedAt: stamp, kind: 'corrected', memoryRevision: 0 });
  expect(f.journal.list()[0]!.memories[0]!.id).toBe(into.id);
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
});

it('leaves out of a new diary a reply that reached a superseded message only through other replies', async () => {
  const f = await fixture();
  const reply = (content: string, history: string[]): ChatMessage => ({ id: randomUUID(), sessionId: f.session.id, role: 'assistant', content,
    createdAt: stamp, status: 'complete', errorCode: null, contextTrace: { ...trace(), historyMessageIds: history } });
  const first = reply('合成首答复述旧事实。', [f.message.id]);
  const asker = { ...f.message, id: randomUUID(), content: '合成追问一' }, b = reply('合成回复 B。', [first.id]);
  const asker2 = { ...f.message, id: randomUUID(), content: '合成追问二' }, c = reply('合成回复 C 复述旧事实。', [b.id]);
  f.state.chatMessages.push(first, asker, b, asker2, c);
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: randomUUID(), textDigest: '1'.repeat(64),
    sourceEventIds: [recentDigest(`chat:${f.session.id}:${f.message.id}`)], identityKey: null, scope: { kind: 'global' }, deletedAt: stamp, kind: 'deleted' });
  const ids = diaryMaterial(f.state, date, 'UTC', () => false).sources.map(source => source.id);
  expect(ids).not.toContain(b.id); expect(ids).not.toContain(c.id);
  expect(ids).toEqual(expect.arrayContaining([asker.id, asker2.id]));
});

it('does not carry a retired diary into the next one through a reply that used it', async () => {
  const f = await fixture();
  const memory = globalMemory('主人住在合成旧城。');
  f.state.memories.push(memory);
  await f.journal.tick(f.input);
  const used = f.journal.context(f.state, 'remote', () => false).references;
  const nextDay = '2026-11-15', at = `${nextDay}T12:00:00.000Z`;
  const reply: ChatMessage = { id: randomUUID(), sessionId: f.session.id, role: 'assistant', content: '合成回复提到旧城。', createdAt: at,
    status: 'complete', errorCode: null, contextTrace: { ...trace(), diaryReferences: used } };
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: at, content: '合成第二天的话。' }, reply);
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: memory.id, textDigest: '2'.repeat(64), sourceEventIds: [], identityKey: null,
    scope: { kind: 'global' }, deletedAt: stamp, kind: 'corrected', memoryRevision: 1 });
  memory.text = '主人住在合成新城。'; memory.contextMetadata!.revision = 2;
  await f.journal.tick({ ...f.input, now: Date.parse('2026-11-16T03:01:00Z') });
  const sent = JSON.stringify(f.complete.mock.calls.at(-1));
  expect(f.complete).toHaveBeenCalledTimes(2);
  expect(sent).toContain('合成第二天的话');
  expect(sent).not.toContain('合成回复提到旧城');
});

it('follows a long merge chain to a correction at its end', async () => {
  const f = await fixture();
  const first = globalMemory('主人喜欢合成链首。');
  f.state.memories.push(first);
  await f.journal.tick(f.input);
  const chain = Array.from({ length: 70 }, () => randomUUID());
  f.state.memories = f.state.memories.filter(item => item.id !== first.id);
  [first.id, ...chain].forEach((id, index) => { if (index < chain.length) f.state.memorySleep.recallReplacements[id] = chain[index]!; });
  const end = { ...globalMemory('主人喜欢合成链尾。'), id: chain.at(-1)! };
  f.state.memories.push(end);
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toHaveLength(1);
  f.state.memoryTombstones.push({ id: randomUUID(), memoryId: end.id, textDigest: '3'.repeat(64), sourceEventIds: [], identityKey: null,
    scope: { kind: 'global' }, deletedAt: stamp, kind: 'corrected', memoryRevision: 1 });
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
});

it.each(['edit', 'remove'] as const)('stops injecting a later diary built on a diary the owner then chose to %s, and keeps its copy', async (change) => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const used = f.journal.context(f.state, 'remote', () => false).references;
  const nextDay = '2026-11-15', at = `${nextDay}T12:00:00.000Z`;
  const reply: ChatMessage = { id: randomUUID(), sessionId: f.session.id, role: 'assistant', content: '合成回复复述了第一篇日记。', createdAt: at,
    status: 'complete', errorCode: null, contextTrace: { ...trace(), diaryReferences: used } };
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: at, content: '合成第二天的话。' }, reply);
  f.complete.mockResolvedValueOnce({ text: '合成第二篇日记。', summary: '合成第二篇摘要。' });
  await f.journal.tick({ ...f.input, now: Date.parse('2026-11-16T03:01:00Z') });
  expect(JSON.stringify(f.complete.mock.calls.at(-1))).toContain('合成回复复述了第一篇日记');
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([`${nextDay}: 合成第二篇摘要。`, `${date}: 主人完成了测试，明天想散步。`]);
  const first = f.journal.list().find(entry => entry.date === date)!;
  if (change === 'edit') await f.journal.edit({ date, revision: first.revision, text: '主人改写后的日记。' });
  else await f.journal.remove({ date, revision: first.revision });
  expect(f.journal.context(f.state, 'remote', () => false).summaries).toEqual([]);
  expect(f.journal.exportableCopies(f.state, () => false)?.map(copy => copy.date)).toContain(nextDay);
  // The reply itself stays in chat history, as with a corrected memory.
  expect(f.journal.referenceRetained(used[0]!, f.state, () => false)).toBe(true);
});

it('treats a diary deleted before deletions were marked as changed, since it could not have rolled off', async () => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const used = f.journal.context(f.state, 'remote', () => false).references;
  const nextDay = '2026-11-15', at = `${nextDay}T12:00:00.000Z`;
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: at, content: '合成第二天的话。' }, { id: randomUUID(), sessionId: f.session.id,
    role: 'assistant', content: '合成回复复述了第一篇日记。', createdAt: at, status: 'complete', errorCode: null, contextTrace: { ...trace(), diaryReferences: used } });
  f.complete.mockResolvedValueOnce({ text: '合成第二篇日记。', summary: '合成第二篇摘要。' });
  await f.journal.tick({ ...f.input, now: Date.parse('2026-11-16T03:01:00Z') });
  const later = f.journal.context(f.state, 'remote', () => false).references.find(reference => reference.date === nextDay)!;
  await f.journal.remove({ date, revision: f.journal.list().find(entry => entry.date === date)!.revision });
  // An older build recorded the same deletion without `removedByOwner`.
  type Raw = { retiredProvenance: Record<string, { removedByOwner?: true }> };
  const raw = new EncryptedJsonStore<Raw>({ path: f.path, vault, schema: z.any() as z.ZodType<Raw>, defaultValue: () => ({ retiredProvenance: {} }) });
  const stored = await raw.load(); delete stored.retiredProvenance[date]!.removedByOwner; await raw.save(stored);
  const reopened = new CompanionJournal(f.path, vault); await reopened.initialize();
  expect(reopened.referenceCurrent(later, f.state, 'remote', () => false)).toBe(false);
  expect(reopened.context(f.state, 'remote', () => false).summaries).toEqual([]);
  // The answer is stored, so later diaries cannot turn it back into a roll-off.
  const after = await raw.load(); expect(after.retiredProvenance[date]?.removedByOwner).toBe(true);
});

it('still treats a diary built on an edited one as superseded after the edited one rolls off the cap', async () => {
  const f = await fixture();
  await f.journal.tick(f.input);
  const used = f.journal.context(f.state, 'remote', () => false).references;
  const nextDay = '2026-11-15', at = `${nextDay}T12:00:00.000Z`;
  f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: at, content: '合成第二天的话。' }, { id: randomUUID(), sessionId: f.session.id,
    role: 'assistant', content: '合成回复复述了第一篇日记。', createdAt: at, status: 'complete', errorCode: null, contextTrace: { ...trace(), diaryReferences: used } });
  f.complete.mockResolvedValueOnce({ text: '合成第二篇日记。', summary: '合成第二篇摘要。' });
  await f.journal.tick({ ...f.input, now: Date.parse('2026-11-16T03:01:00Z') });
  const later = f.journal.context(f.state, 'remote', () => false).references.find(reference => reference.date === nextDay)!;
  await f.journal.edit({ date, revision: f.journal.list().find(entry => entry.date === date)!.revision, text: '主人改写后的日记。' });
  expect(f.journal.referenceCurrent(later, f.state, 'remote', () => false)).toBe(false);
  // 365 more days push the edited diary off the 366-entry cap while the later one stays.
  for (let day = 1; day <= 365; day += 1) {
    const iso = new Date(Date.parse(`${nextDay}T12:00:00.000Z`) + day * 86_400_000).toISOString();
    f.state.chatMessages.push({ ...f.message, id: randomUUID(), createdAt: iso, content: `合成第${day + 2}天。` });
    await f.journal.tick({ ...f.input, now: Date.parse(iso) + 15 * 3_600_000 + 60_000 });
  }
  expect(f.journal.list().some(entry => entry.date === date)).toBe(false);
  expect(f.journal.list().some(entry => entry.date === nextDay)).toBe(true);
  expect(f.journal.referenceCurrent(later, f.state, 'remote', () => false)).toBe(false);
}, 60_000);
