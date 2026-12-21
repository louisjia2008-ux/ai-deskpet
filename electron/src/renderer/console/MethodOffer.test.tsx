import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { MethodDraft, MethodProposal } from '../../shared/method-proposals';
import { MethodOffer } from './MethodOffer';

afterEach(cleanup);
const offer: MethodProposal = { id: '00000000-0000-4000-8000-000000000001', sessionId: '00000000-0000-4000-8000-000000000002', assistantMessageId: '00000000-0000-4000-8000-000000000003',
  taskId: '00000000-0000-4000-8000-000000000004', skillId: null, reason: 'multi-step', goal: '整理财报', status: 'pending', createdAt: '2026-12-09T00:00:00.000Z', decidedAt: null, savedSkillId: null };
const setup = (draft: MethodDraft) => {
  const api = { draftMethod: vi.fn(async () => draft), dismissMethod: vi.fn(async () => undefined) };
  const extensions = { saveMethod: vi.fn(async () => ({ skills: [], servers: [] })) };
  render(<MethodOffer offer={offer} api={api} extensions={extensions} locale="zh-CN" />);
  return { api, extensions };
};

test('asks first, drafts only after the owner agrees, and saves the edited text enabled for cloud models', async () => {
  const { api, extensions } = setup({ name: '财报要点', text: '# 财报要点\n## 步骤\n1. 读年报', source: 'model', cloudAllowed: true });
  expect(screen.getByText(/要我把这次的做法记下来吗/)).toBeVisible();
  expect(api.draftMethod).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '记下来' }));
  const body = await screen.findByRole('textbox', { name: '做法' });
  fireEvent.change(body, { target: { value: '# 财报要点\n## 步骤\n1. 先看现金流量表' } });
  expect(screen.getByRole('checkbox')).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(extensions.saveMethod).toHaveBeenCalledWith({ name: '财报要点', text: '# 财报要点\n## 步骤\n1. 先看现金流量表', proposalId: offer.id,
    enable: true, cloud: true, sourceTaskId: offer.taskId }));
  expect(await screen.findByText('记好了：财报要点')).toBeVisible();
});

test('keeps a method from a private conversation for local models, and lets the owner decline', async () => {
  const { api, extensions } = setup({ name: '提纲', text: '# 提纲\n## 步骤\n1. x', source: 'template', cloudAllowed: false });
  fireEvent.click(screen.getByRole('button', { name: '记下来' }));
  expect(await screen.findByText(/没能自动整理好/)).toBeVisible();
  expect(screen.getByText(/只给本机模型用/)).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '不用了' }));
  await waitFor(() => expect(api.dismissMethod).toHaveBeenCalledWith(offer.id));
  expect(extensions.saveMethod).not.toHaveBeenCalled();
});
