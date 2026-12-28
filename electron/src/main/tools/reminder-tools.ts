import { z } from 'zod';
import type { ChatTimer } from '../../shared/contracts';
import { ToolFailure } from '../runtime/tool-failure';
import type { ToolContext, ToolRegistry } from '../runtime/tool-registry';
import { localDate, localTime, wall, weekday } from './personal-tools';

export const REMINDER_TOOL_IDS: readonly string[] = ['reminder.create', 'reminder.list', 'reminder.cancel'];
export const CALENDAR_UNDO_TOOL = 'calendar.undo';
const MAX_AHEAD_MS = 366 * 86_400_000;

export interface ReminderAccess {
  create(input: { label: string; due: Date }, assertCurrent: () => void): Promise<ChatTimer>;
  list(): ChatTimer[];
  cancel(id: string, assertCurrent: () => void): Promise<ChatTimer | null>;
  /** Events she added in this chat that are still in the calendar, newest first. */
  added(): Array<{ title: string; start: string; allDay: boolean; undo(): Promise<'removed' | 'missing' | 'changed'> }>;
  /** Details taken from a web page in this turn are shown to the owner before anything is saved. */
  unconfirmed(): boolean;
}

export const ASK_FIRST = { ok: false, code: 'owner.confirmFirst',
  hint: 'Nothing was saved: this turn used web pages. Tell the owner the exact title and time and ask whether to add it. After their next message you may.' } as const;

const createInput = z.object({
  text: z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Cf}]+$/u).describe('What to remind the owner of, short, in their own words. It is sent back exactly like this.'),
  at: localTime.optional().describe('Local wall-clock time, YYYY-MM-DDTHH:MM. Read time.current first unless you already know today’s date.'),
  inMinutes: z.number().int().min(1).max(43_200).optional().describe('Use this instead of at for requests like “in ten minutes”.'),
}).strict().refine(value => (value.at === undefined) !== (value.inMinutes === undefined), 'Give either at or inMinutes.');
const cancelInput = z.object({ id: z.uuid().describe('An id returned by reminder.list or reminder.create.') }).strict();
const undoInput = z.object({ title: z.string().trim().min(1).max(200).optional().describe('Part of the event title. Omit for the event added last.') }).strict();

/** One-time reminders and taking back a calendar entry, for the owner's own WeChat chat, where no card or button can be shown. */
export function registerReminderTools(registry: ToolRegistry, accessFor: (runId: string) => ReminderAccess | null): void {
  const access = (context: ToolContext): { reminders: ReminderAccess; assertCurrent: () => void } => {
    const assertCurrent = (): void => { context.signal.throwIfAborted(); context.assertAuthorized?.(); };
    assertCurrent();
    const reminders = accessFor(context.runId);
    if (!reminders) throw new ToolFailure('tool.channelBlocked');
    return { reminders, assertCurrent };
  };
  const shown = (timer: ChatTimer) => ({ id: timer.id, text: timer.label, at: wall(timer.dueAt, false), weekday: weekday(timer.dueAt) });
  registry.register({
    id: 'reminder.create', title: 'Set a one-time reminder', capabilityId: 'timer.write', risk: 'medium', sideEffect: true, inputSchema: createInput,
    description: 'Send the owner one WeChat message in this chat at a set time, at most a year ahead. Use it when the owner asks to be reminded once; for something repeating use cron.create. '
      + 'If the time is unclear, ask first. Say when it will come using the returned time. It is only set when set is true.',
    async execute(input, context) {
      const { reminders, assertCurrent } = access(context), { text, at, inMinutes } = createInput.parse(input);
      if (reminders.unconfirmed()) return ASK_FIRST;
      const now = Date.now(), due = at === undefined ? new Date(now + inMinutes! * 60_000) : localDate(at);
      const clock = new Date(now).toISOString();
      if (due.getTime() <= now) return { ok: false, code: 'reminder.past', now: wall(clock, false), weekday: weekday(clock), hint: 'Nothing was set: that time has passed. Work it out again from now, or ask the owner.' };
      if (due.getTime() - now > MAX_AHEAD_MS) return { ok: false, code: 'reminder.tooFar', hint: 'Nothing was set: it is more than a year ahead.' };
      try { return { set: true, ...shown(await reminders.create({ label: text, due }, assertCurrent)) }; }
      catch (error) {
        if (error instanceof Error && error.message === 'reminder.full') return { ok: false, code: 'reminder.full', hint: 'Nothing was set: 50 reminders are already waiting. Ask which to cancel.' };
        throw error;
      }
    },
  });
  registry.register({
    id: 'reminder.list', title: 'List waiting reminders', capabilityId: 'task.records', risk: 'low', sideEffect: false, inputSchema: z.object({}).strict(),
    description: 'List the one-time reminders still waiting for this chat, soonest first.',
    execute: async (_input, context) => ({ reminders: access(context).reminders.list().map(shown) }),
  });
  registry.register({
    id: 'reminder.cancel', title: 'Cancel a reminder', capabilityId: 'timer.write', risk: 'medium', sideEffect: true, inputSchema: cancelInput,
    description: 'Cancel one waiting reminder by id when the owner asks. To change one, cancel it and set a new one.',
    async execute(input, context) {
      const { reminders, assertCurrent } = access(context), cancelled = await reminders.cancel(cancelInput.parse(input).id, assertCurrent);
      return cancelled ? { cancelled: true, ...shown(cancelled) } : { cancelled: false, hint: 'It is no longer waiting. List them again.' };
    },
  });
  registry.register({
    id: CALENDAR_UNDO_TOOL, title: 'Take back a calendar event', capabilityId: 'calendar.write', risk: 'medium', sideEffect: true, inputSchema: undoInput,
    description: 'Remove an event that you added from this chat, when the owner says to undo it. Other events cannot be removed.',
    async execute(input, context) {
      const { reminders, assertCurrent } = access(context), { title } = undoInput.parse(input), added = reminders.added();
      const matches = title ? added.filter(item => item.title.toLocaleLowerCase().includes(title.toLocaleLowerCase())) : added.slice(0, 1);
      const view = (item: typeof added[number]) => ({ title: item.title, start: wall(item.start, item.allDay), weekday: weekday(item.start) });
      if (matches.length !== 1) return { removed: false, ...(matches.length ? { several: matches.slice(0, 8).map(view), hint: 'Ask which one.' } : { hint: 'No event that you added here matches.' }) };
      assertCurrent();
      const result = await matches[0]!.undo();
      return result === 'removed' ? { removed: true, ...view(matches[0]!) }
        : { removed: false, ...view(matches[0]!), hint: result === 'missing' ? 'It is already gone from the calendar.' : 'It was edited after you added it, so it was left alone. The owner can delete it in the Calendar app.' };
    },
  });
}
