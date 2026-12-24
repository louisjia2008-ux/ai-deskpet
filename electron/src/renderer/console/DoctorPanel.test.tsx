import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AttentionAPI } from '../../shared/attention';
import { doctorStateSchema, type DoctorStatus } from '../../shared/doctor';
import { DoctorPanel } from './DoctorPanel';

const at = '2026-11-17T07:00:00.000Z';
const status = (manualSelfTestsToday = 0): DoctorStatus => ({
  ...doctorStateSchema.parse({ enabled: true, autoRepair: true, repairs: [], cases: [], session: null, alerts: { day: '', count: 0 } }),
  lastCheckAt: at, open: 0, alertsToday: 0, dailyLimit: 6, selfTestPassRate: 1, manualSelfTestsToday, runbooks: {},
  diagnosis: { at, source: 'local', text: '当前采样正常，可以继续使用。' },
  selfTests: [{ at, source: 'auto', status: 'passed', code: null, durationMs: 100,
    stages: { lock: true, open: true, title: true, paste: true, click: true, ocrReceipt: false, dbReceipt: true } }],
});

it('shows the diagnosis, database stage and pass rate, invoking only the manual self-test button', async () => {
  const manual = vi.fn(async () => status(5));
  const api: AttentionAPI = { snapshot: vi.fn(), acknowledge: vi.fn(), doctor: async () => status(), testDoctorWeChat: manual };
  render(<DoctorPanel api={api} locale="zh-CN" />);
  expect(await screen.findByText('当前采样正常，可以继续使用。')).toBeInTheDocument();
  expect(screen.getByText('14 天通过率：100%')).toBeInTheDocument();
  expect(screen.getByText('微信记录里的确认：✓')).toBeInTheDocument();
  const button = screen.getByRole('button', { name: '现在测一次微信发送' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(manual).toHaveBeenCalledOnce());
  await waitFor(() => expect(button).toBeDisabled());
});

it('labels unverified outcomes as closed without claiming recovery', async () => {
  const cases = ['qq.uncertain', 'qq.resolvedUnknown', 'diary.timeout'].map(code => ({
    key: code, feature: code.split('.')[0]!, code, detail: '1', event: code === 'qq.resolvedUnknown', severity: 'warning' as const,
    openedAt: at, lastSeenAt: at, resolvedAt: at, seen: 2, reported: 'desktop' as const, reportedAt: at, recoveryReported: false,
  }));
  const api: AttentionAPI = { snapshot: vi.fn(), acknowledge: vi.fn(), doctor: async () => ({ ...status(), cases }) };
  render(<DoctorPanel api={api} locale="zh-CN" />);
  await screen.findByText('qq.uncertain');
  expect(screen.getAllByText('已关闭')).toHaveLength(3);
  expect(screen.queryByText(/已恢复|恢复于/u)).not.toBeInTheDocument();
  expect(screen.getByText(/1 条.*仍无法确认.*不会自动重发/u)).toBeVisible();
});

it('shows a Moments failure stage and the retained screenshot as a local path', async () => {
  const path = '/synthetic/listener/moments-failures/20261121T123456123456Z-paste.png';
  const api: AttentionAPI = { snapshot: vi.fn(), acknowledge: vi.fn(), doctor: async () => ({ ...status(),
    open: 1, momentFailureScreenshot: path, cases: [{ key: 'wechat-moments:wechat.momentWindowError:paste', feature: 'wechat-moments',
      code: 'wechat.momentWindowError', detail: 'paste', event: false, severity: 'warning', openedAt: at, lastSeenAt: at,
      resolvedAt: null, seen: 1, reported: null, reportedAt: null, recoveryReported: false }],
  }) };
  render(<DoctorPanel api={api} locale="zh-CN" />);
  expect(await screen.findByText('朋友圈：卡在「填文字」（paste）。')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '有失败截图可以排查' })).toBeInTheDocument();
  expect(screen.getByText(path)).toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});
