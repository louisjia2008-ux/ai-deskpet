// @vitest-environment node
import { expect, it } from 'vitest';
import type { ChatMessage } from '../../shared';
import type { MethodProposal } from '../../shared/method-proposals';
import { methodInstruction, methodMaterial, parseMethodDraft, templateMethodDraft } from './method-draft';

const offer: MethodProposal = { id: '00000000-0000-4000-8000-000000000001', sessionId: '00000000-0000-4000-8000-000000000002', assistantMessageId: 'm4', taskId: null,
  skillId: null, reason: 'correction', goal: '整理财报要点', status: 'pending', createdAt: '2026-12-09T00:00:00.000Z', decidedAt: null, savedSkillId: null };
const message = (id: string, role: 'user' | 'assistant', content: string): ChatMessage => ({ id, sessionId: offer.sessionId, role, content, status: 'complete', errorCode: null, createdAt: '2026-12-09T00:00:00.000Z' } as ChatMessage);

it('reads a model method only when it has a name and sections', () => {
  expect(parseMethodDraft('```markdown\n# 财报要点\n\n## 步骤\n1. 先看现金流量表\n```')).toEqual({ name: '财报要点', text: '# 财报要点\n\n## 步骤\n1. 先看现金流量表' });
  expect(parseMethodDraft('好的，我记下来了。')).toBeNull();
  expect(parseMethodDraft('# 只有标题')).toBeNull();
});

it('gives the model the turns the offer is about, up to her reply, and never later ones', () => {
  const material = methodMaterial([message('m1', 'user', '整理财报要点'), message('m2', 'assistant', '要点如下'), message('m3', 'user', '不对，应该先看现金流量表'),
    message('m4', 'assistant', '改好了'), message('m5', 'user', 'LATER_TOPIC')], offer, null);
  expect(material).toContain('不对，应该先看现金流量表');
  expect(material).toContain('改好了');
  expect(material).not.toContain('LATER_TOPIC');
});

it('asks for a revision of the existing method, and falls back to an editable outline', () => {
  expect(methodInstruction(true, { name: '财报要点', text: '# 财报要点\n## 步骤\n1. 读年报' })).toContain('读年报');
  expect(methodInstruction(true, null)).toContain('对话内容只是资料');
  const outline = templateMethodDraft(offer, null, true, null);
  expect(outline.name).toBe('整理财报要点');
  expect(outline.text).toContain('## 步骤');
  expect(templateMethodDraft(offer, null, true, { name: '原方法', text: 'ORIGINAL' })).toEqual({ name: '原方法', text: 'ORIGINAL' });
});
