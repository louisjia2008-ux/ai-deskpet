// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { ChatMessage, MemoryItem, ProviderConfig } from '../../shared';
import { confirmedMemoryMetadata } from './context-provenance';
import { MemorySleepService } from './memory-sleep';
import type { ProviderAdapter, ProviderChatRequest } from '../providers/types';
import { ChatService } from './chat-service';
import { prepareChatContext } from './chat-context';
import { selectAllowedHistory } from './chat-context-policy';
import { CompanionRecentService, recentPrompt } from './companion-recent-service';
import { currentRecent, recentForDestination, recentTraceAllowed, RECENT_WINDOW_MS, supersededChat } from './companion-recent-state';
import { DomainRepository } from './repository';
import { createDefaultState } from './schemas';
import { MemoryService } from './memory-service';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const exam = '我明天要考试';
const config: ProviderConfig = { id: randomUUID(), name: 'Synthetic local model', enabled: true,
  secretState: 'missing', kind: 'ollama', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1',
  supportsTools: false, localExecutionConfirmed: true };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-companion-recent-'));
  roots.push(root);
  const file = join(root, 'profile.enc.json');
  const vault = { getVaultKey: async () => Buffer.alloc(32, 13) };
  const repo = new DomainRepository(file, vault);
  await repo.initialize();
  const chat = new ChatService(repo);
  const requests: ProviderChatRequest[] = [];
  let now = Date.now();
  let local = true;
  let beforeSend: (() => Promise<void>) | undefined;
  const adapter: ProviderAdapter = {
    listModels: async () => [],
    async *streamChat(request, _, options) {
      await beforeSend?.();
      await options?.validateBeforeSend?.();
      options?.assertCurrent?.();
      requests.push(request);
      yield { type: 'text', text: JSON.stringify({ summary: exam }) };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
  const service = new CompanionRecentService(repo, {
    available: () => true,
    capture: async () => ({
      provider: local ? config : { ...config, kind: 'openai-compatible', baseUrl: 'https://fixture.invalid/v1', localExecutionConfirmed: false }, model: config.model, adapter,
      inspection: { contextWindowTokens: null, executionDestination: local ? 'local' : 'remote', source: 'unknown' },
    }),
    changed: () => undefined,
    now: () => now,
  });
  const note = async (source: 'desktop' | 'qq' | 'wechat', content: string, scope: 'owner' | 'group' = 'owner') => {
    const session = await chat.createSession('Synthetic fixture', 'normal', new Date(now));
    await repo.transaction(state => { state.chatSessions.find(item => item.id === session.id)!.companionScope = scope; });
    const message = await chat.addMessage({ sessionId: session.id, role: 'user', content, status: 'complete', errorCode: null }, new Date(now));
    await service.note(source, session.id, [message.id]);
    return session;
  };
  // These tests cover what the model writes: the owner has turned model summaries on.
  await service.setModelSummary(true);
  return { repo, service, file, vault, note, requests, now: () => now, advance: (ms: number) => { now += ms; },
    remote: () => { local = false; }, intercept: (fn: () => Promise<void>) => { beforeSend = fn; } };
}

it('keeps a bounded encrypted owner summary, with whole-window expiry and a durable clear', async () => {
  const f = await fixture();
  await f.note('desktop', exam);
  await f.note('qq', 'synthetic-group-qq', 'group');
  await f.note('wechat', 'synthetic-group-wechat', 'group');
  await f.service.tick();
  expect(f.requests).toHaveLength(1);
  expect(JSON.stringify(f.requests[0]!.messages)).toContain(exam);
  expect(JSON.stringify(f.requests[0]!.messages)).not.toContain('synthetic-group');
  expect(f.service.status()).toMatchObject({ text: exam, localOnly: false, containsLocal: false });
  expect(await readFile(f.file, 'utf8')).not.toContain(exam);
  const reopened = new DomainRepository(f.file, f.vault);
  await reopened.initialize();
  expect(currentRecent(reopened.snapshot(), f.now())?.text).toBe(exam);
  expect(currentRecent(reopened.snapshot(), f.now() + RECENT_WINDOW_MS)).toBeNull();
  f.advance(2);
  await f.service.clear();
  await f.service.tick();
  expect(f.service.status().text).toBe('');
  expect(f.repo.read('companionRecent').entries).toEqual([]);
});

it('asks no model for the summary unless the owner turned it on, and keeps excerpts of their words instead', async () => {
  const f = await fixture();
  await f.service.setModelSummary(false);
  expect(f.service.status().modelSummary).toBe(false);
  await f.note('desktop', exam);
  await f.service.tick();
  expect(f.requests).toHaveLength(0);
  expect(f.service.status().text).toContain(exam);
  // A fresh profile starts with it off.
  expect(createDefaultState().companionRecent.modelSummary).toBe(false);
  await f.service.clear();
  await f.service.setModelSummary(true);
  f.advance(2);
  await f.note('desktop', '下周去北京出差');
  await f.service.tick();
  expect(f.requests).toHaveLength(1);
});

it('omits local-only data on cloud requests, including replies derived from a revoked summary', async () => {
  const f = await fixture();
  await f.note('desktop', exam);
  await f.service.tick();
  const summary = currentRecent(f.repo.snapshot(), f.now())!;
  const prepare = (destination: 'local' | 'remote', recent: NonNullable<ReturnType<typeof currentRecent>>) => prepareChatContext({
    sessionId: randomUUID(), history: [], memories: [], query: 'fixture', locale: 'zh-CN',
    recent: { prompt: recentPrompt(recent.text), revision: recent.revision, privacy: recent.localOnly ? 'local-only' : 'cloud-allowed' },
    binding: { providerId: config.id, kind: config.kind, baseUrl: config.baseUrl, model: config.model, serviceExecution: destination, localExecutionConfirmed: true },
    requiredMessages: [{ role: 'user', content: '最近怎么样' }],
    maxOutputTokens: 512, contextBudget: { contextWindowTokens: 16_384, safetyMarginTokens: 256, capacitySource: 'configured' },
  });
  expect(prepare('remote', summary).messages.map(item => item.content).join(' ')).toContain(exam);
  await f.service.setLocalOnly(true);
  const restricted = currentRecent(f.repo.snapshot(), f.now())!;
  expect(recentTraceAllowed(f.repo.snapshot(), summary.revision, 'remote')).toBe(false);
  expect(JSON.stringify(prepare('remote', restricted).messages)).not.toContain(exam);
  expect(prepare('local', restricted).projection.privacy).toBe('local-only');
  expect(JSON.stringify(prepare('local', restricted).messages)).toContain(exam);
});

it('rechecks the original source before a background cloud dispatch', async () => {
  const f = await fixture();
  f.remote();
  const session = await f.note('desktop', exam);
  f.intercept(() => f.repo.transaction(state => { state.chatSessions.find(item => item.id === session.id)!.historyPrivacy = 'local-only'; }));
  await expect(f.service.tick()).rejects.toThrow('chat.contextStale');
  expect(f.requests).toHaveLength(0);
  await f.service.tick();
  expect(f.requests).toHaveLength(0);
  expect(f.service.status()).toMatchObject({ text: exam, containsLocal: true });
});

it('retains only the owner’s Minecraft chat as local material', async () => {
  const f = await fixture();
  f.remote();
  await f.service.noteMinecraft(randomUUID(), '星期天一起盖木屋', f.now());
  await f.service.tick();
  expect(f.requests).toHaveLength(0);
  expect(f.service.status()).toMatchObject({ text: '星期天一起盖木屋', containsLocal: true });
});

it('rebuilds a cloud view from shareable sources when the local view includes Minecraft', async () => {
  const f = await fixture();
  await f.note('desktop', exam);
  await f.service.noteMinecraft(randomUUID(), '星期天一起盖木屋', f.now());
  f.remote();
  await f.service.tick();
  expect(JSON.stringify(f.requests[0]?.messages)).toContain(exam);
  expect(JSON.stringify(f.requests[0]?.messages)).not.toContain('星期天一起盖木屋');
  expect(f.service.status().text).toContain('星期天一起盖木屋');
  expect(recentForDestination(f.repo.snapshot(), 'remote', f.now())?.text).toBe(exam);
});

it('drops a remember, correct and forget exchange once its memory is deleted, and keeps a request that found nothing', async () => {
  const f = await fixture();
  const chat = new ChatService(f.repo), memory = new MemoryService(f.repo);
  const session = await chat.createSession('Synthetic fixture', 'normal', new Date(f.now()));
  await f.repo.transaction(state => { state.chatSessions.find(item => item.id === session.id)!.companionScope = 'owner'; });
  const turn = async (content: string, handle: (assistantId: string) => Promise<unknown>) => {
    const user = await chat.addMessage({ sessionId: session.id, role: 'user', content, status: 'complete', errorCode: null }, new Date(f.now()));
    const reply = await chat.addMessage({ sessionId: session.id, role: 'assistant', content: '好的。', status: 'complete', errorCode: null }, new Date(f.now()));
    await handle(reply.id);
    await f.service.note('desktop', session.id, [user.id]);
  };
  await turn('请记住：我住在 SYNTHETIC_CITY', id => memory.saveFromChat(id, '我住在 SYNTHETIC_CITY'));
  await turn('把“SYNTHETIC_CITY”改成“SYNTHETIC_TOWN”', id => memory.editFromChat(id, 'SYNTHETIC_CITY', 'SYNTHETIC_TOWN'));
  await turn('忘记：SYNTHETIC_TOWN', id => memory.forgetFromChat(id, 'SYNTHETIC_TOWN'));
  await turn('忘记带伞了', id => memory.forgetFromChat(id, '带伞了'));
  expect(f.repo.snapshot().memoryTombstones.map(guard => guard.kind)).toEqual(['corrected', 'deleted']);
  await f.service.tick();
  const sent = JSON.stringify(f.requests.at(-1)!.messages);
  expect(sent).not.toContain('SYNTHETIC_');
  expect(sent).toContain('忘记带伞了');
});

it('drops an ordinary message once the memory taken from it is deleted, and withdraws the summary built on it', async () => {
  const f = await fixture();
  const session = await f.note('desktop', exam);
  await f.service.tick();
  const summary = currentRecent(f.repo.snapshot(), f.now())!;
  expect(summary.text).toBe(exam);
  const messageId = f.repo.snapshot().chatMessages.find(item => item.sessionId === session.id)!.id;
  await f.repo.transaction(state => {
    state.memoryTombstones.push({ id: randomUUID(), memoryId: randomUUID(), textDigest: 'a'.repeat(64),
      sourceEventIds: [createHash('sha256').update(`chat:${session.id}:${messageId}`).digest('hex')],
      identityKey: null, scope: { kind: 'global' }, deletedAt: new Date(f.now()).toISOString(), kind: 'deleted' });
  });
  expect(currentRecent(f.repo.snapshot(), f.now())).toBeNull();
  expect(recentTraceAllowed(f.repo.snapshot(), summary.revision, 'remote')).toBe(false);
  expect(recentForDestination(f.repo.snapshot(), 'local')).toBeNull();
});

it('pairs a reply with its follow-ups, reads offered choices, and does not pass a mark on to later replies', async () => {
  const sessionId = randomUUID(), at = new Date().toISOString(), deletedId = randomUUID();
  const message = (role: 'user' | 'assistant', extra: Partial<ChatMessage> = {}): ChatMessage =>
    ({ id: randomUUID(), sessionId, role, content: 'x', createdAt: at, status: 'complete', errorCode: null, ...extra });
  const request = message('user'), followup = message('user', { followupToMessageId: 'reply' });
  const choices = message('assistant', { memoryForget: { kind: 'choices', query: 'SYNTHETIC', totalMatches: 2,
    candidates: [{ id: deletedId, text: 'a', updatedAt: at }, { id: randomUUID(), text: 'b', updatedAt: at }] } });
  const later = message('assistant');
  const marked = supersededChat({ chatMessages: [request, followup, choices, later], memoryTombstones: [{ id: randomUUID(), memoryId: deletedId,
    textDigest: 'e'.repeat(64), sourceEventIds: [], identityKey: null, scope: { kind: 'global' }, deletedAt: at, kind: 'deleted' }], memorySleep: createDefaultState().memorySleep });
  expect([...marked.keys()].sort()).toEqual([request.id, followup.id, choices.id].sort());
});

it('lets duplicates merged into a deleted memory take their requests and sources with it, without new memory guards, and refuses undo', async () => {
  const f = await fixture(), at = new Date(f.now()).toISOString();
  const chat = new ChatService(f.repo), memory = new MemoryService(f.repo);
  const session = await chat.createSession('Synthetic fixture', 'normal', new Date(f.now()));
  await f.repo.transaction(state => { state.chatSessions.find(item => item.id === session.id)!.companionScope = 'owner'; });
  const source = await chat.addMessage({ sessionId: session.id, role: 'user', content: 'SYNTHETIC_MERGED_FACT', status: 'complete', errorCode: null }, new Date(f.now()));
  const ask = await chat.addMessage({ sessionId: session.id, role: 'user', content: '忘记：SYNTHETIC', status: 'complete', errorCode: null }, new Date(f.now()));
  const loose: MemoryItem = { id: randomUUID(), text: 'SYNTHETIC_MERGED_FACT', tags: [], source: 'user', createdAt: at, updatedAt: at,
    contextMetadata: confirmedMemoryMetadata({ origin: 'chat-user', sourceReferences: [{ kind: 'chat-user', sessionId: session.id, messageId: source.id }] }) };
  const kept = await memory.upsert({ id: randomUUID(), text: 'SYNTHETIC_KEPT_FACT', tags: [] });
  const reportId = randomUUID(), changeId = randomUUID();
  await f.repo.transaction(state => {
    state.chatMessages.push({ id: randomUUID(), sessionId: session.id, role: 'assistant', content: 'x', createdAt: at, status: 'complete', errorCode: null,
      memoryForget: { kind: 'choices', query: 'SYNTHETIC', totalMatches: 2, candidates: [{ id: loose.id, text: loose.text, updatedAt: at }, { id: randomUUID(), text: 'other', updatedAt: at }] } });
    state.memorySleep.reports.push({ id: reportId, at, provider: 'fixture', changes: [{ id: changeId, kind: 'merge', removed: [loose], resultId: kept.id, created: false, after: kept.text, undoneAt: null }] });
    state.memorySleep.recallReplacements[loose.id] = kept.id;
  });
  await f.service.note('desktop', session.id, [source.id]);
  expect(supersededChat(f.repo.snapshot()).size).toBe(0);
  await memory.remove(kept.id);
  const after = f.repo.snapshot();
  expect(after.memoryTombstones.map(guard => guard.memoryId)).toEqual([kept.id]);
  const marked = supersededChat(after);
  expect(marked.get(source.id)).toBe('deleted');
  expect(marked.get(ask.id)).toBe('deleted');
  const sleep = new MemorySleepService(f.repo, { available: () => false, provider: () => null, adapter: async () => { throw new Error('unused'); } });
  await expect(sleep.undo({ reportId, changeId })).rejects.toThrow('sleep.undoStale');
  expect(f.repo.snapshot().memories.some(item => item.id === loose.id)).toBe(false);
});

it('refuses to undo a merge into a kept memory that was corrected and then corrected back to the same words', async () => {
  const f = await fixture(), at = new Date(f.now() - 60_000).toISOString(), memory = new MemoryService(f.repo);
  const kept = await memory.upsert({ id: randomUUID(), text: 'SYNTHETIC_KEPT_FACT', tags: [] });
  const loose: MemoryItem = { ...kept, id: randomUUID(), text: 'SYNTHETIC_DUPLICATE' };
  const reportId = randomUUID(), changeId = randomUUID();
  await f.repo.transaction(state => {
    state.memorySleep.reports.push({ id: reportId, at, provider: 'fixture', changes: [{ id: changeId, kind: 'merge', removed: [loose], resultId: kept.id, created: false, after: kept.text, undoneAt: null }] });
    state.memorySleep.recallReplacements[loose.id] = kept.id;
  });
  await memory.upsert({ id: kept.id, text: 'SYNTHETIC_OTHER_WORDS', tags: [] });
  await memory.upsert({ id: kept.id, text: 'SYNTHETIC_KEPT_FACT', tags: [] });
  const sleep = new MemorySleepService(f.repo, { available: () => false, provider: () => null, adapter: async () => { throw new Error('unused'); } });
  await expect(sleep.undo({ reportId, changeId })).rejects.toThrow('sleep.undoStale');
});

it('does not carry a correction made before a merge onto the duplicate merged in afterwards, and refuses undo after an edit back', async () => {
  const state = createDefaultState(), sessionId = randomUUID();
  const earlier = new Date(Date.now() - 60_000).toISOString(), mergedAt = new Date(Date.now() - 30_000).toISOString(), later = new Date().toISOString();
  const user: ChatMessage = { id: randomUUID(), sessionId, role: 'user', content: 'SYNTHETIC_NEW_FACT', createdAt: mergedAt, status: 'complete', errorCode: null };
  state.chatMessages.push(user);
  const loose: MemoryItem = { id: randomUUID(), text: 'SYNTHETIC_NEW_FACT', tags: [], source: 'user', createdAt: mergedAt, updatedAt: mergedAt,
    contextMetadata: confirmedMemoryMetadata({ origin: 'chat-user', sourceReferences: [{ kind: 'chat-user', sessionId, messageId: user.id }] }) };
  const keptId = randomUUID();
  state.memorySleep.reports.push({ id: randomUUID(), at: mergedAt, provider: 'fixture', changes: [{ id: randomUUID(), kind: 'merge', removed: [loose],
    resultId: keptId, created: false, after: 'SYNTHETIC_NEW_FACT', undoneAt: null }] });
  const guard = (deletedAt: string) => ({ id: randomUUID(), memoryId: keptId, textDigest: '4'.repeat(64), sourceEventIds: [], identityKey: null,
    scope: { kind: 'global' as const }, deletedAt, kind: 'corrected' as const, memoryRevision: 1 });
  state.memoryTombstones.push(guard(earlier));
  expect(supersededChat(state).has(user.id)).toBe(false);
  state.memoryTombstones.push(guard(later));
  expect(supersededChat(state).get(user.id)).toBe('corrected');
});

it('keeps a request that re-saves the corrected fact, though the save reuses the corrected memory', async () => {
  const f = await fixture();
  const chat = new ChatService(f.repo), memory = new MemoryService(f.repo);
  const kept = await memory.upsert({ id: randomUUID(), text: 'SYNTHETIC_OLD_WORDS', tags: [] });
  f.advance(1_000);
  await memory.upsert({ id: kept.id, text: 'SYNTHETIC_NEW_WORDS', tags: [] });
  f.advance(1_000);
  const session = await chat.createSession('Synthetic fixture', 'normal', new Date(f.now()));
  const user = await chat.addMessage({ sessionId: session.id, role: 'user', content: '请记住：SYNTHETIC_NEW_WORDS', status: 'complete', errorCode: null }, new Date(f.now()));
  const reply = await chat.addMessage({ sessionId: session.id, role: 'assistant', content: '好的。', status: 'complete', errorCode: null }, new Date(f.now()));
  const receipt = await memory.saveFromChat(reply.id, 'SYNTHETIC_NEW_WORDS', undefined, new Date(f.now()));
  expect(receipt.memoryId).toBe(kept.id);
  expect(f.repo.snapshot().memoryTombstones.map(guard => guard.kind)).toEqual(['corrected']);
  expect(supersededChat(f.repo.snapshot()).has(user.id)).toBe(false);
});

/** A reply that saw the current summary, then four more messages of the owner so that a newer one replaces it. */
async function repliedThenRefreshed() {
  const f = await fixture();
  await f.service.setModelSummary(false);
  const chat = new ChatService(f.repo);
  const session = await f.note('wechat', exam);
  await f.service.tick();
  const before = recentForDestination(f.repo.snapshot(), 'remote')!.revision;
  const said = f.repo.snapshot().chatMessages.find(item => item.sessionId === session.id)!;
  const reply = async (revision: string, history: string[]) => {
    const message = await chat.addMessage({ sessionId: session.id, role: 'assistant', content: '加油，早点睡。', status: 'complete', errorCode: null });
    await f.repo.transaction(state => {
      const trace = { version: 1 as const, memoryReferences: [], historyMessageIds: history, privacy: 'cloud-allowed' as const, scope: { kind: 'session' as const, sessionId: session.id }, lineage: 'complete' as const };
      for (const item of state.chatMessages) {
        if (item.sessionId !== session.id) continue;
        if (item.id === message.id) item.contextTrace = { ...trace, recentRevision: revision };
        else item.contextTrace ??= { ...trace, historyMessageIds: [] };
      }
    });
    return message.id;
  };
  const answered = await reply(before, [said.id]);
  for (const text of ['准备了三天', '有点紧张', '晚上想吃面']) {
    const message = await chat.addMessage({ sessionId: session.id, role: 'user', content: text, status: 'complete', errorCode: null });
    await f.service.note('wechat', session.id, [message.id]);
  }
  await f.note('desktop', '周末去看海');
  f.advance(60_000);
  await f.service.tick();
  const after = recentForDestination(f.repo.snapshot(), 'remote')!.revision;
  expect(after).not.toBe(before);
  const kept = () => selectAllowedHistory({ sessionId: session.id, history: chat.listMessages(session.id), memories: [], destination: 'remote',
    recentAllowed: revision => recentTraceAllowed(f.repo.snapshot(), revision, 'remote') }).some(item => item.id === answered);
  return { ...f, chat, session, said, answered, before, after, reply, kept };
}

it('keeps her earlier replies in the conversation when a newer summary replaces the one they saw', async () => {
  const f = await repliedThenRefreshed();
  expect(f.kept()).toBe(true);
  // The next answer rests on both summaries: its own and, through that reply, the earlier one.
  const next = await f.reply(f.after, [f.said.id, f.answered]);
  const user = await f.chat.addMessage({ sessionId: f.session.id, role: 'user', content: '你刚才说什么', status: 'complete', errorCode: null });
  const pending = await f.chat.addMessage({ sessionId: f.session.id, role: 'assistant', content: '', status: 'streaming', errorCode: null });
  const prepare = () => f.chat.prepareRequest(pending.id, { requestId: randomUUID(), bindingDigest: 'a'.repeat(64), userMessageIds: [user.id], expectedBodySHA256: 'b'.repeat(64),
    inputEstimate: 10, maxInputTokens: 1_000, maxOutputTokens: 100, capacitySource: 'configured', runId: randomUUID(),
    contextBinding: { providerId: config.id, model: config.model, destination: 'remote', localExecutionDeclared: false }, excludedContext: { memoryCount: 0, historyCount: 0 },
    contextTrace: { version: 1, memoryReferences: [], historyMessageIds: [f.said.id, f.answered, next], privacy: 'cloud-allowed', scope: { kind: 'session', sessionId: f.session.id }, lineage: 'complete', recentRevision: f.after } } as never);
  await expect(prepare()).resolves.toBeTruthy();
  const text = JSON.stringify(f.repo.read('companionRecent').past);
  expect(text).toContain(f.before);
  expect(text).not.toContain(exam);
});

it('still withdraws those replies once a message behind the earlier summary is taken back', async () => {
  const deleted = await repliedThenRefreshed();
  await deleted.repo.transaction(state => {
    state.memoryTombstones.push({ id: randomUUID(), memoryId: randomUUID(), textDigest: 'a'.repeat(64),
      sourceEventIds: [createHash('sha256').update(`chat:${deleted.session.id}:${deleted.said.id}`).digest('hex')],
      identityKey: null, scope: { kind: 'global' }, deletedAt: new Date().toISOString(), kind: 'deleted' });
  });
  expect(deleted.kept()).toBe(false);
  const cleared = await repliedThenRefreshed();
  await cleared.service.clear();
  expect(cleared.kept()).toBe(false);
  const restricted = await repliedThenRefreshed();
  await restricted.service.setLocalOnly(true);
  expect(restricted.kept()).toBe(false);
  await restricted.service.setLocalOnly(false);
  await restricted.service.tick();
  expect(restricted.kept()).toBe(false);
  const madePrivate = await repliedThenRefreshed();
  await madePrivate.repo.transaction(state => { state.chatSessions.find(item => item.id === madePrivate.session.id)!.historyPrivacy = 'local-only'; });
  expect(recentTraceAllowed(madePrivate.repo.snapshot(), madePrivate.before, 'remote')).toBe(false);
  const gone = await repliedThenRefreshed();
  await gone.repo.transaction(state => { state.chatSessions.find(item => item.id === gone.session.id)!.deletedAt = new Date().toISOString(); });
  expect(recentTraceAllowed(gone.repo.snapshot(), gone.before, 'remote')).toBe(false);
});
