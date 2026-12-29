// @vitest-environment node
import { expect, it } from 'vitest';
import { collectDailySummary, dailySummaryText, emptySummary, summaryTiming } from './daily-summary';
import type { DailySummaryInput } from './daily-summary';

const now = Date.parse('2026-12-29T13:40:00.000Z'), timezone = 'Asia/Shanghai', today = '2026-12-29T05:00:00.000Z', yesterday = '2026-12-28T05:00:00.000Z';
const base = (): DailySummaryInput => ({ now, timezone, schedules: [], runs: [], research: [], reminders: [], messages: [], changes: [], trials: {}, faults: [], leavesDevice: true, privateSessions: new Set() });
const schedule = (id: string, title: string, sessionId = 'open') => ({ id, title, sessionId, cancelledAt: null }) as unknown as DailySummaryInput['schedules'][number];
const run = (scheduleId: string, status: string, finishedAt = today) => ({ scheduleId, status, finishedAt, createdAt: finishedAt }) as unknown as DailySummaryInput['runs'][number];

it('says nothing on a day without news', () => {
  const summary = collectDailySummary({ ...base(), schedules: [schedule('a', '天气')], runs: [run('a', 'succeeded', yesterday), run('a', 'cancelled')] }, true);
  expect(emptySummary(summary)).toBe(true); expect(dailySummaryText(summary, true)).toContain('没有替你做过什么');
});

it('counts what was done, what failed and what waits, from records only', () => {
  const summary = collectDailySummary({ ...base(), schedules: [schedule('a', '早间新闻'), schedule('b', '周报')], trials: { b: { shown: 1, shownAt: today } },
    runs: [run('a', 'succeeded'), run('a', 'succeeded'), run('b', 'failed'), run('gone', 'succeeded')],
    reminders: [{ label: '喝水', dueAt: Date.parse(today), state: 'sent' }, { label: '明天的', dueAt: now + 86_400_000, state: 'active' }],
    messages: [{ createdAt: today, sessionId: 'open', calendarReceipts: [{ title: '牙医', undone: false }, { title: '撤掉的', undone: true }] }] as unknown as DailySummaryInput['messages'],
    changes: [{ undone: false, at: today }, { undone: true, at: today }] as unknown as DailySummaryInput['changes'], faults: ['朋友圈有问题还没解决'] }, true);
  expect(dailySummaryText(summary, true)).toBe('今天的小结\n做完 5 件：早间新闻（2 次）、已删除的任务、加日程 牙医、提醒 喝水、改了 1 项设置\n没做成 2 件：周报、朋友圈有问题还没解决\n等你决定：「周报」要不要以后直接做');
});

it('names private work only on this Mac', () => {
  const input = { ...base(), privateSessions: new Set(['secret']), schedules: [schedule('a', '体检结果', 'secret')], runs: [run('a', 'succeeded')], trials: { a: { shown: 1, shownAt: today } },
    research: [{ status: 'completed', updatedAt: today, binding: { destination: 'local' }, input: { goal: '看病的事' } }] as unknown as DailySummaryInput['research'],
    messages: [{ createdAt: today, sessionId: 'secret', calendarReceipts: [{ title: '复查', undone: false }] }] as unknown as DailySummaryInput['messages'] };
  const sent = dailySummaryText(collectDailySummary(input, true), true);
  for (const word of ['体检', '看病', '复查']) expect(sent).not.toContain(word);
  expect(sent).toContain('一件私密的事');
  expect(dailySummaryText(collectDailySummary({ ...input, leavesDevice: false }, true), true)).toContain('体检结果');
});

it('is due from its time until the quiet hours begin', () => {
  const at = (clock: string, time = '21:30', quietStart = '22:00') => summaryTiming({ now: Date.parse(`2026-12-29T${clock}:00.000+08:00`), timezone, time, quietStart });
  expect([at('21:29'), at('21:30'), at('21:59'), at('22:00')]).toEqual(['early', 'due', 'due', 'late']);
  expect(at('23:40', '23:30', '23:00')).toBe('due');
});
