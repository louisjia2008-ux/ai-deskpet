import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DailyBackupStatus } from '../../shared/daily-backup';
import { DailyBackupSettings } from './DailyBackupSettings';

afterEach(cleanup);
const status = (patch: Partial<DailyBackupStatus> = {}): DailyBackupStatus => ({ enabled: true, folder: '/Volumes/Fixture/桌宠每日备份', sameDisk: false, running: false, lastSuccessAt: '2026-12-29T01:00:00.000Z',
  lastFailureAt: null, errorCode: null, copies: 2, bytes: 700 * 1024 ** 2, ...patch });
const setup = (first: DailyBackupStatus) => {
  const api = { status: vi.fn(async () => first), choose: vi.fn(async (): Promise<DailyBackupStatus | null> => status({ lastSuccessAt: null, copies: 0, bytes: 0 })), setEnabled: vi.fn(async (enabled: boolean) => status({ enabled })),
    runNow: vi.fn(async () => status()), code: vi.fn(async () => 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF') };
  render(<DailyBackupSettings api={api} locale="zh-CN" />);
  return api;
};
it('sets everything up from one choice, makes the first copy at once, and shows the recovery code', async () => {
  const api = setup(status({ enabled: false, folder: null, lastSuccessAt: null, copies: 0, bytes: 0 }));
  fireEvent.click(await screen.findByRole('button', { name: '选择备份位置' }));
  expect(await screen.findByText('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF')).toBeVisible();
  expect(await screen.findByText(/留着 2 份，共 700 MB/u)).toBeVisible();
  expect(api.runNow).toHaveBeenCalledOnce();
});
it('changes nothing when the owner closes the folder picker', async () => {
  const api = setup(status({ enabled: false, folder: null, lastSuccessAt: null })); api.choose.mockResolvedValueOnce(null);
  fireEvent.click(await screen.findByRole('button', { name: '选择备份位置' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '选择备份位置' })).toBeEnabled());
  expect(api.runNow).not.toHaveBeenCalled(); expect(api.code).not.toHaveBeenCalled();
});
it('explains a missing disk and a copy on the same disk, and shows the code only when asked', async () => {
  const api = setup(status({ errorCode: 'backup.folderMissing', sameDisk: true }));
  expect(await screen.findByRole('alert')).toHaveTextContent('请接上外接硬盘');
  expect(screen.getByText(/在同一块硬盘上/u)).toBeVisible(); expect(api.code).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '查看恢复码' }));
  expect(await screen.findByText(/^AAAAA-/u)).toBeVisible();
});
