import { randomUUID } from 'node:crypto';

import type { DeskTask, FocusSession } from '../../shared';
import type { DomainRepository } from './repository';
import type { PersistentFocus, PersistentState } from './schemas';
import { operationUuid } from './operation-uuid';

const publicFocus = (focus: PersistentFocus): FocusSession => ({
  id: focus.id,
  taskId: focus.taskId,
  startedAt: focus.startedAt,
  plannedSeconds: focus.plannedSeconds,
  elapsedSeconds: focus.elapsedSeconds,
  status: focus.status,
});

const addRunningElapsed = (focus: PersistentFocus, now: Date): void => {
  if (focus.status === 'running' && focus.lastResumedAt !== null) {
    const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(focus.lastResumedAt)) / 1_000));
    focus.elapsedSeconds = Math.min(focus.plannedSeconds, focus.elapsedSeconds + seconds);
  }
};

function beginFocus(state: PersistentState, taskId: string | null, plannedSeconds: number, now: Date): FocusSession {
  if (state.focus?.status === 'running' || state.focus?.status === 'paused') throw new Error('A focus session is already active.');
  if (taskId && !state.tasks.some(task => task.id === taskId && (task.status === 'todo' || task.status === 'doing'))) {
    throw new Error('No open task with that ID.');
  }
  state.focus = { id: randomUUID(), taskId, startedAt: now.toISOString(), lastResumedAt: now.toISOString(),
    plannedSeconds, elapsedSeconds: 0, status: 'running' };
  return publicFocus(state.focus);
}

export class TaskService {
  constructor(private readonly repository: DomainRepository) {}

  list(): DeskTask[] {
    return this.repository.read('tasks');
  }

  /** One approved handoff creates the to-do and optional focus together. Replays
   * never reopen a completed to-do or restart a finished focus session. */
  async accept(input: { id: string; title: string; dueAt: string | null; focusMinutes?: number | undefined; fromWeChat?: true },
    guard: () => void | Promise<void>): Promise<void> {
    const receipt = operationUuid(JSON.stringify([input.title, input.dueAt, input.focusMinutes ?? null, !!input.fromWeChat]));
    await this.repository.transaction(async state => {
      await guard();
      const existing = state.tasks.find(task => task.id === input.id);
      if (existing) {
        if (existing.creationReceipt !== receipt) throw new Error('Task creation conflict.');
        return;
      }
      const now = new Date();
      state.tasks.push({ id: input.id, title: input.title, dueAt: input.dueAt, status: 'todo', notes: '',
        createdAt: now.toISOString(), updatedAt: now.toISOString(), creationReceipt: receipt, ...(input.fromWeChat ? { fromWeChat: true } : {}) });
      if (input.focusMinutes) beginFocus(state, input.id, input.focusMinutes * 60, now);
    });
  }

  async upsert(
    input: Pick<DeskTask, 'id' | 'title' | 'notes' | 'status' | 'dueAt'>,
    now = new Date(),
  ): Promise<DeskTask> {
    return this.repository.transaction((state) => {
      const existing = state.tasks.find((item) => item.id === input.id);
      if (existing !== undefined) {
        Object.assign(existing, input, { updatedAt: now.toISOString() });
        return structuredClone(existing);
      }
      const task: DeskTask = { ...input, createdAt: now.toISOString(), updatedAt: now.toISOString() };
      state.tasks.push(task);
      return task;
    });
  }

  async remove(id: string): Promise<void> {
    await this.repository.transaction((state) => {
      state.tasks = state.tasks.filter((item) => item.id !== id);
    });
  }

  getFocus(now = new Date()): FocusSession | null {
    const focus = this.repository.read('focus');
    if (focus !== null) addRunningElapsed(focus, now);
    return focus === null ? null : publicFocus(focus);
  }

  async completeDueFocus(now = new Date()): Promise<FocusSession | null> {
    const current = this.getFocus(now);
    if (current?.status !== 'running' || current.elapsedSeconds < current.plannedSeconds) return null;
    return this.repository.transaction((state) => {
      if (state.focus?.status !== 'running') return null;
      addRunningElapsed(state.focus, now);
      if (state.focus.elapsedSeconds < state.focus.plannedSeconds) return null;
      state.focus.status = 'completed';
      state.focus.lastResumedAt = null;
      return publicFocus(state.focus);
    });
  }

  async startFocus(taskId: string | null, plannedSeconds: number, now = new Date()): Promise<FocusSession> {
    return this.repository.transaction(state => beginFocus(state, taskId, plannedSeconds, now));
  }

  async pauseFocus(now = new Date()): Promise<FocusSession> {
    return this.repository.transaction((state) => {
      if (state.focus?.status !== 'running') {
        throw new Error('No running focus session.');
      }
      addRunningElapsed(state.focus, now);
      state.focus.status = 'paused';
      state.focus.lastResumedAt = null;
      return publicFocus(state.focus);
    });
  }

  async resumeFocus(now = new Date()): Promise<FocusSession> {
    return this.repository.transaction((state) => {
      if (state.focus?.status !== 'paused') {
        throw new Error('No paused focus session.');
      }
      state.focus.status = 'running';
      state.focus.lastResumedAt = now.toISOString();
      return publicFocus(state.focus);
    });
  }

  async stopFocus(status: 'completed' | 'cancelled', now = new Date()): Promise<FocusSession> {
    return this.repository.transaction((state) => {
      if (state.focus === null || (state.focus.status !== 'running' && state.focus.status !== 'paused')) {
        throw new Error('No active focus session.');
      }
      addRunningElapsed(state.focus, now);
      state.focus.status = status;
      state.focus.lastResumedAt = null;
      return publicFocus(state.focus);
    });
  }
}
