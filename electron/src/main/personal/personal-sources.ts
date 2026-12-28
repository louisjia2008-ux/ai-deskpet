import type { PersonalEvent, PersonalSource, PersonalSourceSettings, PersonalSourceState, PersonalSourcesStatus } from '../../shared/personal-sources';
import type { MacCalendar, NewCalendarEvent } from './mac-calendar';
import type { MacMail, MailHeader, MailMessage } from './mac-mail';

const DAY_MS = 86_400_000;
const FRESH_MS = 30 * 60_000;
const DEADLINE = /截止|截稿|到期|交(?:作业|论文|稿|表)|提交|报名|\b(?:due|deadline|submit|submission|closes)\b/iu;

export interface PersonalSourcesOptions {
  calendar: MacCalendar | null;
  mail: Pick<MacMail, 'running' | 'connect' | 'list' | 'read'> | null;
  settings: { get(): PersonalSourceSettings | undefined; set(value: PersonalSourceSettings): Promise<void> };
  /** Where her morning hello goes, or off while check-ins are not enabled. */
  morning(): PersonalSourcesStatus['morning'];
  timeZone(): string;
  changed(): void;
  now?(): number;
}

const dayKey = (value: string | number, timeZone: string): string => new Date(value).toLocaleDateString('en-CA', { timeZone });
const clock = (value: string, timeZone: string): string => new Date(value).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
const code = (error: unknown): string => error instanceof Error ? error.message : '';

/** What the owner lets her read on this Mac. Nothing is asked of macOS or opened until the owner connects it. */
export class PersonalSources {
  #events: PersonalEvent[] = [];
  #readAt: number | null = null;
  #unread: MailHeader[] = [];
  #mailAt: number | null = null;
  #problem: Partial<Record<PersonalSource, 'denied' | 'failed'>> = {};
  #refreshing: Promise<void> | null = null;
  #triedAt = 0;
  #epoch = 0;

  constructor(private readonly options: PersonalSourcesOptions) {}

