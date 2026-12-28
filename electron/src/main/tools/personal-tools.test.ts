// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { ToolRegistry } from '../runtime/tool-registry';
import type { ToolContext } from '../runtime/tool-registry';
import { calendarEventFrom, registerPersonalTools } from './personal-tools';

const context = (signal = new AbortController().signal): ToolContext => ({ runId: 'run', signal, assertAuthorized: () => undefined }) as unknown as ToolContext;
const fixture = (on: { calendar: boolean; mail: boolean } = { calendar: true, mail: true }) => {
  const event = { id: 'e1', title: '组会', start: new Date(2026, 11, 30, 15).toISOString(), end: new Date(2026, 11, 30, 16).toISOString(), allDay: false, calendar: '个人', location: '' };
  const sources = { connected: (source: 'calendar' | 'mail') => on[source], events: vi.fn(async () => ({ events: [event], truncated: false })),
    addEvent: vi.fn(async () => ({ ...event, existed: false })),
    mail: vi.fn(async () => ({ justOpened: true, messages: [{ id: '1', from: 'Registrar', subject: 'Final Form', receivedAt: new Date().toISOString(), unread: true, account: 'x' },
      { id: '2', from: 'Shop', subject: 'Sale', receivedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(), unread: false, account: 'x' }] })), readMail: vi.fn() };
  const registry = new ToolRegistry(); registerPersonalTools(registry, sources);
  return { registry, sources, on };
};

it('offers each app’s tools only while it is connected', () => {
  const f = fixture({ calendar: true, mail: false });
  expect(f.registry.describe().map(tool => tool.id)).toEqual(['calendar.list', 'calendar.add']);
  f.on.calendar = false; f.on.mail = true; expect(f.registry.describe().map(tool => tool.id)).toEqual(['mail.list', 'mail.read']);
  f.on.mail = false; expect(f.registry.describe()).toEqual([]);
});

it('reads local wall-clock times, fills in a missing end and refuses dates that do not exist', () => {
  expect(calendarEventFrom({ title: 'a', start: '2026-12-30T15:00' })).toMatchObject({ start: new Date(2026, 11, 30, 15), end: new Date(2026, 11, 30, 16), allDay: false });
  expect(calendarEventFrom({ title: 'a', start: '2026-12-30' })).toMatchObject({ start: new Date(2026, 11, 30), end: new Date(2026, 11, 30), allDay: true });
  for (const bad of [{ start: '2026-02-30' }, { start: '2026-12-30T25:00' }, { start: '2026-12-30', end: '2026-12-30T10:00' }, { start: '2026-12-30T10:00', end: '2026-12-30T09:00' }])
    expect(() => calendarEventFrom({ title: 'a', ...bad })).toThrow('tool.invalidArguments');
});

it('reports what was saved in local time, and says so instead of adding twice', async () => {
  const f = fixture(), add = f.registry.get('calendar.add');
  expect(await add.execute({ title: '组会', start: '2026-12-30T15:00' }, context())).toMatchObject({ added: true, eventId: 'e1', start: '2026-12-30T15:00', weekday: 'Wed', calendar: '个人' });
  f.sources.addEvent.mockResolvedValueOnce({ ...(await f.sources.events()).events[0]!, existed: true });
  expect(await add.execute({ title: '组会', start: '2026-12-30T15:00' }, context())).toMatchObject({ added: false, alreadyThere: true });
});

it('turns a refusal into something to tell the owner, but ends the call once the source is off or the run stopped', async () => {
  const f = fixture(), list = f.registry.get('calendar.list');
  f.sources.events.mockRejectedValueOnce(new Error('calendar.denied'));
  expect(await list.execute({}, context())).toMatchObject({ ok: false, code: 'calendar.denied' });
  f.sources.events.mockRejectedValueOnce(new Error('calendar.off'));
  await expect(list.execute({}, context())).rejects.toThrow('tool.channelBlocked');
  const stop = new AbortController(); stop.abort(new Error('stopped'));
  await expect(list.execute({}, context(stop.signal))).rejects.toThrow('stopped');
});

it('filters the inbox by age, unread and words, and mentions that Mail had to be opened', async () => {
  const f = fixture(), mail = f.registry.get('mail.list');
  expect(await mail.execute({}, context())).toMatchObject({ total: 1, messages: [{ id: '1' }], note: expect.stringContaining('just been opened') as string });
  expect(await mail.execute({ days: 30 }, context())).toMatchObject({ total: 2 });
  expect(await mail.execute({ days: 30, match: 'form registrar' }, context())).toMatchObject({ total: 1 });
});
