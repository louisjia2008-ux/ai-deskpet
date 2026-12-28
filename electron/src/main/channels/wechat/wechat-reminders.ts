import { randomUUID } from 'node:crypto';
import type { ChatTimer } from '../../../shared/contracts';
import type { DomainRepository } from '../../domain/repository';
import { REMINDER_GRACE_MS, spokenReminder } from '../qq/qq-reminders';
import { wechatAssistantDeliveryId } from './wechat-assistant';
import type { OwnerDeliveryOutcome } from './wechat-channel';

/** Past this the owner needs it more than WeChat does, so the Mac rings while WeChat is still being tried. */
const RING_AFTER_MS = 2 * 60_000;
const MAX_PENDING = 50;
const wait = (attempts: number): number => Math.min(600_000, 30_000 * 2 ** Math.min(5, attempts - 1));

interface Options {
  available(): boolean;
  /** The owner chat that may be written to now, or null while WeChat cannot say. */
  binding(): Promise<string | null>;
  deliver(input: { binding: string; deliveryId: string; text: string }): Promise<OwnerDeliveryOutcome>;
  ring(timer: ChatTimer): Promise<void>;
  changed(): void;
  now?: () => number;
}

/** One-time reminders the owner asked for in their own WeChat chat, sent back there word for word without a model.
 * They live with the desktop timers, so the owner sees and cancels both in one list. */
export class WeChatReminders {
  #work: Promise<void> | null = null;
  readonly #now: () => number;
  constructor(private readonly repository: Pick<DomainRepository, 'read' | 'transaction'>, private readonly options: Options) { this.#now = options.now ?? Date.now; }

  list(binding: string): ChatTimer[] {
    return this.repository.read('timers').filter(timer => timer.wechat?.binding === binding && timer.status === 'pending').sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  }

  /** The same words for the same minute are one reminder, so a turn that WeChat replays cannot set it twice. */
  async create(input: { label: string; due: Date; binding: string }, assertCurrent: () => void): Promise<ChatTimer> {
    const timer = await this.repository.transaction(state => {
      assertCurrent();
      const own = state.timers.filter(item => item.wechat?.binding === input.binding && item.status === 'pending');
      const same = own.find(item => item.label === input.label && Math.abs(Date.parse(item.dueAt) - input.due.getTime()) < 60_000);
      if (same) return structuredClone(same);
      if (own.length >= MAX_PENDING) throw new Error('reminder.full');
      const created: ChatTimer = { id: randomUUID(), label: input.label, dueAt: input.due.toISOString(), createdAt: new Date(this.#now()).toISOString(),
        status: 'pending', completedAt: null, wechat: { binding: input.binding, attempts: 0, nextAttemptAt: null } };
      state.timers.push(created);
      return structuredClone(created);
    });
    this.options.changed();
    return timer;
  }

  async cancel(id: string, binding: string, assertCurrent: () => void): Promise<ChatTimer | null> {
    const cancelled = await this.repository.transaction(state => {
      assertCurrent();
      const timer = state.timers.find(item => item.id === id && item.wechat?.binding === binding && item.status === 'pending');
      if (!timer) return null;
      timer.status = 'cancelled';
      return structuredClone(timer);
    });
    if (cancelled) this.options.changed();
    return cancelled;
  }

  /** Sending drives a real chat window and can take minutes, so callers never wait for it. */
  tick(): Promise<void> {
    if (!this.options.available()) return Promise.resolve();
    this.#work ??= this.#tick().finally(() => { this.#work = null; });
    return this.#work;
  }

  async #tick(): Promise<void> {
    const now = this.#now();
    const due = this.repository.read('timers').filter(timer => timer.wechat && timer.status === 'pending' && Date.parse(timer.dueAt) <= now
      && Date.parse(timer.wechat.nextAttemptAt ?? timer.dueAt) <= now).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    for (const timer of due) {
      if (!this.options.available()) return;
      await this.#send(timer);
    }
  }

  async #send(timer: ChatTimer): Promise<void> {
    const late = this.#now() - Date.parse(timer.dueAt);
    const binding = await this.options.binding().catch(() => null);
    let outcome: OwnerDeliveryOutcome | { status: 'failed' } = { status: 'retry' };
    // A different owner chat than the one that asked never receives it.
    if (late > REMINDER_GRACE_MS || binding && binding !== timer.wechat!.binding) outcome = { status: 'failed' };
    else if (binding && this.list(binding).some(item => item.id === timer.id)) {
      outcome = await this.options.deliver({ binding, deliveryId: wechatAssistantDeliveryId(timer.id),
        text: spokenReminder(timer.label, new Date(timer.dueAt), new Date(this.#now())) }).catch(() => ({ status: 'uncertain' as const }));
    }
    const ring = !timer.wechat!.rang && (outcome.status === 'uncertain' || outcome.status === 'failed' || outcome.status === 'retry' && late >= RING_AFTER_MS)
      && await this.options.ring(timer).then(() => true, () => false);
    await this.repository.transaction(state => {
      const current = state.timers.find(item => item.id === timer.id);
      if (!current?.wechat || current.status !== 'pending') return;
      if (ring) current.wechat.rang = true;
      if (outcome.status === 'retry') {
        current.wechat.attempts++;
        current.wechat.nextAttemptAt = new Date(this.#now() + wait(current.wechat.attempts)).toISOString();
        return;
      }
      current.wechat.outcome = outcome.status;
      current.status = 'completed'; current.completedAt = new Date(this.#now()).toISOString();
    });
    this.options.changed();
  }
}
