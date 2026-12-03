// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { ChatMessage } from '../../shared';
import { ChatService } from './chat-service';
import { DomainRepository } from './repository';
import { claimUnfinishedTopic } from './unfinished-topic';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const start = new Date(2026, 11, 3, 10); // Thursday in the owner's local time.
const saturday = new Date(2026, 11, 5, 20);
const pledge = '我周六打完球回来和你讲';
const vault = { getVaultKey: async () => Buffer.alloc(32, 5) };

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'deskpet-topic-'));
  dirs.push(dir);
  const file = join(dir, 'profile.enc.json');
  const repo = new DomainRepository(file, vault);
  await repo.initialize();
  const chat = new ChatService(repo);
  const desk = await chat.createSession('Synthetic desktop', 'normal', start);
  const phone = await chat.createSession('Synthetic private chat', 'normal', start);
  await repo.transaction(state => { for (const session of state.chatSessions) session.companionScope = 'owner'; });
  const post = (content: string, source: ChatMessage['companionSource'] = 'desktop', when = start, sessionId = source === 'desktop' ? desk.id : phone.id) =>
    chat.addMessage({ sessionId, role: 'user', content, status: 'complete', errorCode: null, companionSource: source }, when);
  const claim = async (when = saturday, text = '我回来了') => {
    const greeting = await post(text, 'desktop', when);
    return repo.transaction(state => claimUnfinishedTopic(state, desk.id, greeting.id, when.getTime(), new Set()));
  };
  return { repo, chat, file, desk, phone, post, claim };
}

it('recognizes an explicit promise in an owner turn, waits until the named day and asks once across concurrent claims and a restart', async () => {
  const f = await fixture();
  await f.post(pledge, 'wechat');
  expect(JSON.stringify(f.repo.read('unfinishedTopics'))).not.toContain('打完球');
  expect(await f.claim(new Date(2026, 11, 4, 20))).toBeNull();
  expect(await f.claim(saturday, '帮我看看这段代码')).toBeNull();
  const greeting = await f.post('我回来啦', 'desktop', saturday);
  const tryClaim = (repo: DomainRepository) => repo.transaction(s => claimUnfinishedTopic(s, f.desk.id, greeting.id, saturday.getTime(), new Set()));
  const reopened = new DomainRepository(f.file, vault);
  await reopened.initialize();
  const claims = await Promise.all([tryClaim(reopened), tryClaim(reopened)]);
  expect(claims.filter(Boolean)).toEqual(['我周六打完球']);
  expect(reopened.read('chatMessages').filter(m => m.sessionId === f.desk.id).every(m => !m.content.includes('球'))).toBe(true);
  expect(reopened.read('unfinishedTopics')).toBeUndefined();
});

it.each(['可能周末去打球', '你能举例说“周六打球回来告诉你”吗？', '如果周六我打球，回头告诉你', '我不想回头告诉你', '他说周末去比赛，回头告诉你', '周六回头告诉你吗？', '回头跟你讲'])('leaves casual, hypothetical and unattributed mentions alone: %s', async text => {
  const f = await fixture();
  await f.post(text);
  expect(f.repo.read('unfinishedTopics')).toBeUndefined();
});

it.each(['今天打了84杆，推杆比上次好', '打球的事取消了', '我已经跟你说过了', '别再问了', '这件事不想聊了'])('retires a desktop promise when the bound owner says %s on another private channel', async text => {
  const f = await fixture();
  await f.post(pledge);
  await f.post(text, 'wechat', saturday);
  expect(await f.claim()).toBeNull();
});

it('keeps a different topic despite a result, and ignores unverified, read-only, archived and group inputs', async () => {
  const f = await fixture();
  await f.post(pledge);
  await f.post('面试通过了', 'qq', saturday);
  await f.post('打球的衣服已经准备好了', 'wechat', saturday);
  await f.repo.transaction(s => { s.chatSessions.find(i => i.id === f.phone.id)!.companionScope = 'group'; });
  await f.post('别再问了', 'wechat', saturday);
  const noSource = await f.chat.addMessage({ sessionId: f.desk.id, role: 'user', content: '别再问了', status: 'complete', errorCode: null }, saturday);
  expect(noSource.companionSource).toBeUndefined();
  expect(await f.claim()).toBe('我周六打完球');
  await f.post(pledge, 'wechat');
  expect(f.repo.read('unfinishedTopics')).toBeUndefined();
});

it('drops stale content, forgets expired promises, and stays quiet during focus', async () => {
  const f = await fixture();
  const source = await f.post(pledge, 'wechat');
  await f.repo.transaction(s => { s.focus = { id: randomUUID(), taskId: null, status: 'running', startedAt: saturday.toISOString(),
    lastResumedAt: saturday.toISOString(), elapsedSeconds: 0, plannedSeconds: 900 }; });
  expect(await f.claim()).toBeNull();
  await f.repo.transaction(s => { s.focus = null; s.chatMessages.find(i => i.id === source.id)!.content = '我周六去面试，回来和你讲'; });
  expect(await f.claim()).toBeNull();
  await f.post(pledge, 'wechat');
  await f.chat.setArchived(f.phone.id, true);
  expect(await f.claim()).toBeNull();
  await f.chat.setArchived(f.phone.id, false);
  expect(await f.claim(new Date(2026, 11, 23, 20))).toBeNull();
});

it('only closes the matching event when two topics are pending, and admits an owner follow-up in an ongoing turn', async () => {
  const f = await fixture();
  await f.post(pledge);
  await f.post('你好', 'wechat');
  const assistant = await f.chat.addMessage({ sessionId: f.phone.id, role: 'assistant', content: '', status: 'streaming', errorCode: null }, start);
  const addition = await f.chat.addFollowup(assistant.id, randomUUID(), '明天去面试，回来告诉你结果', () => undefined, start);
  expect(addition.companionSource).toBeUndefined();
  expect(f.repo.read('unfinishedTopics')).toHaveLength(2);
  await f.post('面试取消了', 'qq', saturday);
  expect(await f.claim()).toBe('我周六打完球');
  expect(await f.claim()).toBeNull();
});

it.each(['deleted', 'corrected'] as const)('honors a %s memory source and refuses to revive it from its chat', async kind => {
  const f = await fixture();
  const source = await f.post(pledge);
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  await f.repo.transaction(state => {
    state.memoryTombstones.push({ id: randomUUID(), memoryId: randomUUID(), textDigest: sha(source.content),
      sourceEventIds: [sha(`chat:${source.sessionId}:${source.id}`)], scope: { kind: 'global' },
      identityKey: null, kind, deletedAt: saturday.toISOString() });
  });
  expect(await f.claim()).toBeNull();
});

it('does not capture from a disabled memory setting, a bound Telegram promise, or a restricted historical source', async () => {
  const f = await fixture();
  await f.repo.transaction(state => { state.autoMemory.enabled = false; });
  await f.post(pledge);
  expect(f.repo.read('unfinishedTopics')).toBeUndefined();
  await f.repo.transaction(state => { state.autoMemory.enabled = true; });
  await f.post(pledge, 'telegram');
  expect(f.repo.read('unfinishedTopics')).toBeUndefined();
  const source = await f.post(pledge, 'wechat');
  await f.repo.transaction(state => {
    state.chatMessages.find(m => m.id === source.id)!.contextTrace!.knowledgePolicyToken = 'a'.repeat(64);
  });
  expect(await f.claim()).toBeNull();
});
