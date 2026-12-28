import { ArrowClockwise, ArrowSquareOut, ChatCircleDots, CheckCircle, FileText, Pause, Play, Stop, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, JSX } from 'react';
import type { ResolvedLocale } from '../../shared/contracts';
import { RESEARCH_PAUSED } from '../../shared/research-tasks';
import type { ResearchTasksApi, ResearchTaskView } from '../../shared/research-tasks';
import './research-card.css';

export type ResearchCardApi = Pick<ResearchTasksApi, 'pause' | 'resume' | 'cancel' | 'openResult'>;

const steps: Record<string, [string, string]> = {
  'web.search': ['正在搜索', 'Searching'], 'web.read': ['正在读网页', 'Reading a page'], 'math.calculate': ['正在算', 'Calculating'],
  'task.update': ['正在理计划', 'Updating the plan'], 'workspace.write': ['正在写报告', 'Writing the report'], 'workspace.read': ['正在看草稿', 'Reading the draft'],
  responding: ['正在写结果', 'Writing up'], composing: ['正在整理', 'Putting it together'], recovering: ['卡了一下，正在重试', 'Retrying'],
};
export const researchPaused = (task: ResearchTaskView): boolean => task.status === 'interrupted' && task.errorCode === RESEARCH_PAUSED;
const active = (task: ResearchTaskView): boolean => task.status === 'queued' || task.status === 'running';

const headline = (task: ResearchTaskView, zh: boolean): string => {
  if (task.status === 'running') { const step = task.live?.step ? steps[task.live.step] : undefined; return step ? step[zh ? 0 : 1] : zh ? '正在想' : 'Thinking'; }
  if (researchPaused(task)) return zh ? '已暂停' : 'Paused';
  return { queued: zh ? '排队中，前一件做完就开始' : 'Waiting for the one before it', completed: zh ? '查好了' : 'Done',
    partial: zh ? '查到一部分' : 'Partly done', failed: zh ? '没查成' : 'Did not finish',
    interrupted: zh ? '中途断了，查到的都还在' : 'Cut off; what was found is kept', cancelled: zh ? '已停止' : 'Stopped' }[task.status];
};
/** Why it ended early, only where that tells the owner what to do about it. */
const reason = (task: ResearchTaskView, zh: boolean): string | null => {
  const code = active(task) ? null : task.errorCode;
  if (!code || researchPaused(task)) return null;
  if (code.includes('deadlineExceeded')) return zh ? '时间用完了。接着查会再给一段时间。' : 'It ran out of time. Continuing gives it more.';
  if (code.includes('bindingChanged')) return zh ? '你后来换了模型或权限，这件事接不上了。在聊天里重新说一次就行。' : 'The model or permissions changed since. Ask again in chat.';
  if (task.status === 'failed') return zh ? '可能是网络或模型服务出了问题，可以再试一次。' : 'The network or the model service may have failed. Try again.';
  return null;
};
const elapsed = (from: number, to: number, zh: boolean): string => {
  const minutes = Math.floor(Math.max(0, to - from) / 60_000);
  return minutes < 1 ? (zh ? '不到 1 分钟' : 'under a minute') : zh ? `${minutes} 分钟` : `${minutes} min`;
};

