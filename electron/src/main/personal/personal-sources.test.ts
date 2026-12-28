// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { PersonalEvent, PersonalSourceSettings } from '../../shared/personal-sources';
import { macCalendar } from './mac-calendar';
import type { MacCalendar } from './mac-calendar';
import { LIST_SCRIPT, MacMail, READ_SCRIPT } from './mac-mail';
import type { RunProgram } from './mac-mail';
import { PersonalSources } from './personal-sources';

const F = '\u001f', R = '\u001e';
const NOW = new Date(2026, 11, 28, 9, 0).getTime();
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 11, day, hour, minute).toISOString();
const event = (title: string, start: string, end: string, extra: Partial<PersonalEvent> = {}): PersonalEvent =>
  ({ id: title, title, start, end, allDay: false, calendar: '个人', location: '', ...extra });

const fixture = (events: PersonalEvent[] = [], access: 'allowed' | 'denied' | 'unasked' = 'allowed') => {
  let saved: PersonalSourceSettings | undefined;
  const calendar = { access: vi.fn(async () => access), request: vi.fn(async () => access === 'unasked' ? 'allowed' as const : access),
    list: vi.fn(async () => ({ events, truncated: false })), add: vi.fn(), remove: vi.fn(async () => 'removed' as const) } satisfies MacCalendar;
  const mail = { running: vi.fn(async () => true), connect: vi.fn(async () => undefined), read: vi.fn(),
    list: vi.fn(async () => ({ justOpened: false, messages: [
      { id: '1', from: 'Office <a@b.test>', subject: 'Form', receivedAt: at(28, 8), unread: true, account: 'x' },
      { id: '2', from: 'Shop', subject: 'Sale', receivedAt: at(28, 7), unread: false, account: 'x' },
      { id: '3', from: 'Old', subject: 'Old', receivedAt: at(20, 7), unread: true, account: 'x' }] })) };
  const changed = vi.fn();
  let now = NOW;
  const sources = new PersonalSources({ calendar, mail, changed, now: () => now, morning: () => 'desktop', timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    settings: { get: () => saved, set: async value => { saved = value; } } });
  return { sources, calendar, mail, changed, saved: () => saved, advance: (ms: number) => { now += ms; } };
};

describe('connecting', () => {
  it('touches nothing on the Mac until the owner connects, and remembers a refusal without connecting', async () => {
    const f = fixture([], 'denied');
    await f.sources.refresh(); f.sources.status(); expect(f.sources.agenda()).toBeNull();
    expect([f.calendar.access, f.calendar.list, f.mail.running, f.mail.list].every(call => call.mock.calls.length === 0)).toBe(true);
    expect((await f.sources.connect('calendar')).calendar).toBe('denied');
    expect(f.saved()).toBeUndefined(); expect(f.sources.connected('calendar')).toBe(false);
    await expect(f.sources.events(new Date(NOW), new Date(NOW + 1))).rejects.toThrow('calendar.off');
    await expect(f.sources.addEvent({ title: 'x', start: new Date(NOW), end: new Date(NOW), allDay: false })).rejects.toThrow('calendar.off');
    expect(f.calendar.add).not.toHaveBeenCalled();
  });

  it('forgets what it read as soon as a source is disconnected', async () => {
    const f = fixture([event('组会', at(28, 10), at(28, 11))]);
    expect((await f.sources.connect('calendar')).events).toHaveLength(1);
    expect(f.sources.agenda()?.today).toEqual(['10:00–11:00 组会']);
    const off = await f.sources.disconnect('calendar');
    expect(off).toMatchObject({ calendar: 'off', events: [], readAt: null }); expect(f.sources.agenda()).toBeNull();
  });

  it('drops a reading that was under way when the owner disconnected', async () => {
    const f = fixture();
    await f.sources.connect('calendar');
    let finish!: (value: { events: PersonalEvent[]; truncated: boolean }) => void;
    f.calendar.list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const reading = f.sources.refresh();
    await f.sources.disconnect('calendar');
    finish({ events: [event('秘密', at(28, 10), at(28, 11))], truncated: false }); await reading;
    expect(f.sources.status().events).toEqual([]);
  });

  it('announces a change only when something changed, so an open page cannot make it read forever', async () => {
    const f = fixture([event('组会', at(28, 10), at(28, 11))]);
    await f.sources.connect('calendar'); f.changed.mockClear();
    await f.sources.refresh(); await f.sources.refresh();
    expect(f.changed).not.toHaveBeenCalled();
    expect(f.sources.stale(60_000)).toBe(false); f.advance(61_000); expect(f.sources.stale(60_000)).toBe(true);
    f.calendar.list.mockRejectedValueOnce(new Error('calendar.unavailable'));
    await f.sources.refresh(); expect(f.sources.stale(60_000)).toBe(false); expect(f.sources.status().calendar).toBe('failed'); expect(f.changed).toHaveBeenCalledOnce();
  });

  it('leaves a closed Mail app closed in the background', async () => {
    const f = fixture();
    await f.sources.connect('mail'); f.mail.list.mockClear(); f.mail.running.mockResolvedValue(false);
    await f.sources.refresh();
    expect(f.mail.list).not.toHaveBeenCalled();
  });
});

