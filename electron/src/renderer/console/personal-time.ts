import type { ResolvedLocale } from '../../shared/contracts';

interface Span { start: string; end: string; allDay: boolean }
const tag = (locale: ResolvedLocale): string => locale === 'zh-CN' ? 'zh-CN' : 'en-US';

export const dayLabel = (iso: string, locale: ResolvedLocale, timeZone?: string): string =>
  new Date(iso).toLocaleDateString(tag(locale), { month: locale === 'zh-CN' ? 'long' : 'short', day: 'numeric', weekday: 'short', ...(timeZone ? { timeZone } : {}) });

export const timeLabel = ({ start, end, allDay }: Span, locale: ResolvedLocale, timeZone?: string): string => {
  if (allDay) return locale === 'zh-CN' ? '全天' : 'All day';
  const format = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  return start === end ? format(start) : `${format(start)}–${format(end)}`;
};
