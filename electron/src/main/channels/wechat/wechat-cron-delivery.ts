import type { HealthItem } from '../../../shared/attention';
import type { ChatCronRun, ChatCronState, ChatCronStore, WeChatCronSource, WeChatCronDelivery } from '../../../shared/chat-cron';
import type { OwnerDeliveryOutcome } from './wechat-channel';
import { wechatAssistantSessionIds } from './wechat-transcript';

export type WeChatCronOrigin = { kind: 'desktop' | 'waiting' | 'revoked' } | { kind: 'owner'; binding: string };

/** Version 8 is a lookup hint only. Authority comes from the host's verified
 * owner binding and the exact deterministic session ID. Legacy private sessions
 * can retain their origin through a confirmed command binding or channel history. */
export function cronOwnerOrigin(sessionId: string, live: string | null, expected: string | undefined, legacyWeChat: boolean): WeChatCronOrigin {
  if (live && wechatAssistantSessionIds(live).includes(sessionId)) {
    return expected && expected !== live ? { kind: 'revoked' } : { kind: 'owner', binding: live };
  }
  if (expected || legacyWeChat) return { kind: live ? 'revoked' : 'waiting' };
  return { kind: 'desktop' };
}

const iso = (now: number): string => new Date(now).toISOString();
const retryDelay = (attempts: number): number => Math.min(300_000, 30_000 * 2 ** Math.min(4, Math.max(0, attempts - 1)));
export function initialWeChatDelivery(source: WeChatCronSource, run: ChatCronRun, nextAt: string | null, now: number): WeChatCronDelivery {
  const firstBindingFailure = run.wechatBindingWait?.firstAt ?? null;
  return { ...source, status: 'queued', attempts: 0, updatedAt: iso(now), nextAttemptAt: iso(now),
    expiresAt: iso(Math.min(Date.parse(run.dueAt) + 2 * 3_600_000, nextAt ? Date.parse(nextAt) : Infinity)),
    firstFailureAt: firstBindingFailure, firstErrorCode: firstBindingFailure ? 'wechat.send_target_unbound' : null,
    lastFailureAt: firstBindingFailure, lastErrorCode: firstBindingFailure ? 'wechat.send_target_unbound' : null };
}

type Outcome = OwnerDeliveryOutcome | { status: 'failed'; code: string };
type Send = (run: ChatCronRun, item: WeChatCronDelivery, beforeDispatch: () => Promise<boolean>) => Promise<Outcome>;

function current(state: ChatCronState, run: ChatCronRun): boolean {
  const schedule = state.chatCronSchedules.find(item => item.id === run.scheduleId);
  return !!schedule && schedule.enabled && !schedule.channel && !schedule.cancelledAt && schedule.revision === run.scheduleRevision
    && schedule.sessionId === run.sessionId && run.status === 'succeeded'
    && state.chatSessions.some(s => s.id === run.sessionId && !s.archivedAt && !s.deletedAt && !s.channelBindingId);
}

export class WeChatCronDeliveryService {
  #work: Promise<void> | null = null;

