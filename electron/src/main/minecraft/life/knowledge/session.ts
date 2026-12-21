import { warn } from 'node:console';
import type { BrainInput, Intention } from '../brain';
import type { LifeEvent, Observation } from '../protocol';
import { condition, features, type Features, type Incident } from './features';
import { failed, failure, Injuries, type Done } from './incidents';
import { blankStats, emptyJournal, key, signature, type Journal } from './schema';
import { evaluate, type Evaluated } from './shadow';
import { KnowledgeStore } from './store';

interface Attempt {
  taskId: string;
  action: Intention;
  start: Features;
  burst: boolean;
  offer: Evaluated | undefined;
}

function outcome(rows: Journal['trials'], when: ReturnType<typeof condition>, adverse: number) {
  let entry = rows.find(row => key(row.when) === key(when));
  if (!entry) {
    entry = { when, stats: blankStats() };
    rows.push(entry);
  }
  entry.stats.trials++;
  entry.stats.adverse += adverse;
  return entry.stats;
}

function trial(data: Journal, attempt: Attempt, event: Done) {
  const { start, offer } = attempt;
  if (!offer || event.outcome.wait || (event.outcome.kind === 'interrupted' && event.outcome.reason !== 'died')) return;
  const adverse = Number(attempt.burst || failed(event) || event.outcome.reason === 'died');
  if (offer.altered) data.altered++;
  // Monitor the outcome of a switch against the rule that displaced the original winner.
  // Do not assign the replacement's time or recipe evidence to the displaced action.
  if (offer.redirected) outcome(data.redirected, offer.redirected, adverse);
  if (!start.need) return;
  const s = outcome(data.trials, condition(start), adverse);
  if (offer.applied) data.applied++;
  if (offer.kept) {
    s.kept++;
    s.keptAdverse += adverse;
  }
  // Time validation uses matched, completed work, never a guessed cost for an unchosen alternative.
  if ((!offer.kept && !offer.applied) || !event.outcome.ok || !event.outcome.progress || !event.elapsedTicks) return;
  s.timed++;
  s.ratioSum += Math.min(400, Math.round(100 * event.elapsedTicks / offer.leg));
  s.priorError += Math.abs(offer.leg - event.elapsedTicks);
  s.ruleError += Math.abs(offer.adjustedLeg - event.elapsedTicks);
}

export class KnowledgeSession {
  readonly #picked = new WeakMap<Intention, Evaluated>();
  readonly #injuries = new Injuries();
  #job: Attempt | undefined;
  #journal = emptyJournal();
  #seen = false;
  #saving: Promise<void> = Promise.resolve();

  constructor(readonly store: KnowledgeStore, private readonly batch = false) {}

  get journal() { return this.#journal; }

  choose(input: BrainInput) {
    return evaluate(input, this.store.current, this.#journal, this.#picked);
  }

  observe(obs: Observation) {
    if (obs.present && obs.alive !== false) {
      this.#seen = true;
      this.#injuries.observe(obs);
    }
  }

  start(action: Intention, taskId: string, obs: Observation) {
    const offer = this.#picked.get(action);
    this.#job = { taskId, action, offer, start: offer?.start ?? features(obs, action, null), burst: false };
  }

  cancel() { this.#job = undefined; }

  #record(item?: Incident) {
    if (!item) return;
    const entry = { ...item, count: 1 };
    const match = this.#journal.incidents.find(row => signature(row) === signature(entry));
    if (match) match.count++;
    else this.#journal.incidents.push(entry);
  }

  event(event: LifeEvent, obs: Observation | null) {
    const job = this.#job;
    if (event.type === 'done') {
      if (!job || job.taskId !== event.taskId || job.action.call.skill !== event.skill) return;
      this.#record(failure(event, job.start));
      trial(this.#journal, job, event);
      // The mod sends the interrupted skill immediately before the death.
      if (event.outcome.reason !== 'died') this.cancel();
      if (event.skill === 'sleep' && event.outcome.ok && event.outcome.progress && !this.batch)
        void this.flush().catch(() => warn('本次睡眠后未能保存常识。'));
      return;
    }
    if (event.type === 'danger' && event.hurt) {
      this.#journal.hits++;
      this.#journal.lostHealth += event.loss ?? 0;
    }
    if (obs) {
      const incident = this.#injuries.take(event, obs, job && { action: job.action, need: job.start.need });
      if (job && incident?.kind === 'burst') job.burst = true;
      this.#record(incident);
    }
    if (event.type === 'died' || event.type === 'respawned') this.cancel();
  }

  flush() {
    if (!this.batch && this.#seen) {
      this.#seen = false;
      this.#saving = this.store.save(this.#journal);
      this.#journal = emptyJournal();
    }
    return this.#saving;
  }

  end() {
    this.cancel();
    this.#injuries.clear();
    return this.flush();
  }
}

export function personalKnowledge(file: string): KnowledgeSession | undefined {
  try {
    return new KnowledgeSession(new KnowledgeStore(file, false));
  } catch {
    warn('暂时无法读取常识，保留原文件并按原有经验行动。');
    return;
  }
}
