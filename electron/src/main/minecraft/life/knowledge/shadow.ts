import { decide, type BrainInput, type Intention } from '../brain';
import type { EstimateHook, Forecast } from '../brain/plan/estimate';
import { P } from '../brain/plan/priors';
import type { Observation } from '../protocol';
import { condition, entities, features, type Condition, type Features } from './features';
import { contradiction } from './organize';
import { key, type Journal, type Knowledge, type Rule } from './schema';
import { usable } from './validation';

export interface Evaluated {
  start: Features;
  leg: number;
  adjustedLeg: number;
  kept: boolean;
  applied: boolean;
  altered: boolean;
  redirected?: Condition;
}

/** Actual attack parameters, not a replacement for the route veto. Use only the strongest visible exposure. */
export function exposure(threats: Observation['threats']) {
  let peak = 0;
  for (const t of threats ?? []) {
    if (t.hidden && !t.targeting && t.terrainScreen) continue;
    const mob = entities.get(t.type);
    if (!mob) continue;
    const reach = mob.explosionRadius ? 2 * mob.explosionRadius : mob.range;
    if (!reach || t.distance > reach) continue;
    peak = Math.max(peak, (reach + 1 - Math.max(0, t.distance)) / (reach + 1));
  }
  return peak;
}

export function mechanical(prior: Forecast, pressure: number): Forecast {
  if (!pressure || !prior.risk) return prior;
  return { ...prior, risk: Math.min(1, prior.risk + (1 - prior.risk) * P.danger * pressure) };
}

export function adjust(prior: Forecast, rule: Rule | undefined, leg: number): Forecast {
  if (!rule || rule.status === 'review' || contradiction(rule)) return prior;
  const factor = 1 + (rule.factor - 1) * rule.confidence;
  if (rule.target === 'ticks') return { ...prior, ticks: prior.ticks - leg + Math.ceil(leg * factor) };
  if (rule.target === 'success') return { ...prior, p: Math.min(1, prior.p * factor) };
  return { ...prior, risk: Math.min(1, Math.max(prior.risk / 2, prior.risk * factor)) };
}

interface Offer extends Evaluated {
  action: Intention;
  phase: number;
  baseline: number;
  actual: number;
  shadow: number;
  rule: Rule | undefined;
}

function best(offers: Offer[], score: (o: Offer) => number) {
  let winner: Offer | undefined;
  for (const o of offers) {
    if (score(o) > 0 && (!winner || o.phase < winner.phase
      || (o.phase === winner.phase && score(o) > score(winner)))) winner = o;
  }
  return winner;
}

function choice(data: Journal, actual: Offer, alternative: Offer | undefined) {
  const chosen = condition(actual.start);
  const other = alternative ? condition(alternative.start) : null;
  const same = data.choices.find(c => key(c.chosen) === key(chosen)
    && (c.alternative && other ? key(c.alternative) === key(other) : c.alternative === other));
  if (same) same.count++;
  else data.choices.push({ chosen, alternative: other, count: 1 });
}

/** Only offers that already passed the original cooldown and veto. Never draw randomness twice. */
export function evaluate(input: BrainInput, book: Knowledge, data: Journal, picked: WeakMap<Intention, Evaluated>) {
  if (input.request || input.ownerFresh || input.obs.owner || input.obs.plan?.status === 'confirmed'
    || input.obs.plan?.status === 'running') return decide(input);
  const offers: Offer[] = [];
  const pressure = exposure(input.obs.threats);
  const rules = new Map(book.rules.filter(r => r.status !== 'review' && !contradiction(r)).map(r => [key(r.when), r]));
  let exposed = false;
  const estimateWith: EstimateHook = (action, need, phase, leg, prior, score) => {
    const start = features(input.obs, action, need);
    const rule = rules.get(key(start));
    const base = mechanical(prior, pressure);
    exposed ||= base.risk > prior.risk;
    const shadow = adjust(base, rule, leg);
    const applied = !!rule && usable(rule, book.revision);
    const actual = applied ? shadow : base;
    offers.push({ start, action, phase, leg, adjustedLeg: leg + shadow.ticks - base.ticks,
      baseline: score(base), actual: score(actual), shadow: score(shadow), rule, kept: true, applied, altered: false });
    return actual;
  };
  const action = decide({ ...input, estimateWith });
  if (exposed) data.mechanical++;
  const selected = offers.find(o => o.action === action);
  const before = best(offers, o => o.baseline);
  // A later layer can replace an outing with a preparatory action. Do not count that as the outing.
  if (!selected && best(offers, o => o.actual)) return action;
  if (!selected && !before?.applied) return action;
  if (selected && offers.some(o => o.rule)) {
    data.matches++;
    choice(data, selected, best(offers, o => o.shadow));
    // Validate this rule in isolation. Other candidates cannot get credit for changing its ranking.
    if (selected.rule && !selected.applied)
      selected.kept = selected === best(offers, o => o.rule === selected.rule ? o.shadow : o.actual);
  }
  const result: Evaluated = selected ?? {
    start: features(input.obs, action, null), leg: 0, adjustedLeg: 0, kept: false, applied: false, altered: false,
  };
  result.altered = before !== selected;
  if (result.altered && before?.applied && before.rule !== selected?.rule) {
    const without = best(offers, o => o.rule === before.rule ? o.baseline : o.actual);
    if (without === before) result.redirected = condition(before.start);
  }
  picked.set(action, result);
  return action;
}
