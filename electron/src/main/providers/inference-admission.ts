import type { ProviderDispatchOptions } from './types';

export type InferencePriority = 'foreground' | 'background';

interface Waiter {
  priority: InferencePriority;
  signal: AbortSignal | undefined;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  abort: () => void;
  onAdmissionState: ProviderDispatchOptions['onAdmissionState'];
}

interface ResourcePool {
  /** What each running request is, in no particular order. */
  held: InferencePriority[];
  capacity: number;
  waiting: Waiter[];
}

interface AdmissionOptions extends ProviderDispatchOptions {
  resourceKey?: string;
  /** How many requests this resource takes at a time. */
  capacity?: number;
}

const cancelled = (signal?: AbortSignal): unknown => signal?.reason ?? new DOMException('Provider request cancelled.', 'AbortError');
const notify = (waiter: Waiter, state: 'queued' | 'running'): void => {
  // Status observers must never interrupt dispatch or strand a held slot.
  try { waiter.onAdmissionState?.(state); } catch { /* Observability is best-effort. */ }
};

/** In-process inference slots per resource, one unless the caller says more, shared by chat and text jobs.
 * Foreground waiters take the next free slot; an active request is not preempted.
 * Where there is more than one slot, background work never takes the last.
 * This is transport admission, not proof that a remote server stopped computing. */
export class InferenceAdmission {
  readonly #pools = new Map<string, ResourcePool>();

  acquire(priority: InferencePriority, signal?: AbortSignal, options: AdmissionOptions = {}): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(cancelled(signal));
    const resourceKey = options.resourceKey ?? 'default';
    const pool = this.#pools.get(resourceKey) ?? { held: [], capacity: 1, waiting: [] };
    pool.capacity = Math.max(1, options.capacity ?? 1);
    this.#pools.set(resourceKey, pool);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        priority, signal, resolve, reject, onAdmissionState: options.onAdmissionState,
        abort: () => {
          const index = pool.waiting.indexOf(waiter);
          if (index < 0) return;
          pool.waiting.splice(index, 1);
          signal?.removeEventListener('abort', waiter.abort);
          reject(cancelled(signal));
          this.#drain(resourceKey, pool);
        },
      };
      pool.waiting.push(waiter);
      signal?.addEventListener('abort', waiter.abort, { once: true });
      if (!this.#admits(pool, priority)) notify(waiter, 'queued');
      this.#drain(resourceKey, pool);
    });
  }

  /** Nobody holds or waits for this resource. */
  idle(resourceKey: string): boolean { return !this.#pools.has(resourceKey); }

  #admits(pool: ResourcePool, priority: InferencePriority): boolean {
    if (pool.held.length >= pool.capacity) return false;
    return priority === 'foreground' || pool.capacity === 1 || pool.held.filter((item) => item === 'background').length < pool.capacity - 1;
  }

  #drain(resourceKey: string, pool: ResourcePool): void {
    if (pool.waiting.length === 0) { if (pool.held.length === 0) this.#pools.delete(resourceKey); return; }
    const foreground = pool.waiting.findIndex((waiter) => waiter.priority === 'foreground');
    if (!this.#admits(pool, foreground < 0 ? 'background' : 'foreground')) return;
    const waiter = pool.waiting.splice(foreground < 0 ? 0 : foreground, 1)[0]!;
    waiter.signal?.removeEventListener('abort', waiter.abort);
    if (waiter.signal?.aborted) { waiter.reject(cancelled(waiter.signal)); this.#drain(resourceKey, pool); return; }
    pool.held.push(waiter.priority);
    let released = false;
    notify(waiter, 'running');
    waiter.resolve(() => {
      if (released) return;
      released = true;
      pool.held.splice(pool.held.indexOf(waiter.priority), 1);
      this.#drain(resourceKey, pool);
    });
    this.#drain(resourceKey, pool);
  }
}
