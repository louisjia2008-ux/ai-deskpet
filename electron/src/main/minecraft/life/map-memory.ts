import { z } from 'zod';
import { P, retention } from './brain/plan/priors';
import type { LifeMemory } from './memory';
import { distance, posSchema, sightingSchema, type Observation, type Outcome, type Pos, type SkillCall } from './protocol';

export const limit = 192;
const natural = z.number().int().nonnegative();
const kind = z.union([sightingSchema.shape.type, z.enum(['forest', 'grass', 'stone', 'water', 'dry', 'empty', 'barren', 'blocked',
  'patrol', 'hurt', 'hurt:fire', 'hurt:lava', 'hurt:mob', 'hurt:arrow', 'hurt:explosion', 'death', 'death:fire', 'death:lava', 'death:mob', 'death:arrow', 'death:explosion'])]);
const point = z.object({
  type: kind, at: posSchema, count: natural, first: natural, tick: natural,
  hits: natural.positive(), misses: natural, missed: natural.optional(),
}).refine(p => p.tick >= p.first);
type Point = z.infer<typeof point>;
type Kind = Point['type'];
const key = (type: Kind, at: Pos) => type + ':' + at.map(n => Math.floor(Number(n) / 16)).join('/');
export const mapSchema = z.array(point).max(limit).refine(a => new Set(a.map(p => key(p.type, p.at))).size === a.length);

function prior(type: Kind) {
  const group = type === 'minecraft:rabbit' ? 'rabbit' : type.startsWith('minecraft:') ? 'animal' : type.split(':')[0];
  return retention[group as keyof typeof retention];
}
export function confidence(p: Point, tick: number) {
  if (tick < p.tick) return 0;
  const decay = 2 ** ((p.tick - tick) / (P.day * prior(p.type)[0]));
  return decay * (1 - 0.5 / (1 + p.hits)) / (1 + p.misses);
}
export function mark(m: LifeMemory, type: Kind, at: Pos, tick: number, count = 1) {
  const map = m.map ??= [], id = key(type, at);
  const old = map.find(p => key(p.type, p.at) === id);
  if (old) {
    if (old.tick < tick) Object.assign(old, { at, tick, count, hits: old.hits + 1 });
    return;
  }
  map.push({ type, at, tick, count, first: tick, hits: 1, misses: 0 });
  if (map.length > limit) {
    const value = (p: Point) => confidence(p, tick) * prior(p.type)[1];
    const lowest = map.reduce((a, b) => value(a) < value(b) ? a : b);
    map.splice(map.indexOf(lowest), 1);
  }
}

export function migrate(m: LifeMemory) {
  const trip = m.pastures;
  if (!m.sightings && !trip?.empty && !trip?.hazards) return false;
  for (const p of [...m.sightings ?? []].sort((a, b) => a.tick - b.tick))
    if (p.tick >= 0) mark(m, p.type, p.at, p.tick, p.count);
  for (const p of trip?.empty ?? []) mark(m, 'empty', p.at, p.tick);
  for (const p of trip?.hazards ?? []) mark(m, 'patrol', p.at, p.tick);
  delete m.sightings;
  if (trip) {
    if (trip.hazards) m.patrolGuard = trip.hazards;
    delete trip.hazards;
    delete trip.empty;
  }
  return true;
}

export function observeMap(m: LifeMemory, obs: Observation) {
  const tick = obs.time.tick;
  for (const s of obs.sightings ?? []) mark(m, s.type, s.at, tick, s.count);
  if (obs.forage?.grass) mark(m, 'grass', obs.forage.grass, tick);
  if (obs.trailTree) mark(m, 'forest', obs.trailTree, tick);
  if (obs.inWater && obs.at) mark(m, 'water', obs.at, tick);
}

export function injury(m: LifeMemory, event: 'hurt' | 'death', at: Pos, tick: number, cause?: string) {
  const suffix = cause === 'arrow' ? ':arrow' : cause?.startsWith('explosion') ? ':explosion'
    : cause === 'lava' ? ':lava' : /fire/i.test(cause ?? '') ? ':fire' : cause === 'mob' ? ':mob' : '';
  mark(m, (event + suffix) as Kind, at, tick);
}

