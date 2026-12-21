import type { Intention } from '../brain/common';
import type { LifeEvent, Observation } from '../protocol';
import { features, type Condition, type Features, type Incident } from './features';

export type Activity = { action: Intention; need: Condition['need'] };
export type Done = Extract<LifeEvent, { type: 'done' }>;

export function failed(event: Done) {
  return event.outcome.ok === false && event.outcome.kind !== 'interrupted';
}

export function failure(event: Done, start: Features): Incident | undefined {
  if (!failed(event)) return;
  if (event.skill === 'flee') return { kind: 'flee', features: start };
  if (start.need) return { kind: 'failure', features: start };
  return;
}

/** The sliding window lives only in RAM. Reaching the threshold consumes the losses in it. */
export class Injuries {
  #recent: { tick: number; amount: number }[] = [];
  #previous: number | undefined;

  observe(obs: Observation) {
    this.#previous = obs.health;
  }

  clear() {
    this.#recent = [];
    this.#previous = undefined;
  }

  take(event: LifeEvent, obs: Observation, job?: Activity): Incident | undefined {
    const action = job?.action ?? null, need = job?.need ?? null;
    if (event.type === 'respawned' || event.type === 'died') this.clear();
    if (event.type === 'died') return { kind: 'death', features: features(obs, action, need, { health: 0, attacker: event.attacker }) };
    if (event.type !== 'danger' || !event.hurt) return;
    const amount = event.loss ?? Math.max(0, (this.#previous ?? event.health) - event.health);
    this.#previous = event.health;
    const tick = event.tick ?? obs.time.tick;
    this.#recent = this.#recent.filter(point => tick >= point.tick && tick - point.tick <= 60);
    this.#recent.push({ tick, amount });
    if (this.#recent.reduce((sum, p) => sum + p.amount, 0) < 6) return;
    this.#recent = [];
    return { kind: 'burst', features: features(obs, action, need, event) };
  }
}
