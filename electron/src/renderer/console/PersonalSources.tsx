import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import { CalendarBlank, EnvelopeSimple } from '@phosphor-icons/react';
import type { ResolvedLocale } from '../../shared/contracts';
import type { PersonalEvent, PersonalSource, PersonalSourcesApi, PersonalSourcesStatus } from '../../shared/personal-sources';
import { dayLabel, timeLabel } from './personal-time';
import './personal-sources.css';

const copy = {
  'zh-CN': {
    lede: '连上之后，可以直接问她“我这周有什么安排”“有没有要回的邮件”，也可以让她帮你记进日历。',
    calendar: '日历', mail: '邮件',
    about: { calendar: '她能看日程，你开口时帮你添加。已有的日程她改不了，也删不了。', mail: '她能读收件箱里的新邮件，不能发送、修改或删除。要用时如果“邮件”没开，会在后台打开它。' },
    connect: '连接', disconnect: '断开', on: '已连接', waiting: '等你在系统弹窗里点允许…', retry: '再试一次',
    denied: 'Mac 还没允许。到系统设置里打开 DeskPet 的开关，再点一次连接。', settings: '打开系统设置',
    failed: { calendar: '没读到日历，再试一次。', mail: '没读到邮件。请确认 Mac 的“邮件”里已经登录邮箱，再试一次。' },
    week: '接下来一周', empty: '这一周没有安排。', today: '今天', tomorrow: '明天',
    morning: { off: '想让她早上主动告诉你当天的安排，先打开主动关心。', desktop: '早上第一次用电脑时，她会在问候里带上当天的安排和快到期的事。', wechat: '早上的问候发到微信，当天的安排和快到期的事也会写在里面。' }, care: '去打开', careSettings: '主动关心设置',
    privacy: '读到的内容会发给你正在用的聊天模型来回答你。微信、QQ 和 Telegram 里问不到这些。',
  },
  en: {
    lede: 'Once connected, ask her “what do I have this week” or “any mail I should answer”, or have her put something in your calendar.',
    calendar: 'Calendar', mail: 'Mail',
    about: { calendar: 'She can see your schedule and add events when you ask. She cannot change or delete events you already have.', mail: 'She can read new inbox mail. She cannot send, change or delete it. If Mail is closed when it is needed, it opens in the background.' },
    connect: 'Connect', disconnect: 'Disconnect', on: 'Connected', waiting: 'Waiting for you to allow it in the system prompt…', retry: 'Try again',
    denied: 'macOS has not allowed this yet. Turn DeskPet on in System Settings, then connect again.', settings: 'Open System Settings',
    failed: { calendar: 'Could not read the calendar. Try again.', mail: 'Could not read mail. Check that an account is signed in to the Mail app, then try again.' },
    week: 'The week ahead', empty: 'Nothing planned this week.', today: 'Today', tomorrow: 'Tomorrow',
    morning: { off: 'To hear the day’s plan from her each morning, turn on check-ins first.', desktop: 'When you first use the computer in the morning, her hello includes the day’s plan and anything due soon.', wechat: 'Her morning hello goes to WeChat, and it includes the day’s plan and anything due soon.' }, care: 'Turn on', careSettings: 'Check-in settings',
    privacy: 'What she reads is sent to the chat model you are using so it can answer. It is not available from WeChat, QQ or Telegram.',
  },
} as const;

const localDay = (value: Date): string => value.toLocaleDateString('en-CA');
/** An event that began earlier and is still running belongs under today. */
const byDay = (events: readonly PersonalEvent[]): Array<[string, PersonalEvent[]]> => {
  const today = localDay(new Date()), days = new Map<string, PersonalEvent[]>();
  for (const event of events) {
    if (Date.parse(event.end) < Date.now()) continue;
    const start = localDay(new Date(event.start)), day = start < today ? today : start;
    days.set(day, [...days.get(day) ?? [], event]);
  }
  return [...days].sort(([left], [right]) => left.localeCompare(right));
};

export const PersonalSources = ({ api, locale, onOpenCare }: { api: PersonalSourcesApi; locale: ResolvedLocale; onOpenCare(): void }): JSX.Element => {
  const t = copy[locale];
  const [status, setStatus] = useState<PersonalSourcesStatus | null>(null);
  const [busy, setBusy] = useState<PersonalSource | null>(null);
  const load = useCallback((): void => { void api.status().then(setStatus, () => undefined); }, [api]);
  useEffect(() => { load(); return api.onChanged(load); }, [api, load]);
  const change = async (source: PersonalSource, action: 'connect' | 'disconnect'): Promise<void> => {
    setBusy(source);
    try { setStatus(await api[action](source)); } catch { load(); } finally { setBusy(null); }
  };
  const row = (source: PersonalSource, icon: JSX.Element): JSX.Element => {
    const state = status?.[source] ?? 'off', waiting = busy === source;
    return <section className="personal-source" data-state={state} aria-label={t[source]}>
      <span className="personal-source-icon" aria-hidden="true">{icon}</span>
      <div><h2>{t[source]}{state === 'on' && <small>{t.on}</small>}</h2>
        <p>{t.about[source]}</p>
        {waiting ? <p role="status">{t.waiting}</p> : state === 'denied' ? <p role="alert">{t.denied}</p> : state === 'failed' ? <p role="alert">{t.failed[source]}</p> : null}</div>
      <div className="personal-source-actions">
        {state === 'denied' && <button type="button" className="secondary" onClick={() => void api.openSystemSettings(source)}>{t.settings}</button>}
        {state === 'on' ? <button type="button" className="secondary" disabled={busy !== null} onClick={() => void change(source, 'disconnect')}>{t.disconnect}</button>
          : <button type="button" disabled={busy !== null || status === null} onClick={() => void change(source, 'connect')}>{state === 'failed' ? t.retry : t.connect}</button>}
      </div>
    </section>;
  };
  const days = byDay(status?.events ?? []), today = localDay(new Date()), tomorrow = localDay(new Date(Date.now() + 86_400_000));
  const connected = status?.calendar === 'on' || status?.mail === 'on';
  return <div className="personal-sources">
    <div className="page-lede"><p>{t.lede}</p></div>
    {row('calendar', <CalendarBlank size={22} />)}
    {row('mail', <EnvelopeSimple size={22} />)}
    {connected && status && <p className="personal-note">{t.morning[status.morning]} <button type="button" className="text-button" onClick={onOpenCare}>{status.morning === 'off' ? t.care : t.careSettings}</button></p>}
    <p className="personal-note">{t.privacy}</p>
    {status?.calendar === 'on' && status.readAt && <section className="personal-week" aria-label={t.week}><h2>{t.week}</h2>
      {!days.length && <p className="empty-note">{t.empty}</p>}
      {days.map(([day, events]) => <div className="personal-day" key={day}>
        <h3>{day === today ? t.today : day === tomorrow ? t.tomorrow : dayLabel(`${day}T12:00:00`, locale)}</h3>
        <ul>{events.map(event => <li key={event.id + event.start}><time dateTime={event.start}>{timeLabel(event, locale)}</time><div><strong>{event.title}</strong>{event.location && <small>{event.location}</small>}</div></li>)}</ul>
      </div>)}
    </section>}
  </div>;
};