export function recordResult(m: LifeMemory, obs: Observation, call: SkillCall, result: Outcome) {
  if (obs.dimension && obs.dimension !== 'minecraft:overworld') return;
  const { skill, args } = call, { facts, reason } = result, tick = obs.time.tick;
  const at = posSchema.safeParse(facts?.at).data ?? obs.at;
  const tree = posSchema.safeParse(facts?.tree).data;
  if (result.ok && tree && skill === 'chop_tree') mark(m, 'forest', tree, tick);
  if (!at) return;
  if (result.ok && skill === 'mine' && Number(facts?.dug) && String(facts?.block).includes('minecraft:stone'))
    mark(m, 'stone', at, tick);
  const water = posSchema.safeParse(facts?.water).data;
  if (result.ok && skill === 'fill_bucket' && water) mark(m, 'water', water, tick);
  // No water reachable from here: a new place is a new chance, the same place is not.
  if (!result.ok && skill === 'fill_bucket' && reason === 'no_reachable_water') mark(m, 'dry', obs.at ?? at, tick);
  if (result.ok || result.wait || result.kind === 'interrupted') return;
  const target = posSchema.safeParse([args?.x, args?.y, args?.z]).data;
  if (skill === 'dig_out' || ['no_path', 'nowhere_to_go', 'no_way_forward'].includes(reason ?? ''))
    mark(m, 'blocked', target ?? at, tick);
  const empty = reason === 'no_animals_nearby' && Array.isArray(args?.animals) ? args.animals : [];
  const radius = Number(facts?.radius ?? args?.radius ?? 24);
  if (empty.length > 1 && radius >= P.local) mark(m, 'barren', at, tick, 0);
  const resource = reason === 'no_tree_nearby' || reason === 'no_reachable_tree' ? 'forest'
    : reason === 'none_dug' && String(facts?.block).includes('minecraft:stone') ? 'stone' : null;
  if (empty.includes('minecraft:sheep') && !obs.fibres?.sheep && !obs.sightings?.some(s => s.type === 'minecraft:sheep')) mark(m, 'empty', at, tick);
  for (const p of m.map ?? []) {
    if (p.missed === tick || p.tick > tick) continue;
    if (p.type === resource && distance(p.at, at) <= Number(facts?.radius ?? P.local)
        || empty.includes(p.type) && distance(p.at, at) <= radius
        || skill === 'go_to' && args?.pasture && target && distance(target, p.at) <= 16 && p.type.startsWith('minecraft:')) {
      p.missed = tick;
      p.misses++;
    }
  }
}

// Raw recordings predate the file migration. Leave their input untouched.
export function animals(m: LifeMemory, now: number) {
  if (!m.map) return (m.sightings ?? []).map(p => ({ ...p, weight: 1 }));
  return m.map.flatMap(p => {
    const animal = sightingSchema.shape.type.safeParse(p.type);
    if (!animal.success || p.missed !== undefined && p.missed >= p.tick) return [];
    const weight = confidence(p, now);
    return weight < 0.16 ? [] : [{ ...p, type: animal.data, weight }];
  });
}

export function recentlyBarren(m: LifeMemory, obs: Observation) {
  const here = obs.at;
  return !!here && !obs.sightings?.length && m.map?.some(p => p.type === 'barren'
    && distance(here, p.at) <= P.approach && confidence(p, obs.time.tick) > 0.55);
}

function segmentDistance(p: Pos, a: Pos, b: Pos) {
  const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const along = ((p[0] - a[0]) * x + (p[1] - a[1]) * y + (p[2] - a[2]) * z) / Math.max(1, x*x + y*y + z*z);
  const t = Math.min(1, Math.max(0, along));
  return distance(p, [a[0] + x*t, a[1] + y*t, a[2] + z*t]);
}

export function routeEvidence(m: LifeMemory, now: number, at?: Pos, from?: Pos | null) {
  let danger = 0, lead = 0;
  if (at) for (const p of m.map ?? []) {
    if (/^(death|hurt|patrol)/.test(p.type)) {
      const d = segmentDistance(p.at, from ?? at, at);
      if (d < 24) danger = Math.max(danger, confidence(p, now) * (1 - d / 24));
    }
    if (p.type.startsWith('minecraft:') && !distance(at, p.at)) lead = Math.max(lead, confidence(p, now));
  }
  return { danger, lead };
}

export function bearing(m: LifeMemory, now: number, here: Pos, yaw: number, reason: string) {
  const want = reason === 'no_trees' ? 'forest' : reason === 'no_stone' ? 'stone' : reason === 'no_grass' ? 'grass' : null;
  const points = (m.map ?? []).filter(p => distance(p.at, here) > 16 && distance(p.at, here) <= 128);
  const score = (p: Point) => confidence(p, now) / distance(p.at, here);
  const lead = points.filter(p => p.type === want && (p.missed ?? -1) < p.tick && confidence(p, now) > 0.3).sort((a, b) => score(b) - score(a))[0];
  const angle = (p: Point) => (Math.atan2(here[0] - p.at[0], p.at[2] - here[2]) * 180 / Math.PI + 360) % 360;
  const start = lead ? Math.round(angle(lead)) : yaw;
  const bad = points.filter(p => (p.type === 'blocked' || p.type === 'empty' && reason === 'no_sheep'
    || p.type === 'barren' && reason === 'no_food_animals') && confidence(p, now) > 0.25);
  for (const turn of [0, 60, -60, 120, -120, 180]) {
    const next = (start + turn + 360) % 360;
    if (!bad.some(p => Math.abs((angle(p) - next + 540) % 360 - 180) < 30)) return next;
  }
  return yaw;
}

/** Somewhere she has not looked for water lately: a quick look costs nothing (the server answers at once when there is none). */
export function untriedForWater(m: LifeMemory, obs: Observation) {
  const here = obs.at;
  return !!here && !m.map?.some(p => p.type === 'dry' && distance(here, p.at) <= 12 && confidence(p, obs.time.tick) > 0.3);
}