describe('the day', () => {
  it('lists what is still ahead today, what is due within three days and unread mail from the last day', async () => {
    const f = fixture([event('早会', at(28, 8), at(28, 8, 30)), event('组会', at(28, 10), at(28, 11), { location: 'A101' }), event('放假', at(28, 0), at(28, 23, 59), { allDay: true }),
      event('提交申请表', at(29, 17), at(29, 17)), event('聚餐', at(29, 18), at(29, 20)), event('论文截止', at(31, 12), at(31, 12))]);
    await f.sources.connect('calendar'); await f.sources.connect('mail');
    const agenda = f.sources.agenda()!;
    expect(agenda.today).toEqual(['10:00–11:00 组会 @ A101', 'all day 放假']);
    expect(agenda.deadlines).toEqual(['2026-12-29 17:00–17:00 提交申请表']);
    expect(agenda.unread).toEqual({ count: 1, newest: ['Office <a@b.test>: Form'] });
    expect(f.sources.deadlineSoon()).toBe(true);
    f.advance(31 * 60_000); expect(f.sources.agenda()).toBeNull(); expect(f.sources.deadlineSoon()).toBe(false);
  });
});

describe('mac calendar', () => {
  const addon = (reply: unknown) => macCalendar('/app', () => ({ run: (_action: string, _input: string, done: (text: string) => void) => { done(typeof reply === 'string' ? reply : JSON.stringify(reply)); } }));
  it('cleans titles, and turns the add-on’s answers into plain outcomes', async () => {
    const { events } = await addon({ truncated: false, events: [{ id: 'a', title: ' 组会\n\u202e', start: NOW, end: NOW + 1, allDay: false, calendar: '个人', location: '' }] }).list(new Date(NOW), new Date(NOW + 1));
    expect(events[0]).toMatchObject({ title: '组会', start: new Date(NOW).toISOString() });
    const item = { id: 'a', title: '组会', start: at(28, 10) };
    await expect(addon({ removed: true }).remove(item)).resolves.toBe('removed');
    await expect(addon({ error: 'changed' }).remove(item)).resolves.toBe('changed');
    await expect(addon({ error: 'missing' }).remove(item)).resolves.toBe('missing');
    await expect(addon({ error: 'denied' }).remove(item)).rejects.toThrow('calendar.denied');
    await expect(addon('not json').access()).rejects.toThrow('calendar.unavailable');
  });
});

describe('mac mail', () => {
  const program = (output: string | Error, running = true) => vi.fn<RunProgram>(async file => {
    if (file.endsWith('pgrep')) { if (!running) throw new Error('none'); return '123\n'; }
    if (file.endsWith('osascript') && output instanceof Error) throw output;
    return file.endsWith('osascript') ? output as string : '';
  });
  it('sorts accounts together, drops repeats and broken records, and cleans what senders wrote', async () => {
    const run = program([['11', '7200', 'true', 'B', '旧'], ['12', '60', 'false', 'A\u202e', ' 新\n件 '], ['12', '60', 'false', 'A', '重复'], ['x', '1', 'true', '', '']].map(record => [...record, '学校'].join(F)).join(R) + R + '\n');
    const { messages, justOpened } = await new MacMail(run, () => NOW).list();
    expect(messages.map(item => [item.id, item.from, item.subject, item.unread, item.account])).toEqual([['12', 'A', '新 件', true, '学校'], ['11', 'B', '旧', false, '学校']]);
    expect(messages[0]!.receivedAt).toBe(new Date(NOW - 60_000).toISOString()); expect(justOpened).toBe(false);
  });
  it('opens Mail hidden and behind only when it is closed', async () => {
    const run = program('', false);
    expect((await new MacMail(run).list()).justOpened).toBe(true);
    expect(run.mock.calls.find(([file]) => file.endsWith('open'))?.[1]).toEqual(['-g', '-j', '-a', 'Mail']);
    const open = program(''); await new MacMail(open).list(); expect(open.mock.calls.some(([file]) => file.endsWith('open'))).toBe(false);
  });
  it('reads one message by number only, and says when macOS refused', async () => {
    const run = program(['12', '60', 'false', 'A', '新', '学校', '20000', 'form.pdf/', `正文${F}还有`].join(F));
    expect(await new MacMail(run, () => NOW).read('12')).toMatchObject({ id: '12', text: '正文 还有', truncated: true, attachments: ['form.pdf'] });
    await expect(new MacMail(run).read('12" & do shell script "id')).rejects.toThrow('tool.invalidArguments');
    expect(run.mock.calls.filter(([file]) => file.endsWith('osascript'))).toHaveLength(1);
    await expect(new MacMail(program('')).read('12')).rejects.toThrow('mail.missing');
    await expect(new MacMail(program(Object.assign(new Error('x'), { number: '-1743' }))).list()).rejects.toThrow('mail.denied');
    await expect(new MacMail(program(new Error('x'))).list()).rejects.toThrow('mail.unavailable');
  });
  it('has no words that send, change or delete', () => {
    for (const script of [LIST_SCRIPT, READ_SCRIPT]) expect(script).not.toMatch(/\b(?:send|delete|move|duplicate|make new|save|do shell script|set (?:read|flagged|deleted|junk))\b/iu);
  });
});
