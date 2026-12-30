import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatApprovalRequest } from '../../shared/contracts';
import { ApprovalPreview, approvalRows } from './ApprovalPreview';

afterEach(cleanup);

const ask = (toolId: string, input: object, inputTruncated = false) => ({ toolId, inputPreview: JSON.stringify(input, null, 2), inputTruncated });

describe('what an approval says in plain words', () => {
  it('spells out an event, including the hour that is assumed', () => {
    expect(approvalRows(ask('calendar.add', { title: '组会', start: '2026-12-30T15:00', location: 'A101', alertMinutes: 10 }), true)).toEqual([
      ['事项', '组会'], ['时间', '12月30日周三 15:00 开始，留一小时'], ['地点', 'A101'], ['提醒', '提前 10 分钟']]);
    expect(approvalRows(ask('calendar.add', { title: '组会', start: '2026-12-30T15:00', end: '2026-12-30T16:30' }), true)![1]).toEqual(['时间', '12月30日周三 15:00–16:30']);
    expect(approvalRows(ask('calendar.add', { title: '放假', start: '2026-12-30' }), true)![1]).toEqual(['时间', '12月30日周三 全天']);
    expect(approvalRows(ask('calendar.add', { title: '放假', start: '2026-12-30', end: '2027-01-02', notes: '回家' }), true)).toEqual([
      ['事项', '放假'], ['时间', '12月30日周三 – 1月2日周六'], ['备注', '回家']]);
  });
  it('names the real site next to the full address', () => {
    expect(approvalRows(ask('browser.open', { url: 'https://bank.example.evil.test/login?to=bank.example' }), false)).toEqual([
      ['Site', 'bank.example.evil.test'], ['Address', 'https://bank.example.evil.test/login?to=bank.example']]);
  });
  it('falls back to the exact parameters for anything it would not show in full', () => {
    expect(approvalRows(ask('calendar.add', { title: 'x', start: '2026-12-30', repeat: 'daily' }), true)).toBeNull();
    expect(approvalRows(ask('calendar.add', { title: 'x', start: 'soon' }), true)).toBeNull();
    expect(approvalRows(ask('browser.open', { url: 'https://a.test/' }, true), true)).toBeNull();
    expect(approvalRows(ask('browser.work', { url: 'https://a.test/', task: '约周六下午' }), true)).toEqual([['网站', 'a.test'], ['网址', 'https://a.test/'], ['要做的事', '约周六下午']]);
    expect(approvalRows(ask('browser.work', { url: 'https://a.test/', task: '约周六下午', extra: 1 }), true)).toBeNull();
    expect(approvalRows(ask('files.write', { path: 'a' }), true)).toBeNull();
  });
});

it('reads a settings question as a sentence, and shows anything unexpected as it is', () => {
  const show = (toolId: string, input: unknown): void => { cleanup(); render(<ApprovalPreview approval={{ toolId, inputPreview: JSON.stringify(input), inputTruncated: false } as ChatApprovalRequest} label="参数" zh />); };
  show('settings.change', '要把「自动记忆」从开改成关吗？'); expect(screen.getByText('要把「自动记忆」从开改成关吗？').tagName).toBe('P');
  show('settings.change', { setting: 'x' }); expect(screen.getByText('参数')).toBeTruthy();
  show('shell.run', '要把「自动记忆」从开改成关吗？'); expect(screen.getByText('参数')).toBeTruthy();
});
