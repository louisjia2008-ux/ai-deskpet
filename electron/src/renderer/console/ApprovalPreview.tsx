import type { JSX } from 'react';
import type { ChatApprovalRequest, ResolvedLocale } from '../../shared/contracts';
import { dayLabel, timeLabel } from './personal-time';

type Row = readonly [label: string, value: string];

const calendarRows = (input: Record<string, unknown>, zh: boolean): Row[] | null => {
  const { title, start, end, location, notes, alertMinutes, ...rest } = input;
  if (typeof title !== 'string' || typeof start !== 'string' || Object.keys(rest).length > 0) return null;
  const locale: ResolvedLocale = zh ? 'zh-CN' : 'en', allDay = start.length === 10, last = typeof end === 'string' ? end : null;
  // A bare date would be read as UTC, so both ends are pinned to local time.
  const at = (text: string): string => text.length === 10 ? `${text}T00:00` : text;
  if (Number.isNaN(Date.parse(at(start))) || (last !== null && Number.isNaN(Date.parse(at(last))))) return null;
  const sameDay = last === null || last.slice(0, 10) === start.slice(0, 10);
  const day = dayLabel(at(start), locale), from = allDay ? '' : start.slice(11);
  const when = !sameDay ? `${day} ${from} – ${dayLabel(at(last), locale)} ${allDay ? '' : last.slice(11)}`
    : `${day} ${allDay || last ? timeLabel({ start: at(start), end: at(last ?? start), allDay }, locale) : zh ? `${from} 开始，留一小时` : `${from}, one hour`}`;
  const rows: Row[] = [[zh ? '事项' : 'Event', title], [zh ? '时间' : 'When', when.replace(/\s+/gu, ' ').trim()]];
  if (typeof location === 'string') rows.push([zh ? '地点' : 'Where', location]);
  if (typeof notes === 'string') rows.push([zh ? '备注' : 'Notes', notes]);
  if (typeof alertMinutes === 'number') rows.push([zh ? '提醒' : 'Reminder', zh ? `提前 ${alertMinutes} 分钟` : `${alertMinutes} minutes before`]);
  return rows;
};

const siteRows = (input: Record<string, unknown>, zh: boolean): Row[] | null => {
  const { url, task, ...rest } = input;
  if (typeof url !== 'string' || (task !== undefined && typeof task !== 'string') || Object.keys(rest).length > 0) return null;
  try { return [[zh ? '网站' : 'Site', new URL(url).hostname], [zh ? '网址' : 'Address', url], ...(task ? [[zh ? '要做的事' : 'Task', task] as const] : [])]; } catch { return null; }
};

/** What she is about to do in plain words. Null means the exact parameters are shown instead, so nothing is ever left out. */
export const approvalRows = (approval: Pick<ChatApprovalRequest, 'toolId' | 'inputPreview' | 'inputTruncated'>, zh: boolean): Row[] | null => {
  const read = approval.toolId === 'calendar.add' ? calendarRows : approval.toolId === 'browser.open' || approval.toolId === 'browser.work' ? siteRows : null;
  if (!read || approval.inputTruncated) return null;
  try {
    const input: unknown = JSON.parse(approval.inputPreview);
    return typeof input === 'object' && input !== null ? read(input as Record<string, unknown>, zh) : null;
  } catch { return null; }
};

/** A settings change arrives as the sentence the app itself wrote; it is read, not parsed. */
const settingQuestion = ({ toolId, inputPreview, inputTruncated }: ChatApprovalRequest): string | null => {
  if (inputTruncated || (toolId !== 'settings.change' && toolId !== 'settings.undo')) return null;
  try { const question: unknown = JSON.parse(inputPreview); return typeof question === 'string' ? question : null; } catch { return null; }
};

export const ApprovalPreview = ({ approval, label, zh }: { approval: ChatApprovalRequest; label: string; zh: boolean }): JSX.Element => {
  const rows = approvalRows(approval, zh), question = settingQuestion(approval);
  if (question) return <p className="chat-approval-question">{question}</p>;
  if (!rows) return <details open><summary>{label}</summary><pre>{approval.inputPreview}</pre></details>;
  return <dl className="chat-approval-rows">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
};
