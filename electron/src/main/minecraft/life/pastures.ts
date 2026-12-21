import { animals, mark } from './map-memory';
import { leaveRipe } from './granary';
import { count, woolColour } from './items';
import type { LifeMemory } from './memory';
import { distance, posSchema } from './protocol';
import type { Observation, Pos } from './protocol';
const RETAIN = 8 * 24_000;
const REMEMBER_TRIPS = 24 * 24_000;
/** A respawn in the open remains useful until she builds a house. It cannot furnish that house. */
export function shelterBed(obs: Observation, memory: LifeMemory): Pos | null {
  const { home } = memory;
  if (home.builtAt && home.inside) return home.campBed ? null : home.bed;
  return home.bed ?? obs.bed ?? null;
}
const horizontal = (a: Pos, b: Pos) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const recentScans = (memory: LifeMemory, tick: number) =>
  (memory.map?.filter(p => p.type === 'empty' || p.type === 'blocked') ?? memory.pastures?.empty ?? []).filter(p => tick >= p.tick && tick - p.tick < RETAIN);
const hazards = (memory: LifeMemory, tick: number) =>
  (memory.patrolGuard ?? memory.pastures?.hazards ?? []).filter(p => tick >= p.tick && tick - p.tick < 2 * 24_000);
/** A valley can stay dangerous after a patrol has moved on. Never apply
 * unqualified coordinates from old saves, or close the way out of the hut. */
export function lostGround(obs: Observation, memory: LifeMemory) {
  const home = memory.home.inside, here = obs.at;
  if (!home || !here || obs.dimension !== 'minecraft:overworld') return [];
  return memory.deaths.filter(d => d.dimension === obs.dimension && d.day > 0
    && obs.time.day >= d.day && obs.time.day - d.day < 24 && horizontal(d.at, home) >= 28
    && horizontal(d.at, here) <= 240).slice(-4);
}
/** Waypoints can be safe on both banks even though the direct path
 * crosses the very pool she just escaped. Only recent, observed positions
 * count. Never fence off the next waypoint or the entrance to her house. */
export function returnHazards(obs: Observation, memory: LifeMemory, goal: Pos) {
  const here = obs.at, home = memory.home.inside, tick = obs.time.tick;
  if (!here || !home || obs.dimension !== 'minecraft:overworld') return [];
  return hazards(memory, tick).filter(p => tick - p.tick <= 4800 && horizontal(here, p.at) <= 144
    && horizontal(goal, p.at) >= 24 && horizontal(home, p.at) >= 24)
    .slice(-4).map(({ at: [x, y, z] }) => ({ x, y, z }));
}
/** A sighting can end an exploration leg between observations. It is neither
 * a hit nor an empty pasture. Remember it before starting the return walk. */
export function notePatrol(memory: LifeMemory, obs: Observation, facts: Record<string, unknown>, herd = false): boolean {
  const trip = memory.pastures, home = memory.home.inside, tick = obs.time.tick;
  const patrol = posSchema.safeParse(facts.patrol), here = posSchema.safeParse(facts.at);
  if (!(herd ? obs.pen?.closed : trip?.trail?.length) || !home || !obs.at || obs.dimension !== 'minecraft:overworld' || obs.alive === false
      || !patrol.success || !here.success || distance(patrol.data, here.data) > 42 || distance(obs.at, here.data) > 128)
    return false;
  const seen = hazards(memory, tick).filter(p => distance(p.at, patrol.data) >= 10);
  mark(memory, 'patrol', patrol.data, tick);
  memory.patrolGuard = [...seen, { at: patrol.data, tick }].slice(-12);
  if (!herd) beginPastureReturn(memory, { ...obs, at: here.data });
  return true;
}
/** A way back can become unsafe after she has already walked past it.
 * Use only the positions of pursuers she actually saw during this trip. */