  constructor(private readonly store: ChatCronStore, private readonly send: Send, private readonly available: () => boolean,
    private readonly blocked: (scheduleId: string) => boolean, private readonly changed: () => void, private readonly now = Date.now) {}
  get active(): boolean { return !!this.#work; }
  async drain(): Promise<void> { await this.#work; }
  tick(): Promise<void> {
    if (!this.available()) return Promise.resolve();
    this.#work ??= this.#tick().finally(() => { this.#work = null; });
    return this.#work;
  }
  async #tick(): Promise<void> {
    const now = this.now();
    const runs = this.store.read?.('chatCronRuns') ?? this.store.snapshot().chatCronRuns;
    if (!runs.some(run => run.wechatDelivery && ['queued', 'sending', 'retry'].includes(run.wechatDelivery.status))) return;
    const initial = this.store.snapshot();
    const due = initial.chatCronRuns.filter(run => {
      const d = run.wechatDelivery;
      return d && (d.status === 'sending' || (d.status === 'queued' || d.status === 'retry') &&
        (Date.parse(d.nextAttemptAt) <= now || Date.parse(d.expiresAt) <= now || !current(initial, run) || this.blocked(run.scheduleId)));
    });
    for (const run of due) {
      if (!this.available()) return;
      const item = run.wechatDelivery!;
      if (item.status === 'sending') { await this.#finish(run.id, 'uncertain', 'wechat.cronDeliveryUncertain'); continue; }
      const invalid = () => Date.parse(item.expiresAt) <= this.now() ? 'wechat.cronExpired'
        : this.blocked(run.scheduleId) || !current(this.store.snapshot(), run) ? 'wechat.cronRevoked' : null;
      const reason = invalid();
      if (reason) { await this.#finish(run.id, 'failed', reason); continue; }
      let dispatched = false;
      const beforeDispatch = async (): Promise<boolean> => {
        const permitted = await this.store.transaction(state => {
          const live = state.chatCronRuns.find(r => r.id === run.id);
          const d = live?.wechatDelivery;
          if (!live || !d || !['queued', 'retry'].includes(d.status) || !current(state, live) || this.blocked(run.scheduleId)
            || !this.available() || Date.parse(d.expiresAt) <= this.now()) return false;
          d.status = 'sending'; d.updatedAt = iso(this.now()); d.attempts++;
          return true;
        });
        if (!permitted || !this.available() || invalid()) return false;
        dispatched = true;
        return true;
      };
      let result: Outcome;
      try { result = await this.send(run, item, beforeDispatch); }
      catch { result = dispatched ? { status: 'uncertain' } : { status: 'retry' }; }
      if (result.status === 'sent' || result.status === 'uncertain') {
        await this.#finish(run.id, result.status, result.status === 'uncertain' ? 'wechat.cronDeliveryUncertain' : null);
      } else {
        const code = invalid() ?? (result.status === 'failed' ? result.code : undefined);
        await this.#finish(run.id, code ? 'failed' : 'retry', code ?? (result.status === 'retry' && result.reason
          ? `wechat.${result.reason}` : 'wechat.cronDeliveryFailed'));
      }
    }
  }
  async #finish(runId: string, status: 'sent' | 'uncertain' | 'failed' | 'retry', code: string | null): Promise<void> {
    await this.store.transaction(state => {
      const d = state.chatCronRuns.find(run => run.id === runId)?.wechatDelivery;
      if (!d || !['queued', 'retry', 'sending'].includes(d.status)) return;
      const now = this.now();
      d.status = status; d.updatedAt = iso(now);
      if (code) {
        d.firstFailureAt ??= d.updatedAt; d.firstErrorCode ??= code; d.lastFailureAt = d.updatedAt; d.lastErrorCode = code;
      }
      if (status === 'retry') d.nextAttemptAt = iso(Math.min(now + retryDelay(d.attempts), Date.parse(d.expiresAt)));
    });
    this.changed();
  }
}

export function wechatCronHealth(runs: readonly ChatCronRun[]): HealthItem {
  type Observation = Pick<WeChatCronDelivery, 'status' | 'updatedAt' | 'lastFailureAt' | 'lastErrorCode'>;
  const items = runs.flatMap((run): Observation[] => {
    if (run.wechatDelivery) return [run.wechatDelivery];
    if (!run.wechatBindingWait && !run.errorCode?.startsWith('wechat.')) return [];
    const at = run.finishedAt ?? run.wechatBindingWait?.firstAt ?? run.createdAt;
    return [{ status: run.status === 'reserved' ? 'retry' : 'failed', updatedAt: at,
      lastFailureAt: at, lastErrorCode: run.errorCode ?? 'wechat.send_target_unbound' }];
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const latest = items.find(d => ['retry', 'failed', 'uncertain', 'sent'].includes(d.status));
  const failure = latest && latest.status !== 'sent';
  return { feature: 'wechat-cron', state: failure ? 'failing' : latest ? 'ok' : 'waiting', errorCode: failure ? latest.lastErrorCode : null,
    lastSuccessAt: items.find(d => d.status === 'sent')?.updatedAt ?? null,
    lastFailureAt: items.flatMap(d => d.lastFailureAt ? [d.lastFailureAt] : []).sort().at(-1) ?? null,
    failures: failure ? 1 : 0, sinceLaunch: false };
}
