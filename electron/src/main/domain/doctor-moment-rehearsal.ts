import type { HealthSnapshot } from '../../shared/attention';
import type { DoctorMomentRehearsal, DoctorMomentRehearsalResult } from '../../shared/doctor';
import type { DoctorFinding } from './doctor';
import { afterDoctorMorning, doctorDay } from './doctor-self-test';

const MAX_TRIES = 6;

export const rehearsalDue = (state: DoctorMomentRehearsal, now: Date, timeZone?: string): boolean => {
  if (!afterDoctorMorning(now, timeZone)) return false;
  if (state.day !== doctorDay(now, timeZone)) return true;
  return !state.complete && state.attempts < MAX_TRIES && (!state.nextAt || Date.parse(state.nextAt) <= now.getTime());
};

/** Counted before it starts, so a crash in the middle does not repeat it at once. */
export const beginRehearsal = (state: DoctorMomentRehearsal, now: Date, timeZone?: string): DoctorMomentRehearsal => {
  const day = doctorDay(now, timeZone), today = state.day === day;
  return { ...state, day, attempts: (today ? state.attempts : 0) + 1, complete: false, nextAt: new Date(now.getTime() + 30 * 60_000).toISOString() };
};

export const applyRehearsal = (state: DoctorMomentRehearsal, result: DoctorMomentRehearsalResult, now: Date): DoctorMomentRehearsal => {
  const at = now.toISOString();
  if (result.status === 'busy' || result.status === 'paused' || result.status === 'skipped') return state;
  const last = { at, status: result.status, stage: result.stage ?? null };
  if (result.status === 'passed') return { ...state, last, failures: 0, passedAt: at, complete: true };
  // One failure may be a stray window. The second, half an hour later, counts.
  const failures = state.failures + 1;
  return { ...state, last, failures, complete: failures >= 2 };
};

export const rehearsalFindings = (state: DoctorMomentRehearsal): DoctorFinding[] => {
  if (state.failures < 2 || !state.last) return [];
  const code = state.last.status === 'restricted' ? 'wechat.momentRestricted' : 'wechat.momentRehearsalFailed';
  return [{ key: `wechat-moments:${code}`, feature: 'wechat-moments', code, severity: 'warning', event: false, detail: state.last.stage }];
};

/** A failed post stays on record until the next one works. A rehearsal that passed since shows that posting works again. */
export const healthAfterRehearsal = (health: HealthSnapshot, state: DoctorMomentRehearsal): HealthSnapshot => state.passedAt === null ? health : {
  ...health, items: health.items.filter(item => !(item.feature === 'wechat-moments' && item.state === 'failing' && item.lastFailureAt !== null
    && ['wechat.momentFailed', 'wechat.momentWindowBusy', 'wechat.momentWindowError', 'wechat.momentListenerPaused'].includes(item.errorCode ?? '')
    && Date.parse(item.lastFailureAt) < Date.parse(state.passedAt!))),
};