export function notePursuit(memory: LifeMemory, obs: Observation): void {
  const trip = memory.pastures, home = memory.home.inside, tick = obs.time.tick;
  if (!trip || !trip.trail?.length && !trip.returning || !obs.at || !home || obs.alive === false
      || obs.dimension !== 'minecraft:overworld' || distance(obs.at, home) < 24) return;
  let seen = hazards(memory, tick);
  for (const threat of obs.threats ?? []) {
    const at = threat.at;
    if (!threat.targeting || !at || threat.hidden || threat.confined || threat.terrainScreen
        || threat.distance > 24 || distance(obs.at, at) > 26) continue;
    if (seen.some(p => tick - p.tick < 200 && distance(p.at, at) < 10)) continue;
    seen = seen.filter(p => distance(p.at, at) >= 10);
    mark(memory, 'patrol', at, tick);
    seen.push({ at, tick });
  }
  if (seen.length) memory.patrolGuard = seen.slice(-12);
}
/** A scan covers only the loaded neighbourhood she actually visited. Never infer empty terrain en route. */
export function notePasture(memory: LifeMemory, obs: Observation): void {
  const here = obs.at;
  if (!here || !obs.fibres || obs.fibres.sheep || obs.sightings?.some(s => s.type === 'minecraft:sheep')
      || obs.afloat || (obs.sky === false && !obs.surface)) return;
  const { day, tick } = obs.time;
  const prior = memory.pastures;
  mark(memory, 'empty', here, tick);
  memory.pastures = { ...prior, day, legs: prior?.day === day ? prior.legs : 0 };
  if (prior?.trail?.length && prior.day !== day) memory.pastures.returning = true;
  const home = memory.home.inside;
  if (home && prior?.day === day && prior.trail?.length && !prior.returning
      && (!prior.furthest || horizontal(here, home) > horizontal(prior.furthest, home)))
    memory.pastures.furthest = here;
}
// Compare the actual bag in units of string. Recrafting, dyeing and
// combining wool into a bed must not turn a fruitless outing into a gain.
function carriedFibre(inv: NonNullable<Observation['inventory']>): number {
  return (inv['minecraft:string'] ?? 0) + 4 * count.wool(inv) + 12 * count.beds(inv);
}
/** Remember actual departures, not the end of a route she may never have reached. */
export function startPastureLeg(memory: LifeMemory, obs: Observation): void {
  const previous = memory.pastures, day = obs.time.day;
  const legs = previous?.day === day ? previous.legs : 0;
  const trail = legs ? [...(previous?.trail ?? [])] : [];
  const here = obs.at, last = trail.at(-1);
  if (here && !obs.afloat && (!last || distance(here, last) >= 9)) trail.push(here);
  const left = legs ? previous?.left : here && memory.home.inside && distance(here, memory.home.inside) <= 32
    ? obs.time.tick : undefined;
  const departureFibre = legs ? previous?.departureFibre : left !== undefined && obs.inventory
    ? carriedFibre(obs.inventory) : undefined;
  memory.pastures = { day, legs: Math.min(12, legs + 1), trail: trail.slice(-12),
    ...(departureFibre !== undefined && { departureFibre }),
    ...(left !== undefined && { left }), ...(legs && previous?.hurt && { hurt: true }),
    ...(previous?.outings && { outings: previous.outings }), ...(legs && previous?.furthest && { furthest: previous.furthest }) };
}
/** Record the first turn, never a later waypoint. This includes the cost of
 * detours, resting and interruptions on the way home. */
export function beginPastureReturn(memory: LifeMemory, obs: Observation): void {
  const trip = memory.pastures, home = memory.home.inside, here = obs.at;
  if (!trip || trip.returning || !trip.trail?.length) return;
  trip.returning = true;
  if (!home || !here || trip.day !== obs.time.day || obs.afloat || obs.dimension !== 'minecraft:overworld') return;
  const range = horizontal(here, home);
  if (range < 128) return;
  if (!trip.furthest || range > horizontal(trip.furthest, home)) trip.furthest = here;
  if (trip.left !== undefined && obs.time.tick > trip.left) trip.turn = { tick: obs.time.tick, distance: range };
}
/** Preserve where a real search got to even after its waypoints have been
 * consumed. Recording a return does not imply the whole sector was empty. */
