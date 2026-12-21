import { addStats, blankStats, limit, type Change, type Rule, type Stats } from './schema';

// The observations which proposed the rule belong to neither validation nor subsequent monitoring.
const timedMinimum = 5, keptMinimum = 6, rejectedMinimum = 3, appliedMinimum = 8;
const timeImprovement = 0.1, rateMargin = 0.1;

export function qualifies(rule: Rule) {
  const s = rule.shadow;
  if (rule.support < limit.minimum || rule.factor === 1) return false;
  if (rule.target === 'ticks')
    return s.timed >= timedMinimum && s.kept >= s.timed && s.priorError > 0 && s.ruleError <= s.priorError * (1 - timeImprovement);
  const rejected = s.trials - s.kept;
  if (s.kept < keptMinimum || rejected < rejectedMinimum || (rule.target === 'risk' && !rule.when.mob)) return false;
  // Both outcomes are observed on the old policy. There is no imputed result for the alternative.
  return s.keptAdverse / s.kept + rateMargin <= (s.adverse - s.keptAdverse) / rejected;
}

function worse(rule: Rule, results: Stats) {
  if (rule.target === 'ticks' && results.timed >= timedMinimum && results.ruleError > results.priorError) return true;
  const control = rule.shadow;
  return results.trials >= appliedMinimum && control.kept > 0
    && results.adverse / results.trials > control.keptAdverse / control.kept + rateMargin;
}

const stale = (rule: Rule, revision: number) => revision - rule.lastConfirmed >= 2 * limit.halfLife;

export function usable(rule: Rule, revision: number) {
  return rule.status === 'active' && qualifies(rule) && !stale(rule, revision)
    && !worse(rule, rule.applied) && !worse(rule, rule.recent);
}

function monitor(rule: Rule, log: Change, direct?: Stats, redirected?: Stats) {
  for (const sample of [direct, redirected]) {
    if (!sample) continue;
    addStats(rule.applied, sample);
    addStats(rule.recent, sample);
  }
  // Also check the latest window, so an early streak of successes cannot mask a later reversal.
  const window = rule.recent;
  const declined = worse(rule, window) || worse(rule, rule.applied);
  if (declined || !qualifies(rule) || stale(rule, log.revision)) {
    rule.status = 'demoted';
    rule.shadow = blankStats();
    log.demoted++;
    if (declined) log.worse++;
    else log.unconfirmed++;
  } else if (window.trials >= appliedMinimum || window.timed >= timedMinimum) {
    if (rule.target === 'ticks' ? window.timed >= timedMinimum && window.ruleError < window.priorError
      : window.adverse / window.trials <= rule.shadow.keptAdverse / rule.shadow.kept)
      rule.lastConfirmed = log.revision;
    rule.recent = blankStats();
  }
}

export function assess(rule: Rule, log: Change, direct?: Stats, redirected?: Stats) {
  if (rule.status === 'active') return monitor(rule, log, direct, redirected);
  if (!direct || rule.status === 'review') return;
  addStats(rule.shadow, direct);
  if (!qualifies(rule)) return;
  rule.status = 'active';
  rule.lastConfirmed = log.revision;
  rule.applied = blankStats();
  rule.recent = blankStats();
  log.promoted++;
}