/** One piece of background work: what she is doing, and the few things the owner can do about it. */
export const ResearchCard = ({ task, api, locale, onOpenSession, onOpenOrigin }: {
  task: ResearchTaskView; api: ResearchCardApi; locale: ResolvedLocale;
  onOpenSession?: ((sessionId: string) => void) | undefined; onOpenOrigin?: ((sessionId: string) => void) | undefined;
}): JSX.Element => {
  const zh = locale === 'zh-CN', running = task.status === 'running', busyTask = active(task), paused = researchPaused(task);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false), [note, setNote] = useState(''), [now, setNow] = useState(Date.now());
  // Retrying an unconfirmed continue must not start the work twice.
  const operation = useRef<{ id: string; note: string } | null>(null);
  useEffect(() => { if (!running) return; setNow(Date.now()); const timer = window.setInterval(() => setNow(Date.now()), 15_000); return () => window.clearInterval(timer); }, [running]);
  const act = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true); setError(null);
    try { await work(); return true; }
    catch (cause) {
      const text = cause instanceof Error ? cause.message : '';
      setError(text.includes('research.bindingChanged') ? (zh ? '你后来换了模型或权限，这件事接不上了。在聊天里重新说一次就行。' : 'The model or permissions changed since. Ask again in chat.')
        : text.includes('research.attemptLimit') ? (zh ? '这件事已经接着做了太多次。在聊天里重新说一次吧。' : 'This has been continued too many times. Ask again in chat.')
          : zh ? '没能确认，请再点一次。' : 'Not confirmed. Try once more.');
      return false;
    } finally { setBusy(false); }
  };
  const resume = (text = '') => act(async () => {
    if (operation.current?.note !== text) operation.current = { id: crypto.randomUUID(), note: text };
    if (busyTask) await api.pause(task.id);
    await api.resume({ id: task.id, operationId: operation.current.id, ...(text ? { note: text } : {}) });
    operation.current = null;
  });
  const add = (event: FormEvent): void => {
    event.preventDefault();
    if (note.trim()) void resume(note.trim()).then(done => { if (done) { setNote(''); setAdding(false); } });
  };
  const attempt = task.attempts.at(-1), sources = Math.max(task.live?.sources ?? 0, task.sources.length);
  const facts = [sources > 0 ? (zh ? `${sources} 个来源` : `${sources} source${sources === 1 ? '' : 's'}`) : null,
    running && task.live ? elapsed(Date.parse(task.live.startedAt), now, zh)
      : task.status === 'completed' && attempt?.finishedAt ? elapsed(Date.parse(attempt.startedAt), Date.parse(attempt.finishedAt), zh) : null].filter(Boolean);
  const hasReport = task.artifacts.some(artifact => artifact.path === task.reportPath), why = reason(task, zh), plan = task.live?.plan ?? [];
  const canContinue = !busyTask && task.status !== 'completed' && !task.errorCode?.includes('bindingChanged');
  return <section className="research-card" data-task-id={task.id} data-state={paused ? 'paused' : task.status} aria-label={task.input.goal}>
    <header>
      <span className="research-card-mark" aria-hidden="true">{task.status === 'completed' ? <CheckCircle size={18} weight="fill" />
        : task.status === 'failed' ? <WarningCircle size={18} weight="fill" /> : paused ? <Pause size={16} weight="fill" /> : busyTask ? <i /> : <Stop size={16} weight="fill" />}</span>
      <div><strong>{task.input.goal}</strong>
        <p role="status"><span key={headline(task, zh)}>{headline(task, zh)}</span>{facts.map(fact => <span key={fact}>{fact}</span>)}</p></div>
    </header>
    {running && plan.length > 0 && <ol className="research-card-plan">{plan.slice(0, 6).map((step, index) => <li key={index}>{step}</li>)}</ol>}
    {why && <p className="research-card-note">{why}</p>}
    {!!task.notes?.length && <p className="research-card-note">{zh ? '你补充过：' : 'You added: '}{task.notes.at(-1)}</p>}
    {adding ? <form className="research-card-add" onSubmit={add}>
      <input autoFocus aria-label={zh ? '补充说明' : 'What to add'} maxLength={2000} value={note} disabled={busy}
        placeholder={zh ? '比如：只看今年的，价格换成人民币' : 'For example: this year only'} onChange={event => setNote(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setAdding(false); } }} />
      <button type="submit" disabled={busy || !note.trim()}>{busyTask ? (zh ? '告诉她' : 'Tell her') : zh ? '接着查' : 'Continue'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => setAdding(false)}>{zh ? '算了' : 'Never mind'}</button>
    </form> : <div className="research-card-actions">
      {hasReport && !busyTask && <button type="button" className="secondary" disabled={busy} onClick={() => void act(() => api.openResult(task.id))}><FileText size={15} />{zh ? '看报告' : 'Open report'}</button>}
      {canContinue && <button type="button" className="secondary" disabled={busy} onClick={() => void resume()}>{paused ? <Play size={15} /> : <ArrowClockwise size={15} />}{paused ? (zh ? '继续' : 'Resume') : task.status === 'failed' ? (zh ? '再试一次' : 'Try again') : zh ? '接着查' : 'Continue'}</button>}
      {busyTask && <button type="button" className="secondary" disabled={busy} onClick={() => void act(() => api.pause(task.id))}><Pause size={15} />{zh ? '暂停' : 'Pause'}</button>}
      {!task.errorCode?.includes('bindingChanged') && <button type="button" className="secondary" disabled={busy} onClick={() => setAdding(true)}><ChatCircleDots size={15} />{zh ? '补一句' : 'Add something'}</button>}
      {task.sessionId && onOpenSession && <button type="button" className="secondary" onClick={() => onOpenSession(task.sessionId!)}><ArrowSquareOut size={15} />{zh ? '看过程' : 'See the steps'}</button>}
      {task.origin && onOpenOrigin && <button type="button" className="secondary" onClick={() => onOpenOrigin(task.origin!.sessionId)}><ArrowSquareOut size={15} />{zh ? '回到聊天' : 'Back to chat'}</button>}
      {(busyTask || paused) && <button type="button" className="text-button" disabled={busy} onClick={() => void act(() => api.cancel(task.id))}>{zh ? '不查了' : 'Stop'}</button>}
    </div>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!busyTask && task.sources.length > 0 && <details><summary>{zh ? `来源（${task.sources.length}）` : `Sources (${task.sources.length})`}</summary>
      <ul>{task.sources.map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}</a></li>)}</ul></details>}
  </section>;
};