export function finishPastureTrip(memory: LifeMemory, obs: Observation): void {
  const trip = memory.pastures, home = memory.home.inside;
  if (!trip || !home || !obs.at || distance(home, obs.at) > 9 || obs.alive === false
      || obs.dimension && obs.dimension !== 'minecraft:overworld') return;
  const { day, tick, timeOfDay } = obs.time;
  if (trip.furthest && horizontal(home, trip.furthest) >= 128 && !shelterBed(obs, memory)) {
    const previous = (trip.outings ?? []).filter(p => p.day !== day && tick >= p.tick && tick - p.tick < REMEMBER_TRIPS);
    const safe = trip.day === day && trip.legs > 0 && trip.returning === true && !trip.hurt && timeOfDay < 10_600
      && !hazards(memory, tick).some(p => p.tick >= (trip.left ?? tick - timeOfDay) && p.tick <= tick)
      && (obs.health ?? 0) >= 18 && (obs.food ?? 0) >= 14 && !obs.afloat && obs.threats?.length === 0;
    const turn = trip.turn;
    const travel = turn && trip.left !== undefined && trip.left < turn.tick && turn.tick < tick
      ? { distance: turn.distance, outward: turn.tick - trip.left, homeward: tick - turn.tick } : undefined;
    const gainedFibre = trip.departureFibre !== undefined && obs.inventory && tick >= (trip.left ?? Infinity)
      ? carriedFibre(obs.inventory) > trip.departureFibre : undefined;
    trip.outings = [...previous, { at: trip.furthest, day, tick, safe, ...(travel && { travel }),
      ...(gainedFibre !== undefined && { gainedFibre }) }].slice(-16);
  }
  delete trip.left;
  delete trip.departureFibre;
  delete trip.turn;
  delete trip.hurt;
  delete trip.furthest;
  delete trip.trail;
  delete trip.returning;
  if (trip.day === day) trip.legs = 6;
  for (const k of Object.keys(memory.blocked))
    if (k === 'go_home' || k.startsWith('pasture:')) delete memory.blocked[k];
}
/** Return via a point she stood on today. A path failure at a distant cliff
 * says nothing about the next 90 blocks in a different direction. */
export function pastureReturn(memory: LifeMemory, obs: Observation, blocked: (key: string) => boolean) {
  const trip = memory.pastures, here = obs.at, home = memory.home.inside;
  if (!trip || (!trip.trail?.length && !trip.returning) || !here || !home || !memory.home.builtAt || shelterBed(obs, memory)
      || obs.dimension && obs.dimension !== 'minecraft:overworld' || distance(here, home) <= 9) return null;
  const remaining = distance(here, home);
  const range = woolRange(obs, memory);
  const turnBack = trip.returning || trip.day !== obs.time.day || woolOutingOver(obs, memory) || !!woolColour(obs.inventory ?? {})
    || (range > 480 && remaining > 320 ? nextLeg(obs, memory, range) < 32
      : remaining > 320 && (remaining > range || obs.time.timeOfDay + 650 + (remaining + 96) * 13 >= 10_600)
        || remaining > 96 && obs.time.timeOfDay + remaining * 13 >= 10_600);
  if (!turnBack) return null;
  // The last, short walk goes straight inside. Try this trip's route even if
  // an earlier walk from an unrelated location is still on cooldown.
  if (remaining <= 98 && !blocked('pasture:home')) return { key: 'pasture:home', at: home, reach: 0 };
  const trail = trip.trail ?? [];
  const unsafe = hazards(memory, obs.time.tick);
  for (let i = 0; i < trail.length; i++) {
    const at = trail[i]!, key = 'pasture:back:' + i;
    const away = distance(here, at);
    // Crossing a bend in a valley may initially take her *farther* from home.
    // Each successful return consumes that point and all later departures.
    if (away < 9 || away > 106 || blocked(key) || unsafe.some(p => distance(at, p.at) < 32)) continue;
    return { key, at, reach: 4 };
  }
  if (!blocked('go_home')) return { key: 'go_home', at: home, reach: 2 };
  return !blocked('pasture:home') ? { key: 'pasture:home', at: home, reach: 2 } : null;
}
/** Learn only from complete trips since the last death. A previously safe
 * trip without timing data cannot be used to shorten a return allowance. */
