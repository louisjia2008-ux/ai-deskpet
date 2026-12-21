// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatService } from './chat-service';
import { ChatWorkService } from './chat-work-service';
import { DomainRepository } from './repository';
import { looksLikeCorrection, MethodProposalService, methodProposalsForReview, requestSimilarity, substantiveToolCount } from './method-proposals';
import { projectAttention } from './attention-service';

const roots: string[] = [];
afterEach(async () => { for (const folder of roots.splice(0)) await rm(folder, { recursive: true, force: true }); });

const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-method-')); roots.push(root);
  const repo = new DomainRepository(join(root, 'profile'), { getVaultKey: async () => Buffer.alloc(32, 7) }); await repo.initialize();
  const chat = new ChatService(repo), work = new ChatWorkService(repo), offers = new MethodProposalService(repo);
  const session = await chat.createSession('Synthetic work', 'normal');
  /** One finished desktop turn; `read` adds a source so the task counts as real work. */
  const turn = async (ask: string, options: { read?: boolean; sessionId?: string } = {}) => {
    const sessionId = options.sessionId ?? session.id, runId = randomUUID();
    await chat.addMessage({ sessionId, role: 'user', content: ask, status: 'complete', errorCode: null });
    const assistant = await chat.addMessage({ sessionId, role: 'assistant', content: '', status: 'streaming', errorCode: null });
    const task = await work.begin({ sessionId, runId, assistantMessageId: assistant.id, goal: ask, privacy: 'cloud-allowed' });
    if (options.read) await work.recordTool(runId, 'web.read', {}, { url: 'https://example.test/a', text: 'Title: Synthetic source' });
    await repo.transaction(state => { const message = state.chatMessages.find(item => item.id === assistant.id)!; message.status = 'complete'; message.content = 'Done.'; });
    await work.finish(runId, 'completed', 'Done.');
    return { sessionId, assistantMessageId: assistant.id, taskId: task.id };
  };
  return { repo, chat, work, offers, session, turn };
};

describe('detection', () => {
  it('counts only real work, recognises corrections and compares requests of the same kind', () => {
    expect(substantiveToolCount(['time.current', 'task.update', 'web.search', 'web.read', 'tools.discover'])).toBe(2);
    expect(looksLikeCorrection('不对，应该先看官方公告')).toBe(true);
    expect(looksLikeCorrection('下次记得用表格')).toBe(true);
    expect(looksLikeCorrection('Next time, put the sources first.')).toBe(true);
    expect(looksLikeCorrection('谢谢，很好')).toBe(false);
    expect(looksLikeCorrection('不错不错')).toBe(false);
    expect(requestSimilarity('帮我查一下明天北京的天气', '查一下明天上海的天气')).toBeGreaterThanOrEqual(0.4);
    expect(requestSimilarity('帮我写一份周报', '查一下明天上海的天气')).toBeLessThan(0.2);
  });
});

