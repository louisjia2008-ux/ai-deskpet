import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompanionRecentAPI, CompanionRecentStatus } from '../../shared/companion-recent';
import { CompanionRecentPanel } from './CompanionRecentPanel';

afterEach(cleanup);

it('offers model-written summaries as a separate switch, off by default, and says what it does', async () => {
  let status: CompanionRecentStatus = { text: '', updatedAt: null, localOnly: false, containsLocal: false, modelSummary: false };
  const api = {
    status: vi.fn(async () => status),
    onChanged: () => () => undefined,
    clear: vi.fn(async () => status),
    setLocalOnly: vi.fn(async () => status),
    setModelSummary: vi.fn(async (enabled: boolean) => { status = { ...status, modelSummary: enabled }; return status; }),
  } satisfies CompanionRecentAPI;
  render(<CompanionRecentPanel api={api} locale="zh-CN" />);
  const toggle = await screen.findByRole('checkbox', { name: '用模型写摘要' });
  expect(toggle).not.toBeChecked();
  expect(toggle).toHaveAccessibleDescription(/在后台用你选的模型.*关闭时只摘录你说过的原话片段，不调用模型/u);
  fireEvent.click(toggle);
  await waitFor(() => expect(api.setModelSummary).toHaveBeenCalledWith(true));
  expect(await screen.findByRole('checkbox', { name: '用模型写摘要' })).toBeChecked();
});
