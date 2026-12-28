import { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import type { PersonalEvent } from '../../shared/personal-sources';

export type MacAccess = 'allowed' | 'denied' | 'unasked';
export interface NewCalendarEvent { title: string; start: Date; end: Date; allDay: boolean; location?: string; notes?: string; alertMinutes?: number }

export interface MacCalendar {
  access(): Promise<MacAccess>;
  request(): Promise<MacAccess>;
  list(from: Date, to: Date, limit?: number): Promise<{ events: PersonalEvent[]; truncated: boolean }>;
  add(event: NewCalendarEvent): Promise<PersonalEvent & { existed: boolean }>;
  remove(event: { id: string; title: string; start: string }): Promise<'removed' | 'missing' | 'changed'>;
}

const clean = (max: number) => z.string().transform(text => [...text.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()].slice(0, max).join(''));
const eventSchema = z.object({ id: z.string().max(512), title: clean(240), start: z.number(), end: z.number(), allDay: z.boolean(), calendar: clean(240), location: clean(240) });
const toEvent = ({ start, end, ...rest }: z.infer<typeof eventSchema>): PersonalEvent => ({ ...rest, start: new Date(start).toISOString(), end: new Date(end).toISOString() });
const accessSchema = z.object({ access: z.enum(['allowed', 'denied', 'unasked']) });

/** Only the add-on shipped with the app is loaded, never one from the profile. */
export function macCalendar(resources: string, load: (path: string) => unknown = createRequire(join(resources, 'deskpet-main.cjs'))): MacCalendar {
  const call = (action: string, input: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<unknown> => new Promise((resolve, reject) => {
    const addon = load(join(resources, 'deskpet-calendar.node')) as { run(action: string, input: string, reply: (result: string) => void): void };
    const timeout = setTimeout(() => reject(new Error('calendar.unavailable')), timeoutMs);
    addon.run(action, JSON.stringify(input), text => {
      clearTimeout(timeout);
      try {
        const value = JSON.parse(text) as { error?: string };
        if (value.error) reject(new Error(`calendar.${value.error}`)); else resolve(value);
      } catch { reject(new Error('calendar.unavailable')); }
    });
  });
  return {
    access: async () => accessSchema.parse(await call('status')).access,
    // The owner may take a while to answer the system's question.
    request: async () => accessSchema.parse(await call('request', {}, 180_000)).access,
    list: async (from, to, limit = 200) => {
      const result = z.object({ events: z.array(eventSchema), truncated: z.boolean() }).parse(await call('list', { from: from.getTime(), to: to.getTime(), limit }));
      return { events: result.events.map(toEvent), truncated: result.truncated };
    },
    add: async event => {
      const { existed, ...saved } = eventSchema.extend({ existed: z.boolean() }).parse(await call('add', { ...event, start: event.start.getTime(), end: event.end.getTime() }));
      return { ...toEvent(saved), existed };
    },
    remove: async event => {
      try { await call('remove', { id: event.id, title: event.title, start: Date.parse(event.start) }); return 'removed'; }
      catch (error) {
        const code = error instanceof Error ? error.message : '';
        if (code === 'calendar.missing') return 'missing';
        if (code === 'calendar.changed') return 'changed';
        throw error;
      }
    },
  };
}
