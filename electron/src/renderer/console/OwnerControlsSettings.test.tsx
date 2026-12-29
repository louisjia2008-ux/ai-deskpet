import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { OwnerControlsAPI, OwnerControlsView } from '../../shared/owner-controls';
import { OwnerControlsSettings } from './OwnerControlsSettings';

afterEach(cleanup);
const change = { id: 'a', name: '安静时间', before: '22:00-08:00', after: '23:00-08:00', at: '2026-12-29T12:00:00.000Z', undone: false };
const setup = () => {
  let view: OwnerControlsView = { summary: { enabled: true, time: '21:30' }, askBeforeWeb: false, changes: [change] };
  const api: OwnerControlsAPI = { get: vi.fn(async () => view), keepTrial: vi.fn(), getGuestsPaused: vi.fn(async () => false), setGuestsPaused: vi.fn(async paused => paused), onSettingsRequested: () => () => undefined,
    set: vi.fn(async ({ setting, value }) => (view = setting === 'ask-before-web' ? { ...view, askBeforeWeb: value === 'on' } : { ...view, summary: value === 'off' ? { ...view.summary, enabled: false } : { enabled: true, time: value } })),
    undo: vi.fn(async () => { view = { ...view, changes: [{ ...change, undone: true }] }; return { text: '已撤销：「安静时间」改回22:00-08:00。', view }; }) };
  render(<OwnerControlsSettings api={api} locale="zh-CN" />);
  return api;
};

it('lists what was changed by chat and undoes it in one click', async () => {
  const api = setup();
  expect(await screen.findByText('22:00-08:00 → 23:00-08:00')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '撤销 安静时间' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('改回22:00-08:00'));
  expect(api.undo).toHaveBeenCalledExactlyOnceWith('a'); expect(screen.queryByRole('button', { name: '撤销 安静时间' })).toBeNull();
});

it('switches the summary and the web question', async () => {
  const api = setup();
  fireEvent.click(await screen.findByLabelText('查资料前先问我'));
  await waitFor(() => expect(api.set).toHaveBeenCalledWith({ setting: 'ask-before-web', value: 'on' }));
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('每日小结').disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('小结时间'), { target: { value: '20:15' } });
  await waitFor(() => expect(api.set).toHaveBeenCalledWith({ setting: 'daily-summary', value: '20:15' }));
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('每日小结').disabled).toBe(false));
  fireEvent.click(screen.getByLabelText('每日小结'));
  await waitFor(() => expect(api.set).toHaveBeenCalledWith({ setting: 'daily-summary', value: 'off' }));
});
