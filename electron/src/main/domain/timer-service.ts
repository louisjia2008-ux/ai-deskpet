import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ChatTimer, TimerReceipt } from '../../shared';
import type { DomainRepository } from './repository';
import { formatTimerDeadline } from '../../shared/timer-time';

export interface TimerCreationResult extends TimerReceipt { localDueAt: string }
export interface SystemTimers {
  authorize(id: string): Promise<boolean>;
  schedule(timer: ChatTimer): Promise<boolean>;
  cancel(id: string): Promise<void>;
  hasRequest(id: string): Promise<boolean>;
}

const inputSchema = z.object({ seconds: z.number().int().min(1).max(86_400), label: z.string().max(240) }).strict();

// Absolute deadlines survive process exits and sleep. The host checks on start
// and every second; only this serialized delivery path can complete a timer.
export class TimerService {
  #operations: Promise<unknown> = Promise.resolve();
  readonly #openedAt = Date.now();
  constructor(private readonly repository: DomainRepository, private readonly notify: (timer: ChatTimer) => Promise<void>,
    private readonly timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone, private readonly system?: SystemTimers,
    private readonly showBubble?: (timer: ChatTimer) => Promise<void>) {}

  list(): ChatTimer[] { return this.repository.read('timers'); }

  async create(seconds: number, label: string, now = new Date(), assertAuthorized: () => void = () => undefined, id: string = randomUUID()): Promise<TimerCreationResult> {
    inputSchema.parse({ seconds, label });
    return this.#serialize(async () => {
      assertAuthorized();
      let timer = this.list().find(item => item.id === id);
      if (timer) {
        if (timer.label !== label || Date.parse(timer.dueAt) - Date.parse(timer.createdAt) !== seconds * 1000) throw Error('timer.conflict');
      } else {
        timer = { id, label, createdAt: now.toISOString(), dueAt: new Date(now.getTime() + seconds * 1_000).toISOString(),
          status: 'pending', completedAt: null, delivery: this.system ? 'unconfirmed' : 'app' };
        const accepted = timer;
        await this.repository.transaction(state => { assertAuthorized(); state.timers.push(accepted); });
        if (this.system) timer.delivery = await this.#handoff(timer);
      }
      const timeZone = this.timeZone();
      return { timerId: id, label, seconds, dueAt: timer.dueAt, timeZone, localDueAt: formatTimerDeadline(timer.dueAt, timeZone), delivery: timer.delivery ?? 'app' };
    });
  }

  async #setDelivery(id: string, delivery: NonNullable<ChatTimer['delivery']>): Promise<void> {
    await this.repository.transaction(state => {
      const timer = state.timers.find(item => item.id === id);
      if (timer?.status === 'pending') timer.delivery = delivery;
    });
  }

  async #handoff(timer: ChatTimer): Promise<NonNullable<ChatTimer['delivery']>> {
    // A durable reservation and stable OS identifier allow recovery if the
    // process exits after submission but before recording the acknowledgement.
    if (timer.delivery !== 'unconfirmed') await this.#setDelivery(timer.id, 'unconfirmed');
    let delivery: 'system' | 'app';
    try { delivery = await this.system!.schedule(timer) ? 'system' : 'app'; }
    catch { return 'unconfirmed'; }
    await this.#setDelivery(timer.id, delivery);
    return delivery;
  }

  async enableSystem(id: string): Promise<boolean> {
    if (!this.system || !this.list().some(timer => timer.id === id && timer.status === 'pending' && !timer.wechat)) return false;
    // A permissions dialog must not hold up other timers or cancellation.
    if (!await this.system.authorize(id)) return false;
    return this.#serialize(async () => {
      const timer = this.list().find(item => item.id === id);
      if (timer?.status !== 'pending' || Date.parse(timer.dueAt) <= Date.now()) return false;
      if (timer.delivery === 'system') return true;
      return await this.#handoff(timer) === 'system';
    });
  }

  async recover(): Promise<void> {
    const system = this.system;
    if (!system) return;
    for (const saved of this.list()) {
      if (saved.systemCancelPending) await this.cancel(saved.id).catch(() => undefined);
      else if (saved.status === 'pending' && saved.delivery === 'unconfirmed') await this.#serialize(async () => {
        const timer = this.list().find(item => item.id === saved.id);
        if (timer?.status !== 'pending' || timer.delivery !== 'unconfirmed' || Date.parse(timer.dueAt) <= Date.now()) return;
        if (await system.hasRequest(timer.id)) await this.#setDelivery(timer.id, 'system');
        else await this.#handoff(timer);
      }).catch(() => undefined);
    }
  }
  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#operations.then(operation, operation);
    this.#operations = next.catch(() => undefined);
    return next;
  }

  cancel(id: string): Promise<void> {
    return this.#serialize(async () => {
      const external = await this.repository.transaction(state => {
        const timer = state.timers.find(item => item.id === id);
        if (!timer || (timer.status !== 'pending' && !timer.systemCancelPending)) return false;
        timer.status = 'cancelled';
        if (timer.delivery === 'system' || timer.delivery === 'unconfirmed') timer.systemCancelPending = true;
        return timer.systemCancelPending === true;
      });
      if (!external) return;
      if (!this.system) throw Error('timer.systemUnconfirmed');
      await this.system.cancel(id);
      await this.repository.transaction(state => { const timer = state.timers.find(item => item.id === id); if (timer) delete timer.systemCancelPending; });
    });
  }

  tick(now = new Date()): Promise<number> {
    return this.#serialize(async () => {
      let completed = 0;
      for (const timer of this.list().filter((item) => !item.wechat && item.status === 'pending' && Date.parse(item.dueAt) <= now.getTime())) {
        // Persist after successful handoff; a failed notification stays pending.
        // OS delivery and a file commit cannot form one atomic transaction.
        let delivery = timer.delivery ?? 'app';
        if (delivery === 'unconfirmed') {
          // A missing receipt is not delivery. Check pending and delivered IDs;
          // fall back to an app reminder if the OS cannot account for this one.
          delivery = await this.system?.hasRequest(timer.id).catch(() => false) ? 'system' : 'app';
        }
        if (delivery === 'app') await this.notify(timer);
        await this.repository.transaction((state) => {
          const current = state.timers.find((item) => item.id === timer.id);
          if (current?.status === 'pending') { current.delivery = delivery; current.status = 'completed'; current.completedAt = now.toISOString(); }
        });
        // Preserve the pet's visible cue while open, without a second OS alert
        // or a catch-up bubble for a notification from before this launch.
        if (delivery === 'system' && Date.parse(timer.dueAt) > this.#openedAt) await this.showBubble?.(timer).catch(() => undefined);
        completed += 1;
      }
      return completed;
    });
  }
}
