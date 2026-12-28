import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResearchTasksApi, ResearchTaskView } from '../../shared/research-tasks';
import { RESEARCH_PAUSED } from '../../shared/research-tasks';
import { ResearchTasks } from './ResearchTasks';
import { useResearchTasks } from './use-research-tasks';

afterEach(cleanup);
const at = '2026-12-28T00:00:00.000Z';
const makeTask = (patch: Partial<ResearchTaskView> = {}): ResearchTaskView => {
  const id = crypto.randomUUID(), operationId = crypto.randomUUID();
  return { id, profileId: crypto.randomUUID(), operationId, specDigest: 'a'.repeat(64),
    input: { operationId, goal: '比较三款降噪耳机', material: '', providerId: crypto.randomUUID(), model: null, allowRemote: false, maxMinutes: 15, maxToolCalls: 30 },
    binding: { fingerprint: 'b'.repeat(64), destination: 'local' }, sessionId: crypto.randomUUID(), reportPath: `research/${id}/report.md`,
    status: 'queued', pendingOperationId: operationId, currentAttemptId: null, queueSequence: 1, resumeOperationIds: [],
    createdAt: at, updatedAt: at, cancelRequestedAt: null, summary: '', errorCode: null, artifacts: [], sources: [], attempts: [], ...patch };
};
const fixture = (initial: ResearchTaskView[] = []) => {
  const tasks = structuredClone(initial); let changed: (() => void) | undefined;
  const update = (id: string, patch: Partial<ResearchTaskView>) => { const task = tasks.find(item => item.id === id)!; Object.assign(task, patch); changed?.(); return Promise.resolve(structuredClone(task)); };
  const unsubscribe = vi.fn();
  const api = {
    list: vi.fn<ResearchTasksApi['list']>(async () => structuredClone(tasks)),
    pause: vi.fn<ResearchTasksApi['pause']>(id => update(id, { status: 'interrupted', errorCode: RESEARCH_PAUSED })),
    cancel: vi.fn<ResearchTasksApi['cancel']>(id => update(id, { status: 'cancelled', errorCode: 'research.cancelled' })),
    resume: vi.fn<ResearchTasksApi['resume']>(input => update(input.id, { status: 'queued', errorCode: null, ...(input.note ? { notes: [input.note] } : {}) })),
    openResult: vi.fn<ResearchTasksApi['openResult']>(async () => undefined),
    onChanged: (listener: () => void) => { changed = listener; return unsubscribe; },
  };
  return { api, unsubscribe, update };
};
const ask = vi.fn(), open = vi.fn();
const Page = ({ api }: { api: ReturnType<typeof fixture>['api'] }) =>
  <ResearchTasks state={useResearchTasks(api)} api={api} locale="zh-CN" onAsk={ask} onOpenSession={open} />;

describe('background task cards', () => {
  it('has no form and sends the owner to chat instead', async () => {
    const f = fixture(); render(<Page api={f.api} />);
    expect(await screen.findByText(/还没有交给她的事/u)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '去说一声' })); expect(ask).toHaveBeenCalledOnce();
  });

  it('says in plain words what she is doing and pauses, resumes and stops the same task', async () => {
    const task = makeTask({ status: 'running', live: { step: 'web.read', plan: ['找型号', '比价格'], nextStep: '', sources: 3,
      startedAt: new Date(Date.now() - 125_000).toISOString(), deadlineAt: new Date(Date.now() + 600_000).toISOString() } });
    const f = fixture([task]); render(<Page api={f.api} />);
    const card = await screen.findByRole('region', { name: task.input.goal }), status = within(card).getByRole('status');
    expect(status).toHaveTextContent('正在读网页'); expect(status).toHaveTextContent('3 个来源'); expect(status).toHaveTextContent('2 分钟');
    expect(card).toHaveTextContent('比价格');
    fireEvent.click(within(card).getByRole('button', { name: '暂停' }));
    await waitFor(() => expect(status).toHaveTextContent('已暂停'));
    fireEvent.click(within(card).getByRole('button', { name: '继续' }));
    await waitFor(() => expect(status).toHaveTextContent('排队中'));
    expect(f.api.resume).toHaveBeenCalledExactlyOnceWith({ id: task.id, operationId: expect.any(String) });
    fireEvent.click(within(card).getByRole('button', { name: '不查了' }));
    await waitFor(() => expect(status).toHaveTextContent('已停止'));
  });

  it('pauses running work before handing over an added note, and keeps the note until it is accepted', async () => {
    const task = makeTask({ status: 'running' }), f = fixture([task]);
    f.api.resume.mockRejectedValueOnce(new Error('repository.commitUncertain'));
    render(<Page api={f.api} />);
    const card = await screen.findByRole('region', { name: task.input.goal });
    fireEvent.click(within(card).getByRole('button', { name: '补一句' }));
    fireEvent.change(within(card).getByRole('textbox', { name: '补充说明' }), { target: { value: '只看今年的' } });
    fireEvent.click(within(card).getByRole('button', { name: '告诉她' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('请再点一次');
    expect(f.api.pause).toHaveBeenCalledOnce();
    expect(within(card).getByRole('textbox', { name: '补充说明' })).toHaveValue('只看今年的');
    fireEvent.click(within(card).getByRole('button', { name: '接着查' }));
    await waitFor(() => expect(card).toHaveTextContent('你补充过：只看今年的'));
    // The retry is the same request, so it can never start the work twice.
    expect(f.api.resume.mock.calls[1]?.[0]).toEqual(f.api.resume.mock.calls[0]?.[0]);
    expect(within(card).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('offers the report only when one was saved, and lists sources for finished work', async () => {
    const done = makeTask({ status: 'completed', sources: [{ url: 'https://example.com/a', title: '<img src=x> 来源' }] });
    done.artifacts = [{ path: done.reportPath, bytes: 10, sha256: 'c'.repeat(64) }];
    const partial = makeTask({ status: 'partial', errorCode: 'research.deadlineExceeded', input: { ...done.input, goal: '另一件事' } });
    const f = fixture([done, partial]); render(<Page api={f.api} />);
    const card = await screen.findByRole('region', { name: done.input.goal }), other = screen.getByRole('region', { name: '另一件事' });
    expect(within(card).getByRole('status')).toHaveTextContent('查好了'); expect(card.querySelector('img')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: '看报告' })); await waitFor(() => expect(f.api.openResult).toHaveBeenCalledWith(done.id));
    expect(within(card).queryByRole('button', { name: '接着查' })).not.toBeInTheDocument();
    expect(other).toHaveTextContent('时间用完了'); expect(within(other).queryByRole('button', { name: '看报告' })).not.toBeInTheDocument();
    fireEvent.click(within(other).getByRole('button', { name: '看过程' })); expect(open).toHaveBeenCalledWith(partial.sessionId);
  });

  it('tells the owner to ask again when the model changed, instead of offering a button that cannot work', async () => {
    const task = makeTask({ status: 'failed', errorCode: 'research.bindingChanged' }), f = fixture([task]);
    const view = render(<Page api={f.api} />);
    const card = await screen.findByRole('region', { name: task.input.goal });
    expect(card).toHaveTextContent('在聊天里重新说一次就行');
    for (const name of ['再试一次', '接着查', '补一句']) expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument();
    view.unmount(); expect(f.unsubscribe).toHaveBeenCalledOnce(); expect(f.api.cancel).not.toHaveBeenCalled();
  });
});