export function returnPace(obs: Observation, memory: LifeMemory): number | null {
  const recent = (memory.pastures?.outings ?? []).slice(-3);
  const lastDeath = memory.deaths.at(-1)?.day ?? -1;
  if (recent.length < 3 || memory.pastures?.hurt || (obs.health ?? 0) < 20 || (obs.food ?? 0) < 17
      || (memory.farm?.growing ?? 0) < 8 || memory.farm?.tendedDay !== obs.time.day) return null;
  let slowest = 0;
  for (const { day, tick, travel, safe } of recent) {
    if (!safe || !travel || day <= lastDeath || day >= obs.time.day || tick > obs.time.tick || obs.time.tick - tick >= RETAIN
        || travel.distance < 256 || travel.outward + travel.homeward > 9000) return null;
    slowest = Math.max(slowest, travel.homeward / (travel.distance - 9));
  }
  return slowest <= 9.5 ? Math.max(9, slowest + 1) : null;
}
/** Include bends in the return trip. Leave at least 600 ticks for a delay,
 * budget the next leg both ways, and shorten it before running out of sun. */
function nextLeg(obs: Observation, memory: LifeMemory, range: number): number {
  if (range <= 480) return range > 160 ? 96 : 64;
  const home = memory.home.inside, here = obs.at, trip = memory.pastures;
  if (!home || !here || !trip || trip.day !== obs.time.day || !trip.trail?.length) return 96;
  const away = horizontal(home, here);
  if (away <= 320) return 96;
  const pace = returnPace(obs, memory);
  if (pace === null || trip.left === undefined || trip.left >= obs.time.tick || Math.abs(here[1] - home[1]) > 36) return 0;
  const outwardPace = (obs.time.tick - trip.left) / away;
  if (outwardPace > 10) return 0;
  let from = home, length = 0;
  for (const to of [...trip.trail, here]) {
    const leg = distance(from, to);
    if (leg > 106) return 0;
    length += leg;
    from = to;
  }
  const ticksPerBlock = Math.max(pace, outwardPace + 1);
  const spare = 10_600 - obs.time.timeOfDay - 600 - length * ticksPerBlock;
  return Math.floor(Math.min(96, range - away, spare / (ticksPerBlock + Math.max(8, outwardPace))));
}
/** A full larder pauses harvesting. Count a crop left standing only when today's
 * inspection found every plant ripe and the carried reserve still justifies it. */
function productiveField(obs: Observation, memory: LifeMemory): boolean {
  const { farm } = memory, { day, tick } = obs.time;
  if (!farm?.growing || farm.growing < 6 || farm.lastHarvest <= 0 || day < farm.lastHarvest) return false;
  if (day - farm.lastHarvest <= 3) return true;
  return farm.tendedDay === day && farm.checkedTick !== undefined && farm.checkedTick <= tick
    && tick - farm.checkedTick < 12_000 && farm.growth?.age === farm.growing * 7 && leaveRipe(memory, obs);
}
/** Take a single short trunk she just saw, never start another trip for it.
 * All bed materials, the return budget and this morning's field take priority. */
export function trailTimber(obs: Observation, memory: LifeMemory): Pos | null {
  const { at, trailTree, fibres, time, inventory: inv } = obs;
  const { home, pastures: trip } = memory;
  if (!trailTree || !at || !inv || !home.inside || !home.builtAt || home.repair || shelterBed(obs, memory)
      || obs.dimension !== 'minecraft:overworld' || !trip?.trail?.length || trip.day !== time.day
      || trip.legs < 1 || trip.hurt || trip.returning || home.localTimberDay === time.day || home.timberDay === time.day
      || !canSearchPasture(obs, memory) || distance(home.inside, at) < 40 || distance(at, trailTree) > 16
      || Math.abs(at[1] - trailTree[1]) > 3 || distance(home.inside, trailTree) > woolRange(obs, memory)
      || time.timeOfDay > 3600 || time.raining || obs.afloat || obs.inWater || obs.sleeping || obs.threats?.length !== 0
      || obs.owner || obs.plan || obs.furnaceWork || obs.stationWork || (obs.freeSlots ?? 0) < 4
      || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 14 || count.meals(inv) < 12 || count.logs(inv) >= 3
      || memory.farm?.tendedDay !== time.day || !productiveField(obs, memory)
      || count.wool(inv) >= 3 || count.beds(inv) || (inv['minecraft:string'] ?? 0) >= 4
      || !fibres || fibres.sheep || fibres.loose || fibres.web || fibres.spider
      || animals(memory, time.tick).some(s => s.type === 'minecraft:sheep' && s.tick <= time.tick && time.tick - s.tick <= 24_000)
      || lostGround(obs, memory).some(p => horizontal(p.at, trailTree) < 36)
      || hazards(memory, time.tick).some(p => horizontal(p.at, trailTree) < 36)) return null;
  return trailTree;
}
/** A lone wild sheep can supply more than one wool. Before looking farther away,
 * check for surface iron near a productive home, at most once per survey window. */