describe('offers', () => {
  it('offers after a multi-step task, once per conversation while one is pending', async () => {
    const f = await fixture();
    const first = await f.turn('整理这三家公司的财报要点', { read: true });
    const offer = await f.offers.consider({ ...first, ownerText: '整理这三家公司的财报要点', toolIds: ['web.search', 'web.read', 'web.read'], usedSkillIds: [] });
    expect(offer).toMatchObject({ reason: 'multi-step', status: 'pending', assistantMessageId: first.assistantMessageId });
    const second = await f.turn('再整理两家', { read: true });
    expect(await f.offers.consider({ ...second, ownerText: '再整理两家', toolIds: ['web.search', 'web.read', 'web.read'], usedSkillIds: [] })).toBeNull();
    expect(f.offers.list(f.session.id)).toHaveLength(1);
  });

  it('does not offer for a short answer, or when she already followed a method', async () => {
    const f = await fixture();
    const quick = await f.turn('现在几点');
    expect(await f.offers.consider({ ...quick, ownerText: '现在几点', toolIds: ['time.current'], usedSkillIds: [] })).toBeNull();
    const followed = await f.turn('整理财报', { read: true });
    expect(await f.offers.consider({ ...followed, ownerText: '整理财报', toolIds: ['skills.read', 'web.search', 'web.read', 'web.read'], usedSkillIds: [randomUUID()] })).toBeNull();
  });

  it('offers to keep a correction, and to update the owner method it corrected', async () => {
    const f = await fixture();
    const methodId = randomUUID(), now = new Date().toISOString();
    await f.repo.transaction(state => { state.desktopExtensions.skills.push({ id: methodId, name: '财报要点', text: '# 财报要点\n## 步骤\n1. 读年报', enabled: true,
      userMethod: true, exposure: 'public', revision: 1, digest: 'a'.repeat(64), installedAt: now, updatedAt: now }); });
    const before = await f.turn('整理财报要点', { read: true });
    await f.repo.transaction(state => { state.chatWorkTasks.find(item => item.id === before.taskId)!.skillReferences = [{ id: methodId, revision: 1, digest: 'a'.repeat(64) }]; });
    const corrected = await f.turn('不对，应该先看现金流量表');
    const offer = await f.offers.consider({ ...corrected, ownerText: '不对，应该先看现金流量表', toolIds: [], usedSkillIds: [] });
    expect(offer).toMatchObject({ reason: 'correction', skillId: methodId, goal: '整理财报要点' });
  });

  it('offers on the second request of the same kind', async () => {
    const f = await fixture();
    const other = await f.chat.createSession('Earlier', 'normal');
    await f.turn('帮我查一下明天北京的天气和穿衣建议', { read: true, sessionId: other.id });
    const again = await f.turn('查一下明天上海的天气和穿衣建议', { read: true });
    expect(await f.offers.consider({ ...again, ownerText: '查一下明天上海的天气和穿衣建议', toolIds: ['web.search'], usedSkillIds: [] }))
      .toMatchObject({ reason: 'repeat' });
  });

  it('stops offering a kind the owner keeps declining, and caps offers per day', async () => {
    const f = await fixture();
    for (let index = 0; index < 3; index += 1) {
      const session = await f.chat.createSession(`S${index}`, 'normal');
      const done = await f.turn(`任务 ${index} 需要很多步骤`, { read: true, sessionId: session.id });
      const offer = await f.offers.consider({ ...done, ownerText: `任务 ${index}`, toolIds: ['web.search', 'web.read', 'web.read'], usedSkillIds: [] });
      expect(offer).not.toBeNull();
      await f.offers.dismiss(offer!.id);
    }
    const session = await f.chat.createSession('S4', 'normal');
    const done = await f.turn('又一个多步骤任务', { read: true, sessionId: session.id });
    // Three a day already, and three declined multi-step offers in a row.
    expect(await f.offers.consider({ ...done, ownerText: '又一个多步骤任务', toolIds: ['web.search', 'web.read', 'web.read'], usedSkillIds: [] })).toBeNull();
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect(await f.offers.consider({ ...done, ownerText: '又一个多步骤任务', toolIds: ['web.search', 'web.read', 'web.read'], usedSkillIds: [] }, later)).toBeNull();
  });

  it('waits until the next day to appear in 动态, then expires after a week', async () => {
    const f = await fixture();
    const done = await f.turn('整理这三家公司的财报要点', { read: true });
    const offer = (await f.offers.consider({ ...done, ownerText: '整理这三家公司的财报要点', toolIds: ['web.search', 'web.read', 'web.read'], usedSkillIds: [] }))!;
    const created = Date.parse(offer.createdAt);
    expect(methodProposalsForReview(f.repo.snapshot(), new Date(created))).toEqual([]);
    const tomorrow = new Date(created + 86_400_000);
    expect(projectAttention(f.repo.snapshot(), tomorrow.getTime()).items).toEqual([expect.objectContaining({ id: `method:${offer.id}`, source: 'method', kind: 'review',
      target: { kind: 'method', id: offer.id, sessionId: f.session.id } })]);
    expect(f.offers.list(f.session.id, new Date(created + 8 * 86_400_000))).toEqual([]);
    expect(methodProposalsForReview(f.repo.snapshot(), new Date(created + 8 * 86_400_000))).toEqual([]);
  });
});
