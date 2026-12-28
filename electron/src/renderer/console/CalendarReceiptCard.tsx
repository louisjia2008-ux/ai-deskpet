import { useState } from 'react';
import type { JSX } from 'react';
import { CalendarCheck, CalendarX } from '@phosphor-icons/react';
import type { ResolvedLocale } from '../../shared/contracts';
import type { CalendarReceipt, PersonalSourcesApi } from '../../shared/personal-sources';
import { dayLabel, timeLabel } from './personal-time';

/** What she put in the calendar, with the one step the owner may want next: taking it back. */
export const CalendarReceiptCard = ({ receipt, messageId, api, locale }: {
  receipt: CalendarReceipt; messageId: string; api: Pick<PersonalSourcesApi, 'undoEvent'> | undefined; locale: ResolvedLocale;
}): JSX.Element => {
  const zh = locale === 'zh-CN';
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const undo = async (): Promise<void> => {
    if (!api || busy) return;
    setBusy(true); setNote(null);
    try {
      const result = await api.undoEvent(messageId, receipt.eventId);
      if (result === 'changed') setNote(zh ? '你后来改过它，我就没删。要删的话在日历里删。' : 'You changed it since, so it was left alone. Delete it in Calendar if you want.');
      if (result === 'missing') setNote(zh ? '日历里已经没有它了。' : 'It is no longer in the calendar.');
    } catch { setNote(zh ? '没删掉，再点一次试试。' : 'Could not remove it. Try again.'); }
    finally { setBusy(false); }
  };
  return <div className="calendar-receipt" role="status" data-undone={receipt.undone === true}>
    {receipt.undone ? <CalendarX size={20} aria-hidden="true" /> : <CalendarCheck size={20} aria-hidden="true" />}
    <div><strong>{receipt.title}</strong>
      <time dateTime={receipt.start}>{dayLabel(receipt.start, locale, receipt.timeZone)} {timeLabel(receipt, locale, receipt.timeZone)}</time>
      <small>{receipt.undone ? (zh ? '已撤销' : 'Removed') : zh ? `已加到日历“${receipt.calendar}”` : `Added to “${receipt.calendar}”`}</small>
      {note && <small role="alert">{note}</small>}</div>
    {!receipt.undone && api && <button type="button" className="secondary" disabled={busy} onClick={() => void undo()}>{zh ? '撤销' : 'Undo'}</button>}
  </div>;
};