export function canPrepareShears(obs: Observation, memory: LifeMemory): boolean {
  const { home, farm, pastures, ironSearchDay } = memory;
  const { time, inventory: inv, fibres } = obs;
  if (!home.builtAt || !home.inside || !home.furnace || home.repair || shelterBed(obs, memory)
      || !inv || inv['minecraft:shears'] || count.beds(inv) || count.wool(inv) >= 3 || (inv['minecraft:string'] ?? 0) >= 4
      || !fibres || fibres.sheep || fibres.loose || fibres.web || fibres.spider
      || pastures?.trail?.length || pastures?.returning || !obs.at || distance(home.inside, obs.at) > 32
      || obs.dimension !== 'minecraft:overworld' || obs.afloat || obs.threats?.length !== 0
      || time.timeOfDay > 4200 || time.raining || time.thundering || (obs.freeSlots ?? 0) < 3
      || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 16 || count.meals(inv) < 12 || count.ready(inv) < 2
      || count.fuel(inv) < 2 || count.planks(inv) + count.logs(inv) * 4 < 12
      || farm?.tendedDay !== time.day || !productiveField(obs, memory)) return false;
  const need = 2 - (inv['minecraft:iron_ingot'] ?? 0);
  if (need <= 0) return false;
  if (inv['minecraft:raw_iron']) return true;
  return (obs.pickUses ?? 0) > need && recentScans(memory, time.tick).length >= 3
    && (ironSearchDay === undefined || time.day - ironSearchDay >= RETAIN / 24_000);
}
/** Only a healthy, provisioned household gets to trade a longer walk for new pasture. */
export function woolRange(obs: Observation, memory: LifeMemory): number {
  const inv = obs.inventory ?? {};
  if (!obs.fibres || !memory.home.builtAt || shelterBed(obs, memory) || memory.home.repair || obs.time.thundering
      || (obs.health ?? 0) < 16 || (obs.food ?? 0) < 14 || count.meals(inv) < 8 || count.beds(inv) || woolColour(inv)) return 160;
  const surveys = recentScans(memory, obs.time.tick).length;
  if (surveys < 3) return 160;
  if (surveys < 8 || count.meals(inv) < 12) return 264;
  // Allow one more leg only after two long, safe round trips. A death,
  // a late return, depleted provisions or a crop failure cancels it.
  const { home } = memory;
  const recent = (memory.pastures?.outings ?? []).slice(-2);
  const lastDeath = memory.deaths.at(-1)?.day ?? -1;
  if (recent.length === 2 && home.inside && recent.every(p => p.safe && p.day > lastDeath
      && p.day < obs.time.day && p.tick <= obs.time.tick && obs.time.tick - p.tick < RETAIN
      && horizontal(p.at, home.inside!) >= 224)
      && (obs.health ?? 0) >= 18 && (obs.food ?? 0) >= 16 && count.meals(inv) >= 20
      && !obs.time.raining && !obs.afloat && obs.threats?.length === 0
      && productiveField(obs, memory))
    return returnPace(obs, memory) !== null ? 640 : 480;
  return 384;
}
/** Rest one day after three consecutive days of measured empty returns.
 * Pause speculative searches only. A new lead takes priority, and older
 * worlds without an inventory comparison get no inferred failures. */
