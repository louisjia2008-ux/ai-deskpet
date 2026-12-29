import type { ChatCronRun, ChatCronSchedule } from '../../shared/chat-cron';
import type { ResearchTask } from '../../shared/research-tasks';
import type { ChatMessage } from '../../shared';
import type { SettingChange } from '../owner-controls';
import { localDay } from '../../shared/character';

export interface DailySummaryInput {
  now: number;
  timezone: string;
  schedules: readonly ChatCronSchedule[];
  runs: readonly ChatCronRun[];
  research: readonly ResearchTask[];
  reminders: ReadonlyArray<{ label: string; dueAt: number; state: string }>;
  messages: ReadonlyArray<Pick<ChatMessage, 'createdAt' | 'calendarReceipts' | 'sessionId'>>;
  /** Conversations that must stay on this Mac. */
  privateSessions: ReadonlySet<string>;
  changes: ReadonlyArray<SettingChange>;
  /** Tasks whose first results still wait for the owner's yes. */
  trials: Readonly<Record<string, { shown: number; shownAt: string | null }>>;
  /** Unsolved faults, already worded for the owner. */
  faults: readonly string[];
  /** True when the text leaves this Mac: private work is then counted, not named. */
  leavesDevice: boolean;
}
export interface DailySummary { done: string[]; failed: string[]; waiting: string[] }

const short = (text: string, limit = 24): string => {
  const line = text.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
  return [...line].length > limit ? [...line].slice(0, limit - 1).join('') + '…' : line;
};
const counted = (names: string[], zh: boolean): string[] => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => count > 1 ? zh ? `${name}（${count} 次）` : `${name} (${count}×)` : name);
};

/** What the app itself recorded today. No model is asked, so nothing here can be made up. */
export function collectDailySummary(input: DailySummaryInput, zh: boolean): DailySummary {
  const today = localDay(new Date(input.now), input.timezone);
  const isToday = (at: string | number | null): boolean => at !== null && localDay(new Date(at), input.timezone) === today;
  const hidden = (sessionId: string): boolean => input.leavesDevice && input.privateSessions.has(sessionId);
  const secret = zh ? '一件私密的事' : 'a private task';
  const title = new Map(input.schedules.map(schedule => [schedule.id, hidden(schedule.sessionId) ? secret : short(schedule.title)]));
  const runs = input.runs.filter(run => isToday(run.finishedAt ?? run.createdAt));
  const named = (task: ResearchTask): string => input.leavesDevice && task.binding.destination === 'local' ? secret : short(task.input.goal);
  const research = input.research.filter(task => isToday(task.updatedAt));
  const events = input.messages.flatMap(message => isToday(message.createdAt) ? (message.calendarReceipts ?? []).filter(item => !item.undone)
    .map(item => hidden(message.sessionId) ? secret : (zh ? '加日程 ' : 'added ') + short(item.title)) : []);
  const reminders = input.reminders.filter(item => item.state === 'sent' && isToday(item.dueAt));
  const settings = input.changes.filter(change => !change.undone && isToday(change.at)).length;
  const failedRuns = runs.filter(run => ['failed', 'missed', 'interrupted'].includes(run.status));
  return {
    done: [
      ...counted(runs.filter(run => run.status === 'succeeded').map(run => title.get(run.scheduleId) ?? (zh ? '已删除的任务' : 'a deleted task')), zh),
      ...research.filter(task => task.status === 'completed').map(named),
      ...counted(events, zh),
      ...counted(reminders.map(item => (zh ? '提醒 ' : 'reminded you: ') + short(item.label)), zh),
      ...(settings ? [zh ? `改了 ${settings} 项设置` : `changed ${settings} setting${settings > 1 ? 's' : ''}`] : []),
    ],
    failed: [
      ...counted(failedRuns.map(run => title.get(run.scheduleId) ?? (zh ? '已删除的任务' : 'a deleted task')), zh),
      ...research.filter(task => task.status === 'failed' || task.status === 'partial').map(named),
      ...input.faults.map(fault => short(fault, 40)),
    ],
    waiting: input.schedules.filter(schedule => !schedule.cancelledAt && (input.trials[schedule.id]?.shown ?? 0) > 0)
      .map(schedule => title.get(schedule.id)!).map(name => zh ? `「${name}」要不要以后直接做` : `let “${name}” run by itself?`),
  };
}

export const emptySummary = (summary: DailySummary): boolean => !summary.done.length && !summary.failed.length && !summary.waiting.length;

const part = (heading: string, items: string[], zh: boolean): string => {
  const shown = items.slice(0, 5), rest = items.length - shown.length;
  return `${heading}${shown.join(zh ? '、' : '; ')}${rest > 0 ? zh ? ` 等 ${items.length} 件` : ` and ${rest} more` : ''}`;
};

export function dailySummaryText(summary: DailySummary, zh: boolean): string {
  if (emptySummary(summary)) return zh ? '今天还没有替你做过什么事，也没有出问题。' : 'Nothing was done for you today, and nothing went wrong.';
  return [
    zh ? '今天的小结' : 'Today',
    ...(summary.done.length ? [part(zh ? `做完 ${summary.done.length} 件：` : `Done (${summary.done.length}): `, summary.done, zh)] : []),
    ...(summary.failed.length ? [part(zh ? `没做成 ${summary.failed.length} 件：` : `Not done (${summary.failed.length}): `, summary.failed, zh)] : []),
    ...(summary.waiting.length ? [part(zh ? '等你决定：' : 'Waiting for you: ', summary.waiting, zh)] : []),
  ].join('\n');
}

export type SummaryTiming = 'early' | 'due' | 'late';
/** Due from the chosen time until the owner's quiet hours begin; after that the day is let go. */
export function summaryTiming(input: { now: number; timezone: string; time: string; quietStart: string }): SummaryTiming {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: input.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(input.now);
  if (clock < input.time) return 'early';
  return input.quietStart > input.time && clock >= input.quietStart ? 'late' : 'due';
}
