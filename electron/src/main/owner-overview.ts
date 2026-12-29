import type { DoctorCase } from '../shared/doctor';
import { DOCTOR_FEATURES } from '../shared/doctor';
import { localDay } from '../shared/character';
import type { UsageEvent } from '../shared/automation';
import type { PersistentState } from './domain/schemas';
import { collectDailySummary } from './domain/daily-summary';
import type { DailySummary } from './domain/daily-summary';
import type { OwnerControlsState } from './owner-controls';

type OverviewState = Pick<PersistentState, 'chatCronSchedules' | 'chatCronRuns' | 'researchTasks' | 'timers' | 'wechatOwnerCommands' | 'chatMessages' | 'chatSessions'>;

const clock = (at: string, timezone: string, zh: boolean): string => new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { timeZone: timezone, month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));
const short = (text: string, limit = 24): string => { const line = text.replace(/[\p{C}\p{Z}]+/gu, ' ').trim(); return [...line].length > limit ? [...line].slice(0, limit - 1).join('') + '…' : line; };

/** Problems that last. A single dropped message or restart is over by the time anyone reads this. */
export const openFaults = (cases: readonly DoctorCase[], zh: boolean): string[] => [...new Set(cases.filter(item => item.resolvedAt === null && !item.event)
  .map(item => zh ? `${DOCTOR_FEATURES[item.feature] ?? item.feature}有问题还没解决` : `${item.feature} has an unsolved problem`))];

export const privateSessions = (state: Pick<PersistentState, 'chatSessions'>): Set<string> =>
  new Set(state.chatSessions.filter(item => item.historyPrivacy === 'local-only').map(item => item.id));

export function summarizeDay(state: OverviewState, controls: Readonly<OwnerControlsState>, input: { now: number; timezone: string; faults: string[]; leavesDevice: boolean; zh: boolean }): DailySummary {
  return collectDailySummary({
    now: input.now, timezone: input.timezone, faults: input.faults, leavesDevice: input.leavesDevice,
    schedules: state.chatCronSchedules, runs: state.chatCronRuns, research: state.researchTasks,
    reminders: [
      ...state.timers.filter(item => item.status === 'completed' && item.completedAt && item.wechat?.outcome !== 'failed')
        .map(item => ({ label: item.label || (input.zh ? '计时器' : 'timer'), dueAt: Date.parse(item.completedAt!), state: 'sent' })),
      ...state.wechatOwnerCommands.reminders.filter(item => item.recurrence === null),
    ],
    messages: state.chatMessages, privateSessions: privateSessions(state), changes: controls.changes, trials: controls.trials,
  }, input.zh);
}

export function taskLines(state: OverviewState, controls: Readonly<OwnerControlsState>, input: { timezone: string; leavesDevice: boolean; wechatTasks: string[]; zh: boolean }): string[] {
  const { zh, timezone, leavesDevice } = input, hidden = privateSessions(state), secret = zh ? '一件私密的事' : 'a private task';
  const running = state.researchTasks.filter(item => item.status === 'running' || item.status === 'queued')
    .map(item => (zh ? item.status === 'running' ? '正在做：' : '排队中：' : `${item.status}: `) + (leavesDevice && item.binding.destination === 'local' ? secret : short(item.input.goal)));
  const recurring = state.chatCronSchedules.filter(item => item.enabled && !item.cancelledAt && item.nextRunAt).slice(0, 10)
    .map(item => `${zh ? '定时：' : 'scheduled: '}${leavesDevice && hidden.has(item.sessionId) ? secret : short(item.title)}${zh ? '，下次 ' : ', next '}${clock(item.nextRunAt!, timezone, zh)}${controls.trials[item.id] ? zh ? '（试做中）' : ' (trial)' : ''}`);
  const reminders = state.timers.filter(item => item.status === 'pending').length;
  const lines = [...running, ...recurring, ...input.wechatTasks, ...(reminders ? [zh ? `还有 ${reminders} 条一次性提醒` : `${reminders} one-time reminder${reminders > 1 ? 's' : ''}`] : [])];
  return lines.length ? lines : [zh ? '现在没有在做的事，也没有定时任务。' : 'Nothing is running or scheduled.'];
}

export function usageLine(events: readonly UsageEvent[], now: number, timezone: string, zh: boolean): string {
  const today = localDay(new Date(now), timezone);
  const sent = events.filter(item => item.dispatchedAt && localDay(new Date(item.dispatchedAt), timezone) === today);
  if (!sent.length) return zh ? '今天还没有用过模型。' : 'No model was used today.';
  const total = (key: 'inputTokens' | 'outputTokens'): number => sent.reduce((sum, item) => sum + (item[key] ?? 0), 0);
  const cached = sent.reduce((sum, item) => sum + (item.cachedInputTokens ?? 0), 0);
  const count = (value: number): string => value >= 10_000 && zh ? `${(value / 10_000).toFixed(1)} 万` : value.toLocaleString('en-US');
  const models = new Map<string, number>();
  for (const item of sent) models.set(item.model, (models.get(item.model) ?? 0) + 1);
  const top = [...models].sort((left, right) => right[1] - left[1]).slice(0, 3).map(([model, times]) => zh ? `${model} ${times} 次` : `${model} ${times}×`).join(zh ? '、' : ', ');
  return zh ? `今天问了模型 ${sent.length} 次，读入 ${count(total('inputTokens'))}、写出 ${count(total('outputTokens'))} token${cached ? `，其中 ${count(cached)} 是读过的` : ''}。${top}。`
    : `${sent.length} requests today, ${count(total('inputTokens'))} tokens read and ${count(total('outputTokens'))} written${cached ? `, ${count(cached)} of them cached` : ''}. ${top}.`;
}
