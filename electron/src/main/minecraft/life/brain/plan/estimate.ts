import { recentlyBarren, routeEvidence } from '../../map-memory';
import { count, has } from '../../items';
import { returnPace } from '../../pastures';
import { armourShare } from '../../safety';
import { distance, type Pos } from '../../protocol';
import { NIGHT_END, NIGHT_START, tableInRange, type Intention } from '../common';
import type { Context } from '../context';
import type { Need } from './ledger';
import { P, work } from './priors';

function destination({ obs, here, memory }: Context, { call: { skill, args: a = {} } }: Intention): Pos | undefined {
  if (typeof a.x === 'number' && typeof a.y === 'number' && typeof a.z === 'number') return [a.x, a.y, a.z];
  if (!here) return;
  if (skill === 'explore' && typeof a.yaw === 'number' && typeof a.distance === 'number') {
    const angle = a.yaw * Math.PI / 180;
    return [here[0] - Math.sin(angle) * a.distance, here[1], here[2] + Math.cos(angle) * a.distance];
  }
  if (skill === 'craft' && !a.stationary)
    return [memory.home.craftingTable, memory.home.fieldTable].find(t => tableInRange(here, t)) ?? here;
  if (skill === 'hunt' || skill === 'shear') {
    const animals = Array.isArray(a.animals) ? a.animals : ['minecraft:sheep'];
    return obs.sightings?.filter(s => animals.includes(s.type) && distance(here, s.at) <= Number(a.radius ?? P.local))
      .sort((x, y) => distance(here, x.at) - distance(here, y.at))[0]?.at;
  }
  return undefined;
}

export function trip(c: Context, action: Intention) {
  const { obs, here, memory, indoors } = c, { skill, args: a = {} } = action.call;
  const target = destination(c, action), home = memory.home.inside ?? c.home ?? here;
  // A shift starts at the bed. A branch follows only the saved stairs up to its junction.
  const gate = skill === 'lure' && obs.pen?.gate;
  const trail = gate ? [gate] : skill === 'prospect_iron' && Array.isArray(a.trail)
    ? (a.trail as Pos[]).slice(0, typeof a.fork === 'number' ? a.fork + 1 : undefined) : [];
  const stairs = trail.reduce((length, point, i) => length + distance(trail[i - 1] ?? target ?? point, point), 0);
  const search = skill === 'build_pen' ? P.local : a.findShore ? skill === 'fill_bucket' ? P.bank : P.shore : a.quarry ? P.far : target ? 0 : skill === 'build_hut' ? P.site
    : Number(a.radius ?? (skill === 'shear' || skill === 'mine' ? P.local : 0));
  const outward = (here && target ? distance(here, target) : 0) + search + stairs;
  const end = gate || target || here, back = (home && end ? distance(home, end) : 0) + search + (gate ? 0 : stairs);
  const outside = !indoors || !['craft', 'chest_store', 'smelt', 'place', 'eat'].includes(skill)
    || outward > P.reach || back > P.reach;
  const time = obs.time.timeOfDay;
  const daylight = NIGHT_START - time + (time >= NIGHT_END ? P.day : 0);
  const pace = returnPace(obs, memory);
  const rain = outside && obs.time.raining ? P.rain : 1;
  const [effort, prior] = work[skill === 'build_hut' && memory.home.builtAt && !memory.home.repair ? 'inspect' : skill] ?? work.other!;
  const ticks = Math.ceil(effort + (outward * P.pace + back * (pace ?? P.pace)) * rain);
  const budget = Math.ceil(effort + (outward * P.pace + back * (pace ?? P.slow)) * rain);
  return { target, trail, outward, back, outside, daylight, effort, prior, ticks, budget };
}

export interface Method {
  need: Need; action: Intention; trip: ReturnType<typeof trip>;
  materials: Readonly<Record<string, number>>; units: number;
}

export interface Forecast { ticks: number; risk: number; p: number }
export type EstimateHook = (action: Intention, need: Need['id'], phase: number, leg: number,
  prior: Forecast, score: (value: Forecast) => number) => Forecast;

export function estimate(c: Context, { action, need, trip: t, units, materials }: Method, retry = false) {
  const { obs, health, food, inv, memory, now } = c;
  const exposure = Math.min(1, (t.outward + t.back + t.effort / P.pace) / P.far);
  const strain = (P.full - health + P.full - food) / P.full + t.ticks / Math.max(1, t.daylight);
  const evidence = routeEvidence(memory, obs.time.tick, t.target, c.here);
  // Armour takes part of every hit; it lowers the exposure cost, never by more than half. Known hazards stay as they are.
  const guarded = 1 - Math.min(0.5, armourShare(inv));
  const risk = t.outside ? Math.min(1, P.danger * evidence.danger + guarded * exposure * (strain * P.strain + (obs.time.raining ? P.weather : 0)
    + (obs.threats?.length ? P.danger : 0) + (count.food(inv) ? 0 : P.empty) + (has.weapon(inv) ? 0 : P.unarmed))) : 0;
  const failed = memory.blocked[action.key];
  const misses = failed && failed.until > now - P.recent ? failed.count : 0;
  const observed = action.call.skill === 'hunt' && t.target || action.call.skill === 'shear' && obs.fibres?.sheep;
  const blind = action.key === 'hunt:food' && !observed && recentlyBarren(memory, obs);
  const prior = blind ? t.prior * P.penalty : action.key.startsWith('goto:sighting:') && evidence.lead ? P.lead * evidence.lead : t.prior;
  const p = c.isBlocked(action.key) ? 0 : (observed ? P.lead : prior) / (1 + misses * P.penalty);
  // One trip can supply several ingredients. Count preparation once and scouting separately.
  const prep = Number(Object.values(materials).some(shortage => shortage > 0)) + Number(action.call.skill === 'explore');
  const args = action.call.args;
  // At an empty start finding a forest unlocks the shelter and the first pick together.
  const sharedWood = args?.seekTrees && need.id === 'hut' && !has.pickaxe(inv) && !count.logs(inv) && !count.planks(inv);
  const searches = sharedWood ? 2 : [args?.seekPasture, args?.seekStone].filter(Boolean).length;
  const gain = Math.min(1, units / need.missing) * P.partial ** prep * Math.max(1, searches) / Math.sqrt(need.tier);
  const score = (value: Forecast) => need.urgency * gain * value.p - value.ticks * P.timeCost - value.risk * P.riskCost;
  const priorValues = { ticks: t.ticks, risk, p };
  // The single skill ends before a separate return journey. Never alter the shield's trip or budget.
  const leg = Math.ceil(t.effort + t.outward * P.pace * (t.outside && obs.time.raining ? P.rain : 1));
  const values = c.input.estimateWith?.(action, need.id, retry ? 1 : need.tier === 3 ? 2 : 0, leg, priorValues, score) ?? priorValues;
  return { ...values, gain, utility: score(values) };
}
