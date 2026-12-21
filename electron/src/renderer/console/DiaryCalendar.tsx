import { useLayoutEffect, useMemo, useRef } from 'react';
import type { ComponentRef, CSSProperties, JSX, KeyboardEvent } from 'react';

const dayMs = 86_400_000;
function calendar(year: string) {
  const start = Date.parse(`${year}-01-01T12:00:00Z`);
  const count = (Date.parse(`${year}-12-31T12:00:00Z`) - start) / dayMs + 1;
  const offset = new Date(start).getUTCDay();
  const weeks = Math.ceil((offset + count) / 7);
  const days = Array.from({ length: count }, (_, index) => new Date(start + index * dayMs).toISOString().slice(0, 10));
  return { days, offset, weeks };
}

/** A week per column. Only the selected day enters the tab order. */
export function DiaryCalendar({ date, dates, failedDates, zh, disabled, onSelect }: {
  date: string; dates: Set<string>; failedDates: Set<string>; zh: boolean; disabled: boolean; onSelect(date: string): void;
}): JSX.Element {
  const year = date.slice(0, 4);
  const { days, offset, weeks } = useMemo(() => calendar(year), [year]);
  const viewport = useRef<ComponentRef<'div'>>(null);
  const weekdays = zh ? ['日', '一', '二', '三', '四', '五', '六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = zh ? Array.from({ length: 12 }, (_, index) => `${index + 1}月`) : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Keep the active square in the horizontal viewport without shifting the page or reader.
  useLayoutEffect(() => {
    const root = viewport.current;
    const cell = root?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!root || !cell) return;
    const bounds = root.getBoundingClientRect(), square = cell.getBoundingClientRect();
    const gutter = root.querySelector('.diary-weekday')?.getBoundingClientRect().width ?? 0;
    if (square.left < bounds.left + gutter + 4) root.scrollLeft += square.left - (bounds.left + gutter + 4);
    else if (square.right > bounds.right - 4) root.scrollLeft += square.right - (bounds.right - 4);
  }, [date]);

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const targets: Record<string, number> = {
      ArrowRight: index + 7, ArrowLeft: index - 7, ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: days.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const next = days[Math.min(days.length - 1, Math.max(0, targets[event.key]!))]!;
    onSelect(next);
    viewport.current?.querySelector<HTMLElement>(`[data-date="${next}"]`)?.focus({ preventScroll: true });
  };
  return <div className="diary-calendar-viewport" ref={viewport}>
    <div className="diary-calendar" style={{ '--diary-weeks': weeks } as CSSProperties}>
      <div className="diary-calendar-line diary-months" aria-hidden="true">
        {days.map((day, index) => day.endsWith('-01') && <span key={day} style={{ gridColumnStart: 2 + Math.floor((index + offset) / 7) }}>{months[Number(day.slice(5, 7)) - 1]}</span>)}
      </div>
      <div role="grid" aria-description={zh ? '上下方向键移动一天，左右方向键移动一周。' : 'Up and down move one day. Left and right move one week.'} aria-label={zh ? `${year} 年日记日历` : `${year} diary calendar`}>
        {weekdays.map((weekday, row) => <div className="diary-calendar-line" key={weekday} role="row">
          <span role="rowheader" className="diary-weekday">{weekday}</span>
          {Array.from({ length: weeks }, (_, column) => {
            const index = column * 7 + row - offset;
            const day = days[index];
            if (day === undefined) return <span key={column} role="presentation" />;
            const hasDiary = dates.has(day), canRetry = failedDates.has(day);
            const state = hasDiary ? (zh ? '有日记' : 'Diary available') : canRetry ? (zh ? '可补写' : 'Retry available') : (zh ? '没有日记' : 'No diary');
            return <button role="gridcell" type="button" key={column} className="diary-day" data-date={day} data-written={hasDiary} data-failed={canRetry}
              aria-label={day + ' · ' + state} title={day + ' · ' + state} aria-selected={day === date} tabIndex={day === date ? 0 : -1}
              disabled={disabled} onClick={() => onSelect(day)} onKeyDown={event => move(event, index)} />;
          })}
        </div>)}
      </div>
    </div>
  </div>;
}
