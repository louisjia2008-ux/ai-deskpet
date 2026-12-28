import type { JSX } from 'react';
import type { ResolvedLocale } from '../../shared/contracts';
import { ResearchCard } from './ResearchCard';
import type { ResearchCardApi } from './ResearchCard';
import type { ResearchTasksState } from './use-research-tasks';

/** Everything handed to her, in one place. New work starts by asking for it in chat, so there is no form here. */
export const ResearchTasks = ({ state, api, locale, onAsk, onOpenSession }: {
  state: ResearchTasksState; api: ResearchCardApi; locale: ResolvedLocale; onAsk(): void; onOpenSession(sessionId: string): void;
}): JSX.Element => {
  const zh = locale === 'zh-CN';
  return <section className="research-tasks" aria-label={zh ? '交给她的事' : 'Handed over'}>
    <div className="page-lede"><p>{zh ? '要多查几处、写成报告的事，在聊天里直接说就行。她在后台做，做完把结果发回那段聊天。' : 'For anything that needs several sources or a written report, just say so in chat. She works in the background and posts the result there.'}</p>
      <button type="button" onClick={onAsk}>{zh ? '去说一声' : 'Ask in chat'}</button></div>
    {state.failed && <p role="alert">{zh ? '没读到任务。' : 'Could not read the tasks.'} <button type="button" className="secondary" onClick={state.reload}>{zh ? '再读一次' : 'Retry'}</button></p>}
    {state.loaded && !state.tasks.length && !state.failed && <p className="empty-note">{zh ? '还没有交给她的事。比如：“帮我比较三款 2000 元内的降噪耳机，写个报告。”' : 'Nothing yet. For example: “Compare three noise-cancelling headphones under $300 and write it up.”'}</p>}
    <div className="research-list">{state.tasks.map(task => <ResearchCard key={task.id} task={task} api={api} locale={locale} onOpenSession={onOpenSession} onOpenOrigin={onOpenSession} />)}</div>
  </section>;
};
