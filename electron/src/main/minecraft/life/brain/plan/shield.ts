import { lostGround } from '../../pastures';
import { distance } from '../../protocol';
import type { Intention } from '../common';
import type { Context } from '../context';
import { trip } from './estimate';
import { P } from './priors';

export function veto(c: Context, action: Intention, route = trip(c, action)): string | null {
  const { night, obs, memory, health, food } = c;
  if (!route.outside) return null;
  if (night) return '夜里不外出';
  if (obs.time.thundering) return '打雷不外出';
  if (route.daylight < route.budget + P.margin) return '来不及安全回家';
  const far = Math.max(route.outward, route.back) > P.far;
  if (far && health < P.health) return '受伤不远行';
  if (far && food < P.hunger) return '饥饿不远行';
  const target = route.target ?? c.here;
  if (target) {
    const patch = action.key === 'mine:grass' && obs.forage?.grass;
    const close = (p: { at: typeof target }) => distance(p.at, target) < P.clearance
      || !!patch && distance(p.at, patch) < P.clearance
      || route.trail.some(point => distance(p.at, point) < P.clearance);
    const danger = obs.threats?.some(t => (!t.hidden || t.targeting || !t.terrainScreen)
      && (t.at ? close({ at: t.at }) : c.here && t.distance + distance(c.here, target) < P.clearance));
    const patrol = (memory.patrolGuard ?? memory.pastures?.hazards)?.some(p => p.tick <= obs.time.tick && obs.time.tick - p.tick < P.hazardAge && close(p));
    if (danger || patrol || lostGround(obs, memory).some(close)) return '目标附近有危险';
  }
  return null;
}