export function restFromPasture(obs: Observation, memory: LifeMemory): boolean {
  const { pastures: trip, home } = memory, { fibres, time, at } = obs;
  if (!home.builtAt || home.repair || !home.inside || !at || distance(at, home.inside) > 56
      || obs.dimension !== 'minecraft:overworld' || !trip || trip.trail?.length || trip.returning
      || !fibres || fibres.sheep || fibres.spider || fibres.loose || fibres.web || shelterBed(obs, memory)
      || obs.sightings?.some(s => s.type === 'minecraft:sheep')
      || animals(memory, time.tick).some(s => s.type === 'minecraft:sheep' && s.tick <= time.tick && time.tick - s.tick < 24_000)) return false;
  const recent = trip.outings?.slice(-3);
  return recent?.length === 3 && recent.every((p, i) => p.day === time.day - 3 + i && p.gainedFibre === false
    && p.tick <= time.tick && time.tick - p.tick <= RETAIN && p.day > (memory.deaths.at(-1)?.day ?? -1));
}
export function woolOutingOver(obs: Observation, memory: LifeMemory): boolean {
  const trip = memory.pastures;
  return !!trip?.returning || restFromPasture(obs, memory) || !!trip && trip.day === obs.time.day && trip.legs > 0 &&
    (!!trip.hurt || trip.legs >= (trip.trail?.length && woolRange(obs, memory) > 480 ? 8 : 6)
      || obs.time.timeOfDay >= 7200 || (obs.health ?? 0) < 14
      || (obs.food ?? 0) < 12 || !count.food(obs.inventory ?? {}));
}
/** Reserve two loaves at home. This is only a packing decision. The actual
 * walk is authorised again from the inventory after a verified withdrawal. */
export function pastureBread(obs: Observation, memory: LifeMemory, stored: number): number {
  const inv = obs.inventory, trip = memory.pastures;
  if (!inv || !obs.fibres || obs.fibres.sheep || obs.fibres.loose || !memory.home.inside || !obs.at
      || !trip || trip.trail?.length || woolOutingOver(obs, memory) || obs.time.timeOfDay > 3000
      || memory.farm?.tendedDay !== obs.time.day || distance(memory.home.inside, obs.at) > 20
      || (!(inv['minecraft:bread'] ?? 0) && !obs.freeSlots)) return 0;
  const extra = Math.ceil((20 - count.meals(inv)) / 5);
  if (extra <= 0 || extra > 3 || stored < extra + 2) return 0;
  const packed = { ...inv, 'minecraft:bread': (inv['minecraft:bread'] ?? 0) + extra };
  return woolRange({ ...obs, inventory: packed }, memory) > 384 ? extra : 0;
}
/** A sighting at the last waypoint may be the only one in several days.
 * Budget a short stop, even if the leg limit rules out further exploration. */
export function canStopForWool(obs: Observation, memory: LifeMemory): boolean {
  const trip = memory.pastures, home = memory.home.inside, here = obs.at, inv = obs.inventory;
  if (!trip?.trail?.length || trip.hurt || trip.returning || trip.day !== obs.time.day || !home || !here || !inv
      || !memory.home.builtAt || memory.home.repair || shelterBed(obs, memory) || count.beds(inv) || woolColour(inv)
      || obs.dimension && obs.dimension !== 'minecraft:overworld' || obs.afloat || obs.time.thundering || obs.time.raining
      || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 15 || count.meals(inv) < 8 || (obs.freeSlots ?? 0) < 1
      || obs.threats?.length !== 0 || obs.time.timeOfDay > 5100 || !obs.fibres?.sheep
      || !obs.sightings?.some(s => s.type === 'minecraft:sheep' && distance(s.at, here) <= 20)) return false;
  let walk = 0, from = home;
  for (const to of [...trip.trail, here]) {
    const leg = distance(from, to);
    if (leg > 106) return false;
    walk += leg;
    from = to;
  }
  return obs.time.timeOfDay + walk * 13 + 1500 < 10_600;
}
export function pastureDetours(here: Pos, base: Pos, obs: Observation, memory: LifeMemory) {
  return [...lostGround(obs, memory), ...hazards(memory, obs.time.tick).reverse()
    .filter(p => horizontal(p.at, base) >= 28 && horizontal(p.at, here) <= 144)].slice(0, 4)
    .map(({ at: [x, y, z] }) => ({ x, y, z }));
}
/** Compare candidate landings and the approaches to them. Returning to the door can then open a
 * fresh route without retracing the same empty spoke. Body checks the real slope and path. */
