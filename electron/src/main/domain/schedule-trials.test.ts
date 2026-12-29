// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatCronSchedule } from '../../shared/chat-cron';
import { OwnerControls } from '../owner-controls';
import { WECHAT_ASSISTANT_REPLY_LIMIT, wechatScheduledReplyText } from '../channels/wechat/wechat-assistant';
import { ScheduleTrials, splitTrialNote, TRIAL_RESULTS } from './schedule-trials';

let root = '', controls: OwnerControls;
const task = (id: string, title: string, writes: boolean, sessionId = 'session-a'): ChatCronSchedule => ({ id, title, sessionId, cancelledAt: null,
  allowedCapabilities: writes ? ['web.search', 'workspace.write'] : ['web.search'] } as unknown as ChatCronSchedule);
const report = task('11111111-1111-4111-8111-111111111111', '周报', true), news = task('22222222-2222-4222-8222-222222222222', '早间新闻', false, 'session-b');
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'trials-')); controls = new OwnerControls(join(root, 'c.json')); await controls.initialize(); });
afterEach(() => rm(root, { recursive: true, force: true }));

it('keeps a new task from saving files until the owner says so', async () => {
  const trials = new ScheduleTrials(controls, () => [report, news], vi.fn());
  expect(trials.allowed(report)).toContain('workspace.write');
  await trials.begin(report);
  expect(trials.allowed(report)).toEqual(['web.search']);
  expect(trials.prompt(report)).toContain('trial run'); expect(trials.note(report, true)).toContain('以后直接做');
  expect(await trials.answer(true, '', 'session-a', true)).toBeNull();
  for (let index = 0; index < TRIAL_RESULTS + 2; index++) await trials.shown(report);
  expect(trials.active(report)).toBe(true);
  expect(await trials.answer(true, '', 'session-a', true)).toBe('好，「周报」以后直接做。');
  expect(trials.allowed(report)).toContain('workspace.write'); expect(trials.note(report, true)).toBeNull();
});

it('lets a task that only reports run by itself after a few results, and says so once', async () => {
  const trials = new ScheduleTrials(controls, () => [news], vi.fn());
  await trials.begin(news);
  expect(trials.note(news, true)).toContain('第一次结果'); expect(trials.prompt(news)).toBe('');
  for (let index = 0; index < TRIAL_RESULTS; index++) { expect(trials.active(news)).toBe(true); await trials.shown(news); expect(trials.note(news, true)).toBeNull(); }
  expect(trials.active(news)).toBe(false);
});

it('says where to answer when the result also goes to a place that may not decide', async () => {
  const trials = new ScheduleTrials(controls, () => [report], vi.fn()), away = { ...report, qqDelivery: { bindingId: 'b', revision: 1 } } as unknown as ChatCronSchedule;
  await trials.begin(report);
  expect(trials.note(report, true)).not.toContain('在桌面或微信里'); expect(trials.note(away, true)).toContain('满意就在桌面或微信里说「以后直接做」');
  expect(splitTrialNote(`结果\n\n${trials.note(away, false)}`).result).toBe('结果');
});

it('stops the task the owner names and never guesses between two', async () => {
  const cancel = vi.fn(async () => undefined), trials = new ScheduleTrials(controls, () => [report, news], cancel);
  await trials.begin(report); await trials.begin(news); await trials.shown(report); await trials.shown(news);
  const asked = await trials.answer(false, '', null, true);
  expect(asked).toContain('「周报」'); expect(asked).toContain('「早间新闻」'); expect(cancel).not.toHaveBeenCalled();
  expect(await trials.answer(false, '音乐', null, true)).toBeNull();
  expect(await trials.answer(false, '新闻', null, true)).toBe('已停掉「早间新闻」。');
  expect(cancel).toHaveBeenCalledExactlyOnceWith(news); expect(trials.active(news)).toBe(false); expect(trials.active(report)).toBe(true);
});

it('leaves QQ tasks, which were already confirmed with a code, and old answers alone', async () => {
  let now = Date.now();
  const trials = new ScheduleTrials(controls, () => [report], vi.fn(), () => now);
  await trials.begin({ ...report, channel: { kind: 'qq' } } as unknown as ChatCronSchedule);
  expect(trials.active(report)).toBe(false);
  await trials.begin(report); await trials.shown(report); now += 4 * 86_400_000;
  expect(await trials.answer(true, '', null, true)).toBeNull();
});

it('keeps the note under a result too long for one WeChat message', async () => {
  const trials = new ScheduleTrials(controls, () => [report, news], vi.fn());
  await trials.begin(report); await trials.begin(news);
  for (const zh of [true, false]) for (const task of [report, news]) {
    const note = trials.note(task, zh)!, content = `${'一段很长的结果。'.repeat(400)}\n\n${note}`;
    expect(splitTrialNote(content).note).toBe(note);
    const sent = wechatScheduledReplyText(content, zh ? 'zh-CN' : 'en');
    expect(sent.endsWith(note)).toBe(true);
    expect([...sent].length).toBeLessThanOrEqual(WECHAT_ASSISTANT_REPLY_LIMIT);
  }
  expect(splitTrialNote('结果（试做，不错）').note).toBeNull();
});