  #now(): number { return this.options.now?.() ?? Date.now(); }
  #settings(): PersonalSourceSettings { return this.options.settings.get() ?? { calendar: false, mail: false }; }
  connected(source: PersonalSource): boolean { return this.options[source] !== null && this.#settings()[source]; }
  /** Changes whenever a source is connected or disconnected, so work begun under the old choice can stop. */
  get epoch(): number { return this.#epoch; }

  #state(source: PersonalSource): PersonalSourceState {
    // A refusal is worth showing even though nothing is connected: only System Settings can undo it.
    if (this.#problem[source] === 'denied') return 'denied';
    return !this.connected(source) ? 'off' : this.#problem[source] ?? 'on';
  }

  status(): PersonalSourcesStatus {
    return { supported: this.options.calendar !== null && this.options.mail !== null, calendar: this.#state('calendar'), mail: this.#state('mail'),
      events: this.connected('calendar') ? structuredClone(this.#events) : [], readAt: this.#readAt === null ? null : new Date(this.#readAt).toISOString(),
      morning: this.options.morning() };
  }

  async connect(source: PersonalSource): Promise<PersonalSourcesStatus> {
    delete this.#problem[source];
    const epoch = this.#epoch;
    try {
      if (source === 'calendar') {
        if (!this.options.calendar) throw new Error('calendar.unavailable');
        if (await this.options.calendar.access() !== 'allowed' && await this.options.calendar.request() !== 'allowed') throw new Error('calendar.denied');
      } else {
        if (!this.options.mail) throw new Error('mail.unavailable');
        await this.options.mail.connect();
      }
      if (epoch !== this.#epoch) return this.status();
      await this.options.settings.set({ ...this.#settings(), [source]: true });
      this.#epoch++;
      await this.refresh();
    } catch (error) { this.#problem[source] = code(error).endsWith('.denied') ? 'denied' : 'failed'; }
    this.options.changed();
    return this.status();
  }

  async disconnect(source: PersonalSource): Promise<PersonalSourcesStatus> {
    this.#epoch++;
    await this.options.settings.set({ ...this.#settings(), [source]: false });
    delete this.#problem[source];
    if (source === 'calendar') { this.#events = []; this.#readAt = null; } else { this.#unread = []; this.#mailAt = null; }
    this.options.changed();
    return this.status();
  }

  /** Whether something connected has not been read for this long, counting a failed read as read. */
  stale(ms: number): boolean {
    return (this.connected('calendar') || this.connected('mail')) && this.#now() - this.#triedAt >= ms;
  }

  /** Keeps today and the week ahead at hand. It never opens Mail: a closed Mail app is left closed. */
  refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    this.#triedAt = this.#now();
    const epoch = this.#epoch, before = JSON.stringify([this.#events, this.#problem]);
    if (this.connected('calendar')) {
      try {
        const start = new Date(this.#now()); start.setHours(0, 0, 0, 0);
        const { events } = await this.options.calendar!.list(start, new Date(start.getTime() + 8 * DAY_MS));
        if (epoch !== this.#epoch) return;
        this.#events = events; this.#readAt = this.#now(); delete this.#problem.calendar;
      } catch (error) { this.#fail('calendar', error, epoch); }
    }
    if (this.connected('mail') && await this.options.mail!.running()) {
      try {
        const { messages } = await this.options.mail!.list({ openIfClosed: false });
        if (epoch !== this.#epoch) return;
        this.#unread = messages.filter(item => item.unread && this.#now() - Date.parse(item.receivedAt) < DAY_MS);
        this.#mailAt = this.#now(); delete this.#problem.mail;
      } catch (error) { this.#fail('mail', error, epoch); }
    }
    if (JSON.stringify([this.#events, this.#problem]) !== before) this.options.changed();
  }

  #fail(source: PersonalSource, error: unknown, epoch = this.#epoch): void {
    if (epoch === this.#epoch) this.#problem[source] = code(error) === `${source}.denied` ? 'denied' : 'failed';
  }

  async events(from: Date, to: Date): Promise<{ events: PersonalEvent[]; truncated: boolean }> {
    if (!this.connected('calendar')) throw new Error('calendar.off');
    try {
      const result = await this.options.calendar!.list(from, to, 100);
      delete this.#problem.calendar;
      return result;
    } catch (error) { this.#fail('calendar', error); this.options.changed(); throw error; }
  }

  async addEvent(event: NewCalendarEvent): Promise<PersonalEvent & { existed: boolean }> {
    if (!this.connected('calendar')) throw new Error('calendar.off');
    const saved = await this.options.calendar!.add(event);
    void this.refresh().catch(() => undefined);
    return saved;
  }

  async removeEvent(event: { id: string; title: string; start: string }): Promise<'removed' | 'missing' | 'changed'> {
    if (!this.options.calendar) throw new Error('calendar.off');
    const result = await this.options.calendar.remove(event);
    void this.refresh().catch(() => undefined);
    return result;
  }

  async mail(options: { limit?: number; signal?: AbortSignal }): Promise<{ messages: MailHeader[]; justOpened: boolean }> {
    if (!this.connected('mail')) throw new Error('mail.off');
    try {
      const result = await this.options.mail!.list(options);
      delete this.#problem.mail;
      return result;
    } catch (error) { if (!options.signal?.aborted) { this.#fail('mail', error); this.options.changed(); } throw error; }
  }

  async readMail(id: string, signal?: AbortSignal): Promise<MailMessage> {
    if (!this.connected('mail')) throw new Error('mail.off');
    return this.options.mail!.read(id, signal);
  }

  #line(event: PersonalEvent, timeZone: string): string {
    const when = event.allDay ? 'all day' : `${clock(event.start, timeZone)}–${clock(event.end, timeZone)}`;
    return `${when} ${event.title}${event.location ? ` @ ${event.location}` : ''}`;
  }

  /** The day in a few lines for her morning hello, from what was read in the last half hour. */
  agenda(): { today: string[]; deadlines: string[]; unread: { count: number; newest: string[] } | null } | null {
    const now = this.#now(), timeZone = this.options.timeZone(), today = dayKey(now, timeZone);
    const calendar = this.connected('calendar') && this.#readAt !== null && now - this.#readAt < FRESH_MS;
    const mail = this.connected('mail') && this.#mailAt !== null && now - this.#mailAt < FRESH_MS;
    if (!calendar && !mail) return null;
    return {
      today: calendar ? this.#events.filter(event => dayKey(event.start, timeZone) <= today && Date.parse(event.end) > now).slice(0, 10).map(event => this.#line(event, timeZone)) : [],
      deadlines: calendar ? this.#dueSoon(3).map(event => `${dayKey(event.start, timeZone)} ${this.#line(event, timeZone)}`) : [],
      unread: mail ? { count: this.#unread.length, newest: this.#unread.slice(0, 6).map(item => `${item.from}: ${item.subject}`) } : null,
    };
  }

  #dueSoon(days: number): PersonalEvent[] {
    const now = this.#now(), timeZone = this.options.timeZone(), last = dayKey(now + (days - 1) * DAY_MS, timeZone);
    return this.#events.filter(event => DEADLINE.test(event.title) && Date.parse(event.end) > now && dayKey(event.start, timeZone) <= last).slice(0, 5);
  }

  /** Something due today or tomorrow, for one afternoon nudge. */
  deadlineSoon(): boolean {
    return this.connected('calendar') && this.#readAt !== null && this.#now() - this.#readAt < FRESH_MS && this.#dueSoon(2).length > 0;
  }
}