export function pastureCourse(here: Pos, base: Pos, heading: number, obs: Observation, memory: LifeMemory, flockDistance?: number) {
  const range = woolRange(obs, memory);
  const step = Math.max(32, nextLeg(obs, memory, range));
  const visited = recentScans(memory, obs.time.tick);
  const losses = lostGround(obs, memory);
  const avoid = [...hazards(memory, obs.time.tick), ...losses];
  const trips = (memory.pastures?.outings ?? []).filter(p => obs.time.tick >= p.tick && obs.time.tick - p.tick < REMEMBER_TRIPS);
  const start = horizontal(here, base);
  let best = -Infinity, chosen = heading;
  for (const turn of [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) {
    const yaw = (heading + turn + 360) % 360, radians = yaw * Math.PI / 180;
    const point = (d: number): Pos => [here[0] - d * Math.sin(radians), here[1], here[2] + d * Math.cos(radians)];
    const leg = Math.min(flockDistance ?? step, step);
    const end = point(leg), middle = point(leg / 2);
    const clearance = (at: Pos) => Math.min(128, ...visited.map(p => horizontal(at, p.at)));
    const away = horizontal(end, base);
    // Near home, compare the bearings of actual past outings. Further out,
    // favour reaching new terrain over circling the same empty valley.
    const diverse = trips.length && start < 112 && away >= 64 ? Math.min(1, ...trips.map(({ at }) => {
      const r = Math.max(1, horizontal(at, base));
      return Math.hypot((end[0] - base[0]) / away - (at[0] - base[0]) / r,
        (end[2] - base[2]) / away - (at[2] - base[2]) / r);
    })) : 0;
    const outward = range > 384 ? (range > 480 ? 1.35 : 0.6) * (Math.min(away, range) - start) : 0;
    // Include crossings between the endpoints of a long leg. If she is
    // already close, leave a route open in the direction of greater clearance.
    const risky = avoid.some(p => {
      const along = Math.max(0, Math.min(leg, (p.at[0] - here[0]) * -Math.sin(radians) + (p.at[2] - here[2]) * Math.cos(radians)));
      return along > 0 && horizontal(point(along), p.at) < 36;
    });
    // An actual sighting can be on the far side of yesterday's empty
    // terrain. Follow its bearing, still ruling out dangerous crossings.
    const preference = flockDistance !== undefined ? -Math.abs(turn)
      : clearance(end) + clearance(middle) / 2 + 88 * diverse + outward - Math.abs(turn) / 6;
    // Avoid crossing an already scanned strip even when both endpoints look new.
    const covered = flockDistance === undefined && memory.map ? visited.filter(p => {
      const d = horizontal(here, p.at);
      return d > 24 && d <= leg + 24 && horizontal(point(Math.min(d, leg)), p.at) < 32;
    }).length : 0;
    const score = preference - 48 * Math.min(3, covered) - (risky ? 512 : 0) - Math.max(0, away - range) * 3;
    if (score > best) { best = score; chosen = yaw; }
  }
  const detours = pastureDetours(here, base, obs, memory);
  return { yaw: Math.round(chosen) % 360, distance: step, seekPasture: true, ...(detours.length && { avoid: detours }) };
}
/** Ignore yesterday's distant flock while unwell. Nearby, newly observed sheep still count. */
export function canSearchPasture(obs: Observation, memory: LifeMemory): boolean {
  const { inside } = memory.home;
  return !!inside && !!obs.at && !woolOutingOver(obs, memory) && (obs.health ?? 0) >= 14 && (obs.food ?? 0) >= 12
    && count.food(obs.inventory ?? {}) > 0 && obs.time.timeOfDay < 7200 && !obs.time.thundering
    && distance(inside, obs.at) <= woolRange(obs, memory);
}
