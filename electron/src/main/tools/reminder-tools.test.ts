// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatTimer } from '../../shared/contracts';
import { ToolRegistry } from '../runtime/tool-registry';
import type { ToolContext } from '../runtime/tool-registry';
import { registerPersonalTools } from './personal-tools';
import { ASK_FIRST, registerReminderTools } from './reminder-tools';

const context = (runId = 'owner'): ToolContext => ({ runId, signal: new AbortController().signal, assertAuthorized: () => undefined }) as unknown as ToolContext;
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 28, 23, 0) }); });
afterEach(() => { vi.useRealTimers(); });
const fixture = () => {
  const timer = (label: string, due: Date): ChatTimer => ({ id, label, dueAt: due.toISOString(), createdAt: new Date().toISOString(), status: 'pending', completedAt: null });
  const undo = vi.fn(async (): Promise<'removed' | 'missing' | 'changed'> => 'removed'), web = { used: false };
  const access = { create: vi.fn(async (input: { label: string; due: Date }) => timer(input.label, input.due)), list: () => [timer('上课', new Date(2026, 11, 29, 8, 30))],
    cancel: vi.fn(async (): Promise<ChatTimer | null> => null), unconfirmed: () => web.used,
    added: () => [{ title: '线性代数', start: new Date(2026, 11, 29, 9).toISOString(), allDay: false, undo }, { title: '组会', start: new Date(2026, 11, 30, 15).toISOString(), allDay: false, undo }] };
  const registry = new ToolRegistry(); registerReminderTools(registry, runId => runId === 'owner' ? access : null);
  return { registry, access, undo, web };
};

it('sets a reminder by the clock or by minutes from now, and answers in local time', async () => {
  const f = fixture(), create = f.registry.get('reminder.create');
  expect(await create.execute({ text: '去上课', at: '2026-12-29T08:30' }, context())).toEqual({ set: true, id, text: '去上课', at: '2026-12-29T08:30', weekday: 'Tue' });
  expect(await create.execute({ text: '喝水', inMinutes: 10 }, context())).toMatchObject({ set: true, at: '2026-12-28T23:10' });
  for (const bad of [{ text: 'x' }, { text: 'x', at: '2026-12-29T08:30', inMinutes: 5 }, { text: '一行\n两行', inMinutes: 5 }]) expect(create.inputSchema.safeParse(bad).success).toBe(false);
});

it('sets nothing for a time that has passed, is too far off, or came from a web page', async () => {
  const f = fixture(), create = f.registry.get('reminder.create');
  expect(await create.execute({ text: 'x', at: '2026-12-28T08:30' }, context())).toMatchObject({ ok: false, code: 'reminder.past', now: '2026-12-28T23:00', weekday: 'Mon' });
  expect(await create.execute({ text: 'x', at: '2028-01-01T08:30' }, context())).toMatchObject({ ok: false, code: 'reminder.tooFar' });
  f.web.used = true; expect(await create.execute({ text: 'x', inMinutes: 5 }, context())).toBe(ASK_FIRST);
  expect(f.access.create).not.toHaveBeenCalled();
  f.web.used = false; f.access.create.mockRejectedValueOnce(new Error('reminder.full'));
  expect(await create.execute({ text: 'x', inMinutes: 5 }, context())).toMatchObject({ ok: false, code: 'reminder.full' });
});

it('answers only the owner’s own chat', async () => {
  const f = fixture();
  for (const [tool, input] of [['reminder.create', { text: 'x', inMinutes: 5 }], ['reminder.list', {}], ['reminder.cancel', { id }], ['calendar.undo', {}]] as const)
    await expect(f.registry.get(tool).execute(input, context('group'))).rejects.toThrow('tool.channelBlocked');
});

it('takes back the event added last, or the one the owner names, and leaves an edited one alone', async () => {
  const f = fixture(), undo = f.registry.get('calendar.undo');
  expect(await undo.execute({}, context())).toEqual({ removed: true, title: '线性代数', start: '2026-12-29T09:00', weekday: 'Tue' });
  expect(await undo.execute({ title: '组会' }, context())).toMatchObject({ removed: true, title: '组会' });
  expect(await undo.execute({ title: '没有的' }, context())).toMatchObject({ removed: false }); expect(f.undo).toHaveBeenCalledTimes(2);
  f.undo.mockResolvedValueOnce('changed'); expect(await undo.execute({}, context())).toMatchObject({ removed: false, title: '线性代数' });
});

it('asks in the chat before a calendar entry that came from a web page', async () => {
  const addEvent = vi.fn(), registry = new ToolRegistry();
  registerPersonalTools(registry, { connected: () => true, events: vi.fn(), addEvent, mail: vi.fn(), readMail: vi.fn() } as never, runId => runId === 'web' ? ASK_FIRST : null);
  expect(await registry.get('calendar.add').execute({ title: '考试', start: '2026-12-30T09:00' }, context('web'))).toBe(ASK_FIRST);
  expect(addEvent).not.toHaveBeenCalled();
});
