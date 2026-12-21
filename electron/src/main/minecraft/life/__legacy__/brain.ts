import { count, dyeBedWool, dyeFlowers, farmHoeStep, has, HUT_BLOCKS, nextStep, RAW_MEAT, terracotta, woolColour } from './items';
import type { Inventory, PlanContext, Step, Want } from './items';
import type { LifeMemory } from '../memory';
import { distance } from '../protocol';
import type { Observation, Pos, SkillCall } from '../protocol';
import { belowCover, dangerStep, HEALED, recoveryStep } from './safety';
import type { RecentHurt } from './safety';
import { nextPlanMaterial } from './plan-materials';
import { canRetreatOnTrail, currentMine, nextPassage, prepareShift, returnFromMine } from './mining';
import { canPlantNow, canRelyOnField, compostStep, exhaustedSlope, fieldArgs, fieldTripPaused, gardenField, hoeMaterials, leafStep, nearbyFood, recentGrowth, regrowStep, revisitSeedPatch, wildFoodStep } from './field';
import { canPrepareShears, canSearchPasture, canStopForWool, lostGround, pastureBread, pastureCourse, pastureReturn, returnHazards,
  restFromPasture, shelterBed, trailTimber, woolOutingOver, woolRange } from './pastures';
import { lightStep, renovationStep } from './renovation';
import { baleStep, grainMove, leaveRipe, shelteredGrain } from './granary';

/** Something the owner asked of her, in game or from DeskPet. It outranks her routine, never her safety. */
export type OwnerRequest =
  | { kind: 'scout'; dimension: 'the_nether' | 'the_end' | 'overworld' }
  | { kind: 'station'; chest: Pos | null; smelter?: boolean; automatic?: boolean }
  | { kind: 'follow'; stay: boolean }
  | { kind: 'logs'; count: number }
  | { kind: 'materials'; chest: Pos; items: Array<{ key: Material; count: number }>; stored?: number }
  | { kind: 'give'; key: Material; count: number }
  | { kind: 'home'; anchor: Pos | null; nearOwner: boolean }
  | { kind: 'farm'; centre: Pos | null; plots: number; bread: number; planted?: boolean };

/** A step in its back-off: the request waits for it rather than failing. */
export const RETRY_LATER = 'retry_later';
export type Material = 'log' | 'planks' | 'stick' | 'cobblestone';
/** A request she cannot carry out now: why, in a key the service turns into words. */
export interface RequestBlocked { blocked: string }

export type Activity = 'flee' | 'fight' | 'eat' | 'get_food' | 'cook' | 'sleep' | 'go_home' | 'shelter' | 'request' | 'greet' | 'company'
  | 'plan' | 'home_project' | 'tools' | 'farm' | 'store' | 'visit' | 'explore' | 'dig_out' | 'wander' | 'rest';

export interface Intention {
  activity: Activity;
  /** Ledger key for dead ends (e.g. "chop_tree", "hunt:sheep"). */
  key: string;
  call: SkillCall;
  /** What she is doing, in a few words of plain Chinese, for the owner's page. */
  label: string;
  /** Why, in plain words. */
  why: string;
  priority: number;
  /** When the request this serves is satisfied by this step finishing. */
  finishesRequest?: boolean;
}

export interface Needs { hunger: number; rest: number; safety: number; mood: number; missOwner: number }

export interface BrainInput {
  obs: Observation;
  memory: LifeMemory;
  now: number;
  request: OwnerRequest | null;
  /** The owner just arrived in the world or spoke to her. */
  ownerFresh: boolean;
  /** When she was last hurt, and by what (an arrow from something out of sight is still out there). */
  recentHurt?: RecentHurt | null;
  doorWatch?: DoorWatch | null;
}

export interface DoorWatch { signature: string; since: number; tick: number; pinned?: true; watchAt?: Pos }

/** A mob to one side of the house may be safely behind a wall. One just
 * beyond the door can be within retreat range before she clears the porch. */
function blocksExit(memory: LifeMemory, at: Pos): boolean {
  const { door, facing, inside } = memory.home;
  if (!door || !inside) return true;
  // Older homes have the two measured positions but no facing.
  const dx = !facing ? Math.sign(door[0] - inside[0]) : facing === 'west' ? -1 : facing === 'east' ? 1 : 0;
  const dz = !facing ? Math.sign(door[2] - inside[2]) : facing === 'north' ? -1 : facing === 'south' ? 1 : 0;
  if (Math.abs(dx) + Math.abs(dz) !== 1) return true;
  const gap = 8 + fear(memory, 'creeper') * 4;
  for (let i = 0; i <= 3; i++)
    if (distance([door[0] + dx * i, door[1], door[2] + dz * i], at) < gap) return true;
  return false;
}

/** A closed door screens even a mob walking right up to it. Require repeated,
 * uninterrupted daylight observations before discounting stationary, remote mobs. */
export function watchDoor(previous: DoorWatch | null, obs: Observation, memory: LifeMemory): DoorWatch | null {
  const { door, inside, builtAt, repair } = memory.home;
  const { tick, day, timeOfDay, thundering, raining } = obs.time;
  if (!builtAt || repair || !door || !inside || !obs.at || distance(obs.at, inside) >= 2
      || obs.dimension !== 'minecraft:overworld' || obs.sleeping || (obs.health ?? 0) < 16
      || timeOfDay < 500 || timeOfDay >= DUSK - 1500 || thundering || raining || !obs.threats?.length) return null;
  // Keep the front door closed. A separate check on the server must also
  // confirm the entire way out and back before she may change the rear wall.
  const lone = obs.threats.length === 1 ? obs.threats[0] : null;
  const field = memory.farm;
  // 346148959: the same creeper stood within the despawn radius for thirteen
  // days. A delayed harvest may justify a detour, never walking past the mob.
  if (lone?.type === 'minecraft:creeper' && lone.at && lone.hidden && !lone.targeting && !lone.confined
      && lone.distance >= 14 && lone.distance <= 16 && Math.abs(lone.at[1] - door[1]) <= 2
      && distance(lone.at, door) >= 12 && (lone.at[0] - door[0]) * Math.sign(door[0] - inside[0])
        + (lone.at[2] - door[2]) * Math.sign(door[2] - inside[2]) >= 8
      && field && field.lastHarvest > 0 && field.tendedDay <= day - 2 && (field.growing ?? 0) >= 4
      && distance(field.centre, inside) <= 48 && distance(field.centre, lone.at) >= 18
      && memory.home.survey && !obs.owner && !obs.plan) {
    const signature = JSON.stringify([memory.worldId, day, door, 'detour', lone.at, field.centre]);
    const continuous = previous?.pinned && previous.signature === signature && previous.tick <= tick && tick - previous.tick <= 400;
    return { pinned: true, watchAt: lone.at, signature, tick, since: continuous ? previous.since : tick };
  }
  const guard = obs.threats.find(mob => mob.hidden && mob.at && distance(mob.at, door) === 0
    && (mob.type === 'minecraft:pillager' || mob.type === 'minecraft:skeleton' && !mob.targeting));
  if (guard && memory.home.survey && !obs.owner && !obs.plan && obs.threats.every(mob => mob === guard
    || guard.type === 'minecraft:skeleton' && mob.at && mob.hidden && !mob.targeting && mob.terrainScreen
      && mob.distance >= 12 && door[1] - mob.at[1] >= 8
      && (mob.type === 'minecraft:zombie' || mob.type === 'minecraft:skeleton' || mob.type === 'minecraft:creeper' && mob.confined))) {
    const signature = JSON.stringify([memory.worldId, day, door, 'blocked', guard.type]);
    const continuous = previous?.pinned && previous.signature === signature && previous.tick <= tick && tick - previous.tick <= 400;
    return { pinned: true, signature, since: continuous ? previous.since : tick, tick };
  }
  const mobs: string[] = [];
  for (const mob of obs.threats) {
    // A patrol can stay locked on to her directly below a mesa for weeks.
    // A close one needs both fresh rock layers and this exact exit, in
    // addition to a continuous minute of calm at the same location.
    if (mob.type === 'minecraft:pillager' && mob.rockLayers && mob.screenedDoor
        && distance(mob.screenedDoor, door) === 0 && mob.at && distance(mob.at, door) >= 7
        && door[1] - mob.at[1] >= 7 && belowCover(mob, door)) {
      mobs.push(`below:${mob.type}@${mob.at}:${!!mob.targeting}`);
      continue;
    }
    // A cave directly under the back of a hill house can be closer than ten blocks.
    // Keep the normal wait and require fresh cover both here and beyond this exact door.
    if ((mob.type === 'minecraft:skeleton' || mob.type === 'minecraft:zombie') && mob.hidden && !mob.targeting
        && mob.terrainScreen && mob.screenedDoor && distance(mob.screenedDoor, door) === 0 && mob.at
        && door[1] - mob.at[1] >= 6 && mob.distance >= 6 && distance(mob.at, door) >= 7
        && (mob.at[0] - inside[0]) * (door[0] - inside[0]) + (mob.at[2] - inside[2]) * (door[2] - inside[2]) <= 0) {
      mobs.push(`below:${mob.type}@${mob.at}`);
      continue;
    }
    if (!mob.at || !mob.hidden || (mob.targeting && !belowCover(mob, door)) || mob.distance < 10 || distance(mob.at, door) < 9
        || (mob.type === 'minecraft:creeper' && (Math.abs(mob.at[1] - door[1]) < 5
          || !belowCover(mob, door) && blocksExit(memory, mob.at)))) return null;
    mobs.push(`${mob.type}@${mob.at}:${!!mob.targeting}:${!!mob.terrainScreen}`);
  }
  // Taking the first step toward the same verified door must not cancel the farm trip.
  const position = mobs.some(mob => mob.startsWith('below:')) ? inside : obs.at;
  const signature = JSON.stringify([memory.worldId, day, door, position, mobs.sort()]);
  const continuous = previous?.signature === signature && previous.tick <= tick && tick - previous.tick <= 400;
  return { signature, since: continuous ? previous.since : tick, tick };
}

/** 531757748: a single patrol member stayed in the door cell for twenty days.
 * Only the server can certify the far side, install a door and escort her out. */
function rearExit(input: BrainInput, watch: DoorWatch, inv: Inventory, ctx: PlanContext): Intention | null {
  const { obs, memory } = input;
  const { door, origin, facing, survey, renovation } = memory.home;
  if (!watch.pinned || watch.tick !== obs.time.tick || watchDoor(watch, obs, memory)?.since !== watch.since
      || memory.home.rearTripDay === obs.time.day
      || !origin || !door || !facing || !survey || distance(origin, survey.site) !== 0 || survey.floorHoles
      || renovation?.wing === 'back' || renovation?.deck?.wing === 'back' || input.request || input.ownerFresh
      || (obs.food ?? 0) < 14 || obs.time.timeOfDay > 8600) return null;
  const field = memory.farm;
  const shortTrip = (obs.health ?? 0) >= 18 && (obs.food ?? 0) >= 18 && field && (field.growing ?? 0) >= 4
    && field.lastHarvest > 0 && field.tendedDay < obs.time.day && distance(field.centre, door) <= 12 && !ctx.blocked('farm');
  if (watch.watchAt && (ctx.blocked('farm') || fieldTripPaused(field, obs.time) || (obs.freeSlots ?? 0) < 2)) return null;
  if (count.meals(inv) < 5 && !shortTrip && !watch.watchAt) return null;
  const rear = survey.base.filter(([x, y, z]) => x === 2 && z === 4 && (y === 1 || y === 2));
  if (rear.length !== 2 || rear[0]![1] === rear[1]![1]) return null;
  const existing = rear.every(row => row[4].endsWith('_door'));
  if (watch.tick - watch.since < (existing && !watch.watchAt ? 600 : 4800)) return null;
  if (!existing) {
    if (!rear.every(row => row[4].endsWith('_planks'))) return null;
    const doorNeeded = !count.doors(inv);
    if (doorNeeded || count.building(inv) < 2) {
      // Keep two blocks to close the wall on interruption. Never walk outside
      // or gather more materials just to make this escape route.
      if (count.building(inv) + count.logs(inv) * 4 < (doorNeeded ? 8 : 2) || !ctx.tableNearby) return null;
      const step = nextStep(doorNeeded ? 'door' : 'building', doorNeeded ? 1 : 2, inv, ctx);
      if (!step || !('call' in step) || step.call.skill !== 'craft') return null;
      const craft = fromStep('home_project', step, '在屋里备好后门和修墙的材料', 87);
      if (craft) craft.call.args = { ...craft.call.args, stationary: true };
      return craft;
    }
  }
  return call('home_project', 'rear_exit', { skill: 'rear_exit', args: {
    x: door[0], y: door[1], z: door[2], facing, install: !existing,
    ...(watch.watchAt && { watchAt: { x: watch.watchAt[0], y: watch.watchAt[1], z: watch.watchAt[2] } }),
  } }, existing ? '从后门出发' : '给家装一扇后门', watch.watchAt ? '田里该收粮了，绕开门前的苦力怕' : '前门一直被堵着，先看看屋后的路', 93);
}

export const NIGHT_START = 12_542;
export const NIGHT_END = 23_460;
const DUSK = 11_300;
const MINUTE = 60_000;
/** How far from her base she wanders looking for things before turning back; nearer once she has a home to get back to by dark. */
const EXPLORE_RANGE = 256;
const EXPLORE_RANGE_HOME = 160;

export const isNight = (obs: Observation): boolean => obs.time.timeOfDay >= NIGHT_START && obs.time.timeOfDay < NIGHT_END;
const isDusk = (obs: Observation, fearOfNight: number): boolean => obs.time.timeOfDay >= DUSK - fearOfNight * 1500 && obs.time.timeOfDay < NIGHT_START;

export function homePoint(obs: Observation, memory: LifeMemory): Pos | null {
  if (obs.dimension && obs.dimension !== 'minecraft:overworld') return null;
  return shelterBed(obs, memory) ?? memory.home.origin ?? memory.home.inside ?? null;
}

function underHutFloor(obs: Observation, { home }: LifeMemory): boolean {
  const { at } = obs, { origin, inside, builtAt } = home;
  return !!builtAt && !!inside && !!origin && !!at && obs.dimension === 'minecraft:overworld'
    && at[1] < origin[1] && Math.abs(at[0] - inside[0]) <= 2 && Math.abs(at[2] - inside[2]) <= 2;
}

/** Waiting for her own crop or staying close to a shelter after a long search is not a failed trip.
 * Actual path failures have their own trapped / dig-out handling. */
export function restingAtHome(obs: Observation, memory: LifeMemory): boolean {
  const { home, farm } = memory;
  if (!home.builtAt || home.repair || !home.inside || !obs.at || distance(home.inside, obs.at) > 24
      || obs.dimension !== 'minecraft:overworld') return false;
  if (woolOutingOver(obs, memory)) return true;
  return !!farm?.growing && farm.checkedTick !== undefined && farm.checkedTick <= obs.time.tick
    && obs.time.tick - farm.checkedTick < 24_000 && distance(home.inside, farm.centre) <= 56;
}

const fear = (memory: LifeMemory, cause: string): number => Math.max(0, Math.min(1, memory.fears[cause] ?? 0));

export function needs(obs: Observation, memory: LifeMemory, now: number): Needs {
  const food = obs.food ?? 20, health = obs.health ?? 20;
  const threat = (obs.threats ?? []).reduce((worst, item) => Math.max(worst, 1 - Math.min(1, item.distance / 16)), 0);
  const night = isNight(obs) ? 1 : isDusk(obs, 0) ? 0.5 : 0;
  const outside = obs.sky ? 1 : 0.3;
  const sinceOwner = memory.lastOwnerSeen ? (now - Date.parse(memory.lastOwnerSeen)) / (24 * 60 * MINUTE) : 1;
  return {
    hunger: Math.max(0, Math.min(1, 1 - food / 20)),
    rest: obs.sleeping ? 0 : night,
    safety: Math.min(1, Math.max(threat, (20 - health) / 20 * 0.8, night * outside * 0.4)),
    mood: memory.mood,
    missOwner: obs.owner ? 0 : Math.max(0, Math.min(1, sinceOwner)),
  };
}

function blocked(memory: LifeMemory, now: number): (key: string) => boolean {
  return key => (memory.blocked[key]?.until ?? 0) > now;
}

/** Match the vertical search window used by Craft, including in steep terrain. */
export function tableInRange(here: Pos, table?: Pos | null): boolean {
  return !!table && Math.abs(here[1] - table[1]) <= 8 && distance(here, table) <= 22;
}

function planContext(obs: Observation, memory: LifeMemory, now: number): PlanContext {
  const here = obs.at;
  const cooling = blocked(memory, now);
  return {
    tableNearby: !!here && (tableInRange(here, memory.home.craftingTable) || tableInRange(here, memory.home.fieldTable)),
    canPlaceTable: true,
    blocked: key => {
      if (cooling(key)) return true;
      if (memory.home.campBed && !obs.fibres && (key === 'hunt:sheep' || key === 'hunt:spider')) return true;
      if (key === 'hunt:sheep' && obs.fibres && !obs.fibres.sheep) return true;
      if (key === 'hunt:spider') return obs.fibres?.spider === false || (obs.health ?? 20) < 16 || (obs.food ?? 20) < 14
        || obs.time.thundering || obs.time.timeOfDay >= HUT_BY || !!obs.threats?.some(mob => !mob.hidden || mob.targeting);
      return false;
    },
  };
}

const call = (activity: Activity, key: string, skill: SkillCall, label: string, why: string, priority: number): Intention =>
  ({ activity, key, call: skill, label, why, priority });

/** Nothing of what she needs is around here: she sets off to look further away. */
const EXPLORABLE: Record<string, string> = { no_trees: '去远一点的地方找树', no_food_animals: '去远一点的地方找吃的', no_sheep: '去远一点的地方找羊',
  no_stone: '去远一点的地方找石头', no_grass: '去远一点的地方找草' };
const ANIMAL_NAMES = { 'minecraft:sheep': '羊', 'minecraft:cow': '牛', 'minecraft:pig': '猪', 'minecraft:chicken': '鸡', 'minecraft:rabbit': '兔子' };
let exploring: { obs: Observation; memory: LifeMemory; now: number; at: Pos | null; base: Pos | null; health: number; settled: boolean; daylight: boolean } | null = null;

/** Minecraft yaw (0 = south, 90 = west) of the direction from one place to another. */
const yawToward = (from: Pos, to: Pos): number => (Math.atan2(-(to[0] - from[0]), to[2] - from[2]) * 180 / Math.PI + 360) % 360;

/** Allow for both directions of the next leg. A long climb back can cost
 * more daylight than the walk to the valley floor. */
function shortOnDaylight(obs: Observation, away: number, roundTrip = false): boolean {
  const fragile = (obs.health ?? 20) < HEALED || (obs.food ?? 20) <= 5;
  const remaining = (fragile ? 9200 : 10_900) - obs.time.timeOfDay;
  const steps = away + (roundTrip ? 128 : 0);
  return remaining <= Math.min(4000, steps * (fragile ? 18 : 13));
}

const exploreFor = (blockedReason: string, why: string, priority: number, activity: Activity): Intention | null => {
  const label = EXPLORABLE[blockedReason];
  if (!label || !exploring) return null;
  // Not off into the unknown while badly hurt, except by daylight for food: without it her health never comes back.
  if (exploring.health < 10 && !(blockedReason === 'no_food_animals' && exploring.daylight)) return null;
  const { at, base, memory, now, obs } = exploring;
  const returnTo = memory.home.inside ?? base;
  if (blockedReason === 'no_food_animals' && exploring.settled && at && returnTo && !nearbyFood(obs)
      && shortOnDaylight(obs, distance(at, returnTo), true)) return null;
  const seekingWool = blockedReason === 'no_sheep' && !!obs.fibres && !!memory.home.builtAt;
  if (seekingWool && !canSearchPasture(obs, memory)) return null;
  const seekTrees = blockedReason === 'no_trees' && !exploring.settled && !memory.home.origin;
  // A campsite or construction site matters. An empty spawn point in the desert doesn't.
  const range = seekingWool ? woolRange(obs, memory) : exploring.settled ? EXPLORE_RANGE_HOME : seekTrees ? 1024 : EXPLORE_RANGE;
  const isBlocked = blocked(memory, now);
  if (at && memory.sightings && (blockedReason === 'no_sheep' || blockedReason === 'no_food_animals')) {
    let nearest: (typeof memory.sightings)[number] | undefined;
    let nearestDistance = Infinity;
    for (const sighting of memory.sightings) {
      if (blockedReason === 'no_sheep' && sighting.type !== 'minecraft:sheep') continue;
      if (seekingWool && (sighting.tick > obs.time.tick || obs.time.tick - sighting.tick > 48_000)) continue;
      // Old saves can remember animals deep under the hill (a chicken
      // 44 blocks below her on seed 346148959). Keep a climbable return.
      const drop = at[1] - sighting.at[1];
      if (drop > 12 && drop * 2 > Math.hypot(at[0] - sighting.at[0], at[2] - sighting.at[2])) continue;
      if (isBlocked(`goto:sighting:${sighting.type}`) || (base && distance(base, sighting.at) > range)) continue;
      const away = distance(at, sighting.at);
      if (seekingWool && !obs.fibres?.sheep && away <= 16) continue;
      if ((away <= 200 || seekingWool) && away < nearestDistance) { nearest = sighting; nearestDistance = away; }
    }
    if (nearest) {
      const [x, y, z] = nearest.at;
      if (seekingWool && base) {
        // A lead beyond one leg is a direction, never a licence for
        // one uninterrupted walk. Keep the normal daylight and food checks.
        const bearing = yawToward(at, nearest.at);
        const route = pastureCourse(at, base, bearing, obs, memory, nearestDistance);
        const detour = route.yaw !== Math.round(bearing) % 360;
        if (nearestDistance > route.distance || detour) {
          if (isBlocked('explore')) return null;
          return call('explore', 'explore', { skill: 'explore', args: route },
            detour ? '绕开险地去找羊群' : '沿着上次看见羊群的方向走', why, Math.min(priority, 40));
        }
      }
      const avoid = seekingWool ? lostGround(obs, memory).map(({ at: [x, y, z] }) => ({ x, y, z })) : [];
      return call('explore', `goto:sighting:${nearest.type}`, { skill: 'go_to', args: { x, y, z, reach: 8, pasture: true,
        ...(avoid.length && { avoid }) } },
        `去之前看到${ANIMAL_NAMES[nearest.type]}的地方`, why, Math.min(priority, 40));
    }
  }
  if (isBlocked('explore')) return null;
  let yaw = memory.explore?.yaw ?? Math.floor(Math.random() * 360);
  // A trip that ended away from home is over once she has come back. Sweep a
  // different sector next time instead of retracing an empty valley every morning.
  if ((blockedReason === 'no_sheep' || blockedReason === 'no_food_animals' || blockedReason === 'no_stone') && exploring.daylight && exploring.settled
      && at && base && memory.explore?.at && distance(at, base) <= 24 && distance(memory.explore.at, base) >= 50)
    yaw = Math.round(yawToward(base, memory.explore.at) + 137) % 360;
  // Far enough from her base: look on the way back instead of wandering off for good.
  if (at && base && distance(at, base) > range) yaw = Math.round(yawToward(at, base) + (Math.random() * 120 - 60));
  if (seekingWool && at && base)
    return call('explore', 'explore', { skill: 'explore', args: pastureCourse(at, base, yaw, obs, memory) },
      '去没找过的草地看看', why, Math.min(priority, 40));
  const seekForage = ['no_food_animals', 'no_grass', 'no_stone'].includes(blockedReason)
    && exploring.daylight && obs.time.timeOfDay <= 7500 && memory.home.builtAt && !memory.home.repair && !memory.farm?.growing
    && obs.forage && !obs.forage.seeds && !obs.forage.berries && !count.seeds(obs.inventory ?? {})
    && (obs.freeSlots ?? 0) > 0 && !nearbyFood(obs) && (obs.food ?? 0) >= 8 && exploring.health >= 10
    && at && returnTo && distance(at, returnTo) <= 128 && !shortOnDaylight(obs, distance(at, returnTo), true);
  // A wooden pick is still usable. Do not spend all day repeatedly walking
  // the same 190 blocks for a better one, especially with an empty pack.
  if (blockedReason === 'no_stone' && (activity === 'tools' || activity === 'home_project')
      && memory.home.builtAt && !memory.home.repair && !seekForage) {
    if (!at || !returnTo || distance(at, returnTo) > 24 || memory.stoneSearchDay === obs.time.day || isBlocked('stone:scout')
        || !exploring.daylight || obs.time.timeOfDay > 6500 || obs.time.thundering || exploring.health < 16
        || (obs.food ?? 0) < 14 || count.meals(obs.inventory ?? {}) < 8 || obs.threats?.some(mob => !mob.hidden || mob.targeting)) return null;
    // Count a joint outing from her actual departure, not 64 blocks later
    // when she first concludes there is no exposed stone on this hillside.
    const joint = obs.fibres && !obs.fibres.sheep && !shelterBed(obs, memory) && !count.beds(obs.inventory ?? {})
      && !woolColour(obs.inventory ?? {}) && (memory.farm?.growing ?? 0) >= 6 && canSearchPasture(obs, memory);
    const course = joint ? pastureCourse(at, returnTo, yaw, obs, memory) : { yaw };
    const seekStone = !memory.pastures?.hazards?.some(p => p.tick <= obs.time.tick && obs.time.tick - p.tick < 48_000
      && distance(at, p.at) <= 132);
    const wider = seekStone && memory.stoneSearchDay !== undefined && memory.stoneSearchDay < obs.time.day
      && exploring.health >= 18 && (obs.food ?? 0) >= 16 && count.meals(obs.inventory ?? {}) >= 12
      && obs.threats?.length === 0 && !obs.afloat && !obs.time.raining && obs.time.timeOfDay <= 3500
      && memory.farm?.tendedDay === obs.time.day && (memory.farm.growing ?? 0) >= 6;
    return call('explore', 'stone:scout', { skill: 'explore', args: { ...course, distance: wider ? 96 : 64, seekStone } },
      joint ? '沿草坡找石头和羊' : label, why, Math.min(priority, 40));
  }
  const args = seekTrees ? { yaw, distance: 96, seekTrees: true }
    : seekForage ? { yaw, distance: 64, seekForage: true } : { yaw, distance: 64 };
  return call('explore', 'explore', { skill: 'explore', args },
    seekForage ? '去附近找野果和草籽' : label, why, Math.min(priority, 40));
};

/** The ledger key's kind for a hunt: sheep for wool, spiders for string, anything else is food. */
const huntKind = (animals: unknown): string => {
  const list = Array.isArray(animals) ? animals : [];
  return list.length === 1 && list[0] === 'minecraft:sheep' ? 'sheep' : list.length === 1 && list[0] === 'minecraft:spider' ? 'spider' : 'food';
};

const fromStep = (activity: Activity, step: Step | null, why: string, priority: number): Intention | null => {
  if (!step) return null;
  if ('blocked' in step) return exploreFor(step.blocked, why, priority, activity);
  const key = step.call.skill === 'craft' ? `craft:${String(step.call.args?.item ?? '')}`
    : step.call.skill === 'compost' && step.call.args?.turf ? 'compost:leaves'
    : step.call.skill === 'hunt' ? `hunt:${huntKind(step.call.args?.animals)}`
    : (activity === 'plan' || activity === 'home_project') && step.call.skill === 'smelt' ? 'supply:charcoal'
    : activity === 'plan' && step.call.skill === 'mine' ? 'supply:' + String((step.call.args?.blocks as string[])[0])
    : step.call.skill === 'mine' && step.call.args?.kindling ? 'mine:kindling'
    : step.call.skill === 'mine' && step.call.args?.dyeFlowers ? 'mine:dye'
    : step.call.skill === 'mine' && JSON.stringify(step.call.args?.blocks).includes('grass') ? 'mine:grass' : step.call.skill;
  // Never the same dead end again straight away, whatever led here.
  if (exploring && (exploring.memory.blocked[key]?.until ?? 0) > exploring.now) return null;
  return call(activity, key, step.call, step.label, why, priority);
};

function returnForTable(obs: Observation, memory: LifeMemory, ctx: PlanContext, why: string, priority: number): Intention | null {
  const { builtAt, repair, inside, craftingTable } = memory.home;
  if (ctx.tableNearby || !builtAt || repair || !inside || !craftingTable || distance(inside, craftingTable) > 8
      || !obs.at || distance(obs.at, inside) > EXPLORE_RANGE_HOME || ctx.blocked('go_home') || obs.time.thundering) return null;
  return call('go_home', 'go_home', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 2 } },
    '回家用工作台', why, priority);
}

/** On a high mesa a walk downhill can save twenty blocks of digging.
 * Reserve this attempt for an established home after a fruitless scouting trip. */
function lowerQuarry(obs: Observation, memory: LifeMemory, ctx: PlanContext, inv: Inventory): Intention | null {
  const { farm, home, stoneSearchDay, quarryDay } = memory;
  const { day, timeOfDay, raining, thundering } = obs.time;
  if (!home.builtAt || home.repair || !home.inside || !home.craftingTable || !home.bed || home.campBed || home.furnace
      || !obs.at || distance(home.inside, obs.at) > 32 || obs.dimension !== 'minecraft:overworld'
      || (memory.quarryMisses ?? 0) >= 3 || stoneSearchDay === undefined || stoneSearchDay >= day
      || quarryDay !== undefined && day - quarryDay < 3 || ctx.blocked('stone:quarry')
      || farm?.tendedDay !== day || (farm.growing ?? 0) < 6 || farm.lastHarvest <= 0
      || timeOfDay < 500 || timeOfDay > 4800 || raining || thundering || obs.afloat || !obs.threats
      || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 16 || (obs.freeSlots ?? 0) < 5 || count.meals(inv) < 12
      || obs.stoneUses === undefined || count.terracotta(inv) < 12 || inv['minecraft:furnace']
      || count.cobblestone(inv) >= (has.stonePickaxe(inv) ? 8 : 3)) return null;
  const here = obs.at;
  // After tending the high field she can still see readings from the
  // caves below it. The lower landing itself must be clear on arrival.
  if (obs.threats.some(mob => !mob.at || !mob.hidden || mob.targeting || !mob.terrainScreen
      || (mob.type !== 'minecraft:skeleton' && mob.type !== 'minecraft:zombie')
      || mob.distance < 7 || here[1] - mob.at[1] < 6)) return null;
  if (obs.stoneUses < 40) {
    if (count.logs(inv) * 4 + count.planks(inv) < 12 || ctx.blocked('craft:minecraft:wooden_pickaxe')) return null;
    const homeward = returnForTable(obs, memory, ctx, '回家备一把耐用的木镐', 38);
    if (homeward) return homeward;
    const step = nextStep('wooden_pickaxe', (inv['minecraft:wooden_pickaxe'] ?? 0) + 1, inv, ctx);
    return step && 'call' in step && step.call.skill === 'craft'
      ? fromStep('tools', step, '下坡采石前备好木镐', 38) : null;
  }
  const [x, y, z] = home.inside;
  return call('tools', 'stone:quarry', { skill: 'mine', args: { quarry: true, x, y, z } },
    '去低处的陶瓦坡采石', '山顶土层太厚，趁天晴沿缓坡下去看看', 38);
}

/** Recipes from supplies already in the hut. The server also forbids walking to a different table. */
function shelteredCraft(obs: Observation, memory: LifeMemory, ctx: PlanContext, inv: Inventory): Intention | null {
  if (obs.freeSlots === 0) return putAway(obs, memory, ctx.blocked, true);
  const chest = memory.home.chest, reserve = memory.pantry;
  if (chest && reserve && reserve.bread > 0 && distance(chest, reserve.at) === 0 && obs.at
      && distance(obs.at, chest) <= 3 && count.food(inv) === 0 && (obs.freeSlots ?? 1) > 0 && !ctx.blocked('pantry:take'))
    return call('get_food', 'pantry:take', { skill: 'chest_take', args: {
      x: chest[0], y: chest[1], z: chest[2], items: ['minecraft:bread'], count: Math.min(3, reserve.bread), stationary: true,
    } }, '从手边的箱子拿面包', '先吃自己存的口粮', 81);
  const table = memory.home.craftingTable;
  if (!obs.at || !table || distance(obs.at, table) > 3 || (obs.freeSlots ?? 1) < 1) return null;
  const bake = (inv['minecraft:wheat'] ?? 0) >= 3 && count.food(inv) === 0;
  const needBed = !shelterBed(obs, memory) && !count.beds(inv)
    && (woolColour(inv) || (inv['minecraft:string'] ?? 0) >= 4 || dyeBedWool(inv, ctx));
  if (!bake && !needBed) return null;
  const step = nextStep(bake ? 'bread' : 'bed', bake ? 3 : 1, inv, ctx);
  if (!step || !('call' in step) || step.call.skill !== 'craft') return null;
  const plan = fromStep(bake ? 'get_food' : 'home_project', step, '在屋里就能做', 81);
  if (plan) plan.call.args = { ...plan.call.args, stationary: true };
  return plan;
}

/** Even a short walk can take her downhill into a blind spot. Keep one idle outing for a quiet morning.
 * Food, wool and building trips have their own rules and always come first. */
function idleAtHut({ obs, memory, now, recentHurt }: BrainInput): Intention | null {
  const { inside, builtAt, repair, strollDay } = memory.home;
  if (!builtAt || repair || !inside || !obs.at || (obs.dimension && obs.dimension !== 'minecraft:overworld') || obs.afloat) return null;
  const isBlocked = blocked(memory, now);
  if (distance(obs.at, inside) >= 2) {
    if (isBlocked('go_home')) return null;
    return call('go_home', 'go_home', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } },
      '回家歇脚', '今天手头的活都忙完了', 12);
  }
  const { day, timeOfDay, raining, thundering } = obs.time;
  if (strollDay !== day && timeOfDay >= 1200 && timeOfDay < 7000 && !raining && !thundering
      && (obs.health ?? 0) >= 18 && (obs.food ?? 0) >= 18 && count.food(obs.inventory ?? {}) >= 2
      && (!recentHurt || now - recentHurt.at > 15_000) && !obs.threats?.length && !isBlocked('home:stroll')) {
    return call('wander', 'home:stroll', { skill: 'wander', args: { x: inside[0], y: inside[1], z: inside[2], radius: 7 } },
      '在家附近走走', '趁早上天气好，出去透透气', 10);
  }
  const why = restFromPasture(obs, memory) ? '连续三天没带回羊毛和线，今天留在家附近' : '省点体力，等下一次收成';
  return call('rest', 'rest', { skill: 'rest', args: { ticks: 400 } }, '在家休息', why, 10);
}

/** The one thing she does next. Called after every finished step, and when something happens to her. */
export function decide(input: BrainInput): Intention {
  // Use the same eligibility as Hands.canHarvest for autonomous work. Keep
  // the actual bag intact for the HUD, handovers and the two-pick repair.
  if (!input.request && input.obs.inventory && input.obs.spentPicks) {
    const inventory = { ...input.obs.inventory };
    for (const [id, spent] of Object.entries(input.obs.spentPicks)) {
      if (id.endsWith('_pickaxe') && inventory[id]) inventory[id] = Math.max(0, inventory[id]! - spent);
    }
    input = { ...input, obs: { ...input.obs, inventory } };
  }
  exploring = { obs: input.obs, memory: input.memory, now: input.now, at: input.obs.at ?? null, base: homePoint(input.obs, input.memory) ?? input.memory.explore?.base ?? null,
    health: input.obs.health ?? 20, settled: !!(input.memory.home.bed ?? input.obs.bed ?? input.memory.home.builtAt),
    daylight: !isNight(input.obs) && !isDusk(input.obs, fear(input.memory, 'night')) };
  try {
    let intention = decideNow(input);
    const { door, inside, builtAt } = input.memory.home;
    // A last guard against loops: a step that just failed is not chosen again unless it is about her safety.
    if (intention.priority < 85 && (input.memory.blocked[intention.key]?.until ?? 0) > input.now) {
      intention = isNight(input.obs) ? call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '待着休息', '刚才没做成，先缓一缓', 5)
        : idleAtHut(input) ?? call('wander', 'wander', { skill: 'wander', args: { radius: 10 } }, '四处走走', '刚才没做成，先缓一缓', 10);
    }
    // Only pack for a real departure. Otherwise a blocked outing could
    // alternate between taking a fourth loaf and storing it again.
    const { chest } = input.memory.home, pantry = input.memory.pantry;
    if (intention.call.skill === 'explore' && intention.call.args?.seekPasture && !input.request && !input.ownerFresh
        && (!input.recentHurt || input.now - input.recentHurt.at > 20_000)
        && chest && pantry && inside && distance(chest, pantry.at) === 0 && distance(inside, chest) <= 8
        && !blocked(input.memory, input.now)('pantry:take')) {
      const extra = pastureBread(input.obs, input.memory, pantry.bread);
      if (extra) return call('get_food', 'pantry:take', { skill: 'chest_take', args: {
        x: chest[0], y: chest[1], z: chest[2], items: ['minecraft:bread'], count: extra } },
      '给路上多带点面包', '今天可以去远一点的草地', 36);
    }
    if (intention.call.skill === 'explore' && intention.call.args?.seekPasture && canGatherString(input))
      intention.call.args.seekWeb = true;
    if (intention.call.skill === 'rest' && builtAt && door && inside && input.obs.at
      && (!input.obs.dimension || input.obs.dimension === 'minecraft:overworld') && distance(inside, input.obs.at) < 2) {
      intention.call.args = { ...intention.call.args, x: door[0], y: door[1], z: door[2] };
    }
    return intention;
  } finally { exploring = null; }
}

/** Stop for one visible web on a well provisioned daylight walk only. */
function canGatherString({ obs, memory, request, ownerFresh, recentHurt, now }: BrainInput): boolean {
  const inv = obs.inventory;
  return !request && !ownerFresh && !!inv && !!obs.fibres && !obs.fibres.sheep && !obs.fibres.loose
    && !memory.pastures?.returning && !memory.home.repair && !shelterBed(obs, memory)
    && !count.beds(inv) && !woolColour(inv) && (inv['minecraft:string'] ?? 0) < 4 && has.sword(inv)
    && (obs.health ?? 0) >= 16 && (obs.food ?? 0) >= 14 && count.meals(inv) >= 8 && (obs.freeSlots ?? 0) > 0
    && !obs.afloat && !obs.time.raining && obs.time.timeOfDay < 5800 && obs.threats?.length === 0
    && (!recentHurt || now - recentHurt.at > 20_000) && !blocked(memory, now)('wool:web')
    && canSearchPasture(obs, memory);
}

function decideNow(input: BrainInput): Intention {
  const { obs, memory, now } = input;
  const inv: Inventory = obs.inventory ?? {};
  const health = obs.health ?? 20, food = obs.food ?? 20;
  const home = homePoint(obs, memory);
  // A failed trip to shore must not turn into two hundred ticks of resting underwater.
  if (obs.afloat && (obs.air ?? 300) <= 220)
    return call('dig_out', 'dig_out', { skill: 'dig_out' }, '先浮上去换气', '水下快没气了', 101);
  // Coordinates in the overworld must never be reused for sleep, construction or retreat in another dimension.
  if (obs.dimension && obs.dimension !== 'minecraft:overworld') {
    const danger = dangerStep({ obs, memory, now, isBlocked: blocked(memory, now), refuge: null, home: null,
      indoors: false, night: false, recentHurt: input.recentHurt ?? null });
    if (danger) return danger;
    if (food <= 14 && count.food(inv) > 0) return call('eat', 'eat', { skill: 'eat' }, '吃东西', '在外面也要吃饱', 88);
    if (input.request?.kind === 'scout') {
      const step = requestStep(input.request, obs, memory, now);
      if (step && !('blocked' in step)) return step;
    }
    return call('rest', 'survey_wait', { skill: 'rest', args: { ticks: 80 } }, '在附近等你', '这里不能用主世界的床，等你指路', 30);
  }
  // Shut in her hut: monsters outside the walls are no danger, and she can rest there to heal.
  const indoors = !memory.home.repair && !!memory.home.builtAt && !!memory.home.inside && !!obs.at && distance(obs.at, memory.home.inside) < 2;
  // Where to run to: inside her hut once there is one. Its origin is the doorway, and "safe at home" in the
  // doorway with a creaking beside her ended every flee at once (seed 33, r22: 118 times, then dead).
  const refuge = memory.home.repair ? null : memory.home.builtAt && memory.home.inside ? memory.home.inside : home;
  const ctx = planContext(obs, memory, now);
  const isBlocked = blocked(memory, now);
  const night = isNight(obs);
  const farmPaused = fieldTripPaused(memory.farm, obs.time);
  const movePlot = exhaustedSlope(memory, obs.time.tick);

  // 1. Safety first (see safety.ts): run from what she cannot beat, fight what she can, dig in when she can do neither.
  const safety = { obs, memory, now, isBlocked, refuge, home, indoors, night, recentHurt: input.recentHurt ?? null };
  const back = returnFromMine(memory, obs, isBlocked);
  if (back && canRetreatOnTrail(memory, obs)) return back;
  const danger = dangerStep(safety);
  if (danger) {
    // A mob knocked back across her doorstep is no reason to open the
    // door or leave the house. Recheck from the room after each contact.
    if (indoors && danger.call.skill === 'fight' && memory.home.door) {
      const [x, y, z] = memory.home.door;
      danger.call.args = { ...danger.call.args, x, y, z, holdInside: true };
      danger.label = '守在屋里，关好门';
    }
    return danger;
  }

  // Before her first hut, a nearby scouting departure point can be the only evidence that the
  // sunlit floor of a ravine is still far below open country. Never turn it into a permanent home.
  const base = memory.explore?.base;
  const exit = home ?? (obs.at && base && base[1] - obs.at[1] >= 8 && distance(obs.at, base) <= 64 ? base : null);
  const deep = home && obs.at && obs.sky === false && !obs.surface && home[1] - obs.at[1] >= 12;
  const rangeHome = home && obs.at ? distance(obs.at, home) : Infinity;
  const verifyPath = rangeHome > 10 && (rangeHome <= 112 || deep)
    && Boolean(memory.blocked['home:no_path'] && memory.blocked['home:no_path'].until > now);
  const escape = exit ? { x: exit[0], y: exit[1], z: exit[2], ...(verifyPath ? { pathFailed: true } : {}) } : {};
  // In deep water she can neither rest nor work, and resting there drowns her: swim to the nearest shore.
  if (obs.afloat && !isBlocked('dig_out'))
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, '游上岸', '在水里', 87);

  // A failed path can leave a long-lived trapped flag. Heal while screened
  // instead of marching back toward the same blast at half a heart.
  const suffocating = input.recentHurt?.cause === 'inWall' && now - input.recentHurt.at < 5000;
  if (health < 8 && !suffocating && !obs.afloat && !obs.sleeping
      && !obs.threats?.some(t => !t.hidden || t.targeting)) {
    if (food < 18 && count.food(inv) && !isBlocked('eat'))
      return call('eat', 'eat', { skill: 'eat' }, '吃东西回血', '先把伤养好再赶路', 89);
    if (!indoors && obs.sky === false && food >= 18)
      return call('rest', 'recover:covered', { skill: 'rest', args: { ticks: 80 } }, '在掩护下养伤', '等恢复了体力再出去', 89);
  }

  // Close in plan view can still be directly underneath a broken floor (1553755893).
  if (underHutFloor(obs, memory) && !isBlocked('dig_out') && obs.task?.skill !== 'prospect_iron')
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: { ...escape, pathFailed: true } },
      '从地基旁边绕出去', '先走出屋底再补地板', 87);

  // Climb out of last night's pit before checking the way into the yard.
  if (!indoors && isBlocked('trapped') && !isBlocked('dig_out') && (suffocating || obs.sky === false))
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, '挖条路回到地面', '被困住了', 87);

  const entry = memory.home.door;
  if (entry && memory.home.facing && memory.home.builtAt && !memory.home.repair && obs.at && !indoors && !obs.afloat
      && !input.request && !obs.threats?.length && !obs.time.thundering && !night && obs.time.timeOfDay < 9500
      && health >= 14 && food >= 12 && isBlocked('home:no_path') && !isBlocked('reopen_path')
      && Math.abs(entry[1] - obs.at[1]) <= 6 && distance(entry, obs.at) < 72) {
    const [x, y, z] = entry;
    return call('go_home', 'reopen_path', { skill: 'reopen_path', args: { x, y, z, facing: memory.home.facing } },
      '查看门前小路', '回家的路被挡住了，看看是不是树叶长密了', 78);
  }

  // Trapped (a pit she cannot climb out of, a cave with no way up): dig her way out first, toward home.
  if (!indoors && isBlocked('trapped') && !isBlocked('dig_out'))
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, obs.sky === false ? '挖条路回到地面' : '从坑里挖出去', '被困住了', 87);

  // Badly hurt, or hurt by something out of sight: eat and lie low until healed.
  const recovery = recoveryStep(safety);
  if (recovery) return recovery;

  // 2. Eat when hungry, find food when there is none.
  if (food <= 6 && count.food(inv) > 0) return call('eat', 'eat', { skill: 'eat' }, '吃东西', '饿得厉害', 88);
  // Hurt: health only comes back on a nearly full stomach.
  if (health < 14 && food < 18 && count.food(inv) > 0 && !isBlocked('eat')) return call('eat', 'eat', { skill: 'eat' }, '吃东西回血', '受伤了，吃饱才能慢慢好起来', 62);
  if (memory.home.builtAt && health < 18 && food < 18 && count.meals(inv) >= 12 && !isBlocked('eat') && !night)
    return call('eat', 'eat', { skill: 'eat' }, '吃点东西养伤', '把体力恢复好再出门', 62);
  if (food <= 14 && count.food(inv) > 0 && !night) return call('eat', 'eat', { skill: 'eat' }, '吃东西', '有点饿了', 60);

  if (back) return back;

  const needsFood = (food <= 12 || health < 16 && food < 18) && count.food(inv) === 0;
  if (needsFood && indoors && !input.request && !input.ownerFresh) {
    const supplies = shelteredGrain(memory, obs, isBlocked);
    if (supplies) return call('get_food', supplies.key, supplies.call, supplies.label, '先用手边的存粮', 81);
    if (!input.recentHurt || now - input.recentHurt.at > 20_000 || input.recentHurt.cause === 'starve') {
      const plot = gardenField(memory, obs, ctx);
      if (plot) return call('farm', plot.key, { skill: 'farm', args: plot.args }, plot.label, '没有存粮，沿高地短路往返', 87);
      const garden = fromStep('farm', leafStep(memory, obs, ctx), '麦种用完了，附近还有草地', 87);
      if (garden) return garden;
    }
  }

  // In a deep cave the floor can extend for hundreds of cells with no path up to the hut.
  if (deep && (rangeHome <= 120 || verifyPath)
      && obs.task?.skill !== 'prospect_iron' && !isBlocked('dig_out') && (memory.blocked.go_home?.count ?? 0) >= 1)
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, '找回到地面的路', '地面上的家还在很高的地方', 81);

  // A thunderstorm: lightning and monsters by day. In to bed if home is close (beds work in a storm), else dig in.
  const bed = shelterBed(obs, memory);
  if (obs.time.thundering && !obs.sleeping && obs.sky !== false) {
    if (bed && obs.at && distance(obs.at, bed) <= 48 && !isBlocked('sleep'))
      return call('sleep', 'sleep', { skill: 'sleep', args: { x: bed[0], y: bed[1], z: bed[2] } }, '回家躲雷', '打雷了', 85);
    if (!isBlocked('dig_in')) return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲雷', '打雷了，外面危险', 84);
  }

  // 3. Night: home to bed. Dusk: head home.
  // Leaves can shade a perfectly usable forest floor. Do not mistake this
  // for standing inside a cave or under a building.
  const outside = obs.sky !== false || obs.surface === true;
  // The first shelter takes walking, digging, crafting and covering. Start before dark when stranded.
  if (!bed && !memory.home.builtAt && !memory.home.origin && !count.beds(inv)
    && !input.request
    && obs.time.timeOfDay >= DUSK && obs.time.timeOfDay < NIGHT_START && !obs.sleeping && outside
    && !isBlocked('dig_in') && !obs.plan)
    return call('shelter', 'dig_in', { skill: 'dig_in' }, '趁天亮找地方过夜', '还没有住处，先准备过夜', 84);
  if (night && !obs.sleeping) {
    const homeDistance = bed && obs.at ? distance(obs.at, bed) : 0;
    // At her hut: mend it first if something broke it, or the night inside is no safer than outside.
    const mend = repairStep(inv, memory, obs, ctx, 85);
    if (mend && mend.key === 'repair_hut') return mend;
    // Home is close enough to reach safely in the dark: go to bed there.
    if (bed && homeDistance <= 48 && !isBlocked('sleep'))
      return call('sleep', 'sleep', { skill: 'sleep', args: { x: bed[0], y: bed[1], z: bed[2] } }, '回家睡觉', '天黑了', 85);
    // A hut but no bed yet: wait the night out inside with the door shut.
    const inside = memory.home.builtAt ? memory.home.inside : undefined;
    if (!bed && !memory.home.repair && inside && obs.at && distance(obs.at, inside) < 64) {
      // A body reported in the floor directly below the target has arrived.
      // Keep the walk for adjacent horizontal cells, especially the doorway.
      const onFloor = obs.at[0] === inside[0] && obs.at[2] === inside[2] && inside[1] - obs.at[1] === 1;
      if (!onFloor && distance(obs.at, inside) > 0 && !isBlocked('shelter:hut'))
        return call('shelter', 'shelter:hut', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } }, '回小屋过夜', '还没有床，先在屋里躲着', 84);
      if (distance(obs.at, inside) <= 1.5) return shelteredCraft(obs, memory, ctx, inv) ?? call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '在小屋里待着', '没有床，等天亮', 84);
    }
    // Too far to walk home through the night: shelter here, as on a first night.
    if (count.beds(inv) > 0 && !isBlocked('place:bed'))
      return call('shelter', 'place:bed', { skill: 'place', args: { items: ['#minecraft:beds'] } }, '把床放下', bed ? '离家太远了，先在这里睡' : '天黑了，先在这里睡', 84);
    if (!isBlocked('dig_in') && outside)
      return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲一晚', bed ? '离家太远了，天黑不赶路' : '天黑了，没有家，外面有怪物', 84);
    if (bed && homeDistance > 48 && homeDistance < 160 && !isBlocked('go_home'))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: bed[0], y: bed[1], z: bed[2], reach: 3 } }, '往家走', '天黑了，要回家睡觉', 83);
  }

  // The door can be quiet while the first stretch of a long food trip is
  // still dangerous at dawn (346148959). Give daylight time to clear it.
  // Keep the earlier start for a nearby crop and the live doorway check below.
  const dawn = health <= 6 && !memory.farm?.growing && count.food(inv) === 0 && !obs.threats?.length ? 1800 : 500;
  if (indoors && !obs.sleeping && (obs.time.timeOfDay >= NIGHT_END || obs.time.timeOfDay < dawn)) {
    if (food < 18 && health < 18 && count.food(inv) > 0 && !isBlocked('eat'))
      return call('eat', 'eat', { skill: 'eat' }, '吃点东西养伤', '天快亮了，先补体力', 83);
    return shelteredCraft(obs, memory, ctx, inv) ?? call('rest', 'wait_dawn', { skill: 'rest', args: { ticks: 100 } }, '等天亮透', '等外面安全些再出门', 82);
  }

  // In her hut with monsters about outside: wait for them to go (by day they burn or wander off) rather than walk out
  // into them (acceptance 3, 22-1 and 33-2: she fled into her hut, went straight back out to explore or wander, and
  // the creepers at the door killed her). A pursuer can lose its target while still
  // standing by the door. Hunger changes which supplies to use, never the exit check.
  // Screened, untargeted mobs can persist underground indefinitely. Only leave by
  // daylight with a known, clear door. Keep unknown positions and visible mobs unsafe.
  const door = memory.home.door;
  const justHurt = input.recentHurt && now - input.recentHurt.at <= 20_000;
  const doorGuarded = indoors && obs.threats?.some(mob => {
    if (night || obs.time.thundering || !door || !mob.at || !mob.hidden || mob.targeting) return true;
    // A height difference can be a perfectly walkable slope. At low
    // health the height alone must never clear the way to the field.
    if (health < 12 && !(mob.terrainScreen && mob.screenedDoor && distance(mob.screenedDoor, door) === 0)) return true;
    const fromDoor = distance(mob.at, door);
    if (mob.type === 'minecraft:creeper' && mob.confined && health >= 16 && !obs.time.raining && !justHurt)
      return belowCover(mob, door) ? fromDoor < 6 : mob.distance < 8 || blocksExit(memory, mob.at);
    return mob.distance < 10 || fromDoor < 9 || Math.abs(mob.at[1] - door[1]) < 5;
  });
  const watch = input.doorWatch;
  const clear = !justHurt && watch && !watch.pinned && watch.tick === obs.time.tick && watch.tick - watch.since >= 1200
    && watchDoor(watch, obs, memory)?.since === watch.since;
  if (doorGuarded && !obs.sleeping && !clear) {
    const exit = !justHurt && watch?.pinned && !isBlocked('rear_exit') ? rearExit(input, watch, inv, ctx) : null;
    return shelteredCraft(obs, memory, ctx, inv) ?? exit
      ?? call('rest', 'wait_inside', { skill: 'rest', args: { ticks: 100 } }, '在屋里等怪物走开', '门外有怪物', 86);
  }

  const guarded = memory.farm?.guardedTick;
  if (indoors && health < 12 && guarded !== undefined && obs.time.tick >= guarded && obs.time.tick - guarded < 200)
    return shelteredCraft(obs, memory, ctx, inv)
      ?? call('rest', 'farm:guarded', { skill: 'rest', args: { ticks: 100 } }, '在屋里等一会儿', '田边还有怪物', 86);

  // A real receipt survives a flight or a server shutdown. It is never inferred
  // from a furnace containing something. Avoid preempting her own cooking.
  const batch = obs.furnaceWork;
  if (batch && obs.at && distance(obs.at, batch) <= 40 && !isBlocked('furnace:collect')
    && obs.task?.skill !== 'smelt' && (obs.freeSlots ?? 1) > 0) {
    const [x, y, z] = batch;
    return call('cook', 'furnace:collect', { skill: 'smelt_collect', args: { x, y, z } }, '取回上次留在炉里的东西', '上次还没拿到成品', 76);
  }

  const ticket = obs.stationWork;
  if (ticket && obs.at && distance(ticket.chest, obs.at) <= 32 && !isBlocked('station:resume')
    && (obs.freeSlots ?? 1) > 0 && obs.task?.skill !== 'station_run') {
    const [x, y, z] = ticket.chest;
    return call('tools', 'station:resume', { skill: 'station_run', args: { x, y, z, smelter: ticket.smelter, resume: true } },
      '回装置旁取货', '上次还有材料在里面', 76);
  }

  // Postpone non-urgent work while she has neither reserves nor enough
  // hunger for natural healing. Keep a user's explicit food request usable.
  // 4. What the owner asked for.
  if (input.request && (!needsFood || input.request.kind === 'farm')) {
    const step = requestStep(input.request, obs, memory, now, ctx);
    if (step && !('blocked' in step)) return step;
  }

  const pantry = memory.home.chest;
  const reserve = pantry && memory.pantry && distance(memory.pantry.at, pantry) === 0 ? memory.pantry.bread : 0;
  const bread = inv['minecraft:bread'] ?? 0;
  const nearPantry = pantry && memory.home.builtAt && obs.at && distance(obs.at, pantry) <= 32;
  if (obs.freeSlots === 0 && !input.request && !input.ownerFresh && !justHurt) {
    const space = putAway(obs, memory, isBlocked, true);
    if (space) return space;
  }
  if (nearPantry && reserve > 0 && count.food(inv) === 0 && !isBlocked('pantry:take'))
    return call('get_food', 'pantry:take', { skill: 'chest_take', args: { x: pantry[0], y: pantry[1], z: pantry[2], items: ['minecraft:bread'], count: Math.min(3, reserve) } },
      '回家拿面包', '身上没有吃的了', 72);

  const grain = !input.request && !night && !input.ownerFresh ? grainMove(memory, obs, isBlocked) : null;
  if (grain?.take) return call('get_food', grain.key, grain.call, grain.label, '先用家里存下的粮食和麦种', 71);
  if (indoors && !night && !input.request && !input.ownerFresh && !justHurt && !needsFood) {
    const light = fromStep('home_project', lightStep(memory, obs, ctx), '出门前把小屋照亮', 61);
    if (light) return light;
    const bench = replaceBench(obs, memory, inv, ctx);
    if (bench) return bench;
  }
  if (movePlot && !farmPaused && indoors && memory.home.inside && memory.farm?.terraceDay !== obs.time.day
      && !input.request && !input.ownerFresh && !obs.owner && !obs.plan && !justHurt && !obs.afloat && !obs.sleeping
      && !night && obs.time.timeOfDay >= 500 && !obs.time.thundering && !obs.time.raining && obs.threats?.length === 0
      && !isBlocked('farm:terrace') && !isBlocked('farm') && canPlantNow(inv, obs) && !nearbyFood(obs)
      && !count.rawMeat(inv) && (inv['minecraft:wheat'] ?? 0) < 3 && !inv['minecraft:hay_block']) {
    const [x, y, z] = memory.home.inside;
    return call('farm', 'farm:terrace', { skill: 'farm', args: { x, y: y - 1, z, localPlot: true, till: 8 } },
      '在家附近重新播种', '坡下的田已经空了，找一块能安全往返的地', 71);
  }
  if (!input.request && !night && !input.ownerFresh && !justHurt) {
    // Once a bale has been opened, bake before trying to put unrelated
    // items away. The chest may be full and she may have just one free slot.
    if (!count.food(inv) && (inv['minecraft:wheat'] ?? 0) >= 3 && (obs.freeSlots ?? 36) <= 6 && !obs.threats?.length) {
      const bake = shelteredCraft(obs, memory, ctx, inv);
      if (bake) return bake;
    }
    const bale = baleStep(memory, obs);
    if (bale && 'call' in bale && (!grain || bale.call.args?.item === 'minecraft:wheat')) {
      const open = bale.call.args?.item === 'minecraft:wheat';
      const step = fromStep(open ? 'get_food' : 'store', bale, open ? '用储备的小麦做口粮' : '腾出背包，留足做面包的小麦', open ? 70 : 51);
      if (step) return step;
    }
  }
  if (!input.request && !night && !input.ownerFresh && !justHurt && !nearbyFood(obs)
      && (count.food(inv) > 0 || !count.rawMeat(inv) && (inv['minecraft:wheat'] ?? 0) < 3)) {
    const compost = fromStep('farm', compostStep(memory, obs, ctx), '留足播种的麦种，再做骨粉', needsFood ? 70 : 32);
    if (compost) return compost;
  }

  if (!input.request && !night && !memory.farm) {
    if (!input.ownerFresh && !justHurt && (!needsFood || !count.rawMeat(inv))) {
      const regrow = fromStep('farm', regrowStep(memory, obs, ctx), '附近的草没掉种子，先试试让草再长出来', needsFood ? 70 : 38);
      if (regrow) return regrow;
    }
    const start = firstField(obs, memory, ctx, needsFood);
    if (start) return start;
  }

  // Count the walk back before starting another search. A single 64-block leg
  // can carry her past the usual 160-block boundary and out of daylight.
  if (needsFood && !night && memory.home.builtAt && !memory.home.repair && memory.home.inside && obs.at) {
    const inside = memory.home.inside, away = distance(inside, obs.at);
    const fragile = health < HEALED || food <= 5;
    const late = isDusk(obs, fear(memory, 'night')) || shortOnDaylight(obs, away);
    const turn = fragile && away >= 96 && !nearbyFood(obs);
    if (late || turn) {
      if (indoors) return shelteredCraft(obs, memory, ctx, inv)
        ?? call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '留在家里，明早再找吃的', 81);
      const [x, y, z] = inside;
      if (!isBlocked('shelter:hut'))
        return call('go_home', 'shelter:hut', { skill: 'go_to', args: { x, y, z, reach: 0 } },
          late ? '赶在天黑前回家' : '回小屋歇脚', '给返程留出时间和体力', 82);
      if (late && outside && away > 32 && !obs.afloat && !isBlocked('dig_in'))
        return call('shelter', 'dig_in', { skill: 'dig_in' }, '在途中找地方过夜', '回家的路不通，先找掩护', 82);
      if (late) return call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 80 } }, '暂时歇脚', '等一会儿再试着回家', 81);
    }
  }

  // Hurt with nothing to eat: food first, since health only comes back on a nearly full stomach.
  if (needsFood) {
    const furnace = memory.home.furnace;
    if (count.rawMeat(inv) > 0 && furnace && count.fuel(inv) >= 1 && !isBlocked('smelt'))
      return call('cook', 'smelt', { skill: 'smelt', args: { x: furnace[0], y: furnace[1], z: furnace[2], items: Object.keys(RAW_MEAT).filter(id => (inv[id] ?? 0) > 0), count: Math.min(8, count.rawMeat(inv)) } }, '烤肉', '有生肉，烤熟了再吃', 72);
    if ((inv['minecraft:wheat'] ?? 0) >= 3 && !isBlocked('craft:minecraft:bread')) {
      const back = !night && returnForTable(obs, memory, ctx, '带小麦回去做面包', 72);
      if (back) return back;
    }
    if ((inv['minecraft:wheat'] ?? 0) >= 3 && ctx.tableNearby) {
      const bake = fromStep('get_food', nextStep('bread', bread + 1, inv, ctx), '先吃自己种的粮食', 72);
      if (bake) return bake;
    }
    if (indoors && !furnace && count.rawMeat(inv) > 0 && count.fuel(inv) >= 1
        && ((inv['minecraft:furnace'] ?? 0) > 0 || count.cobblestone(inv) >= 8 && ctx.tableNearby)) {
      const kitchen = furnishStep(inv, memory, ctx, true);
      if (kitchen) return { ...kitchen, priority: 72, why: '先把生肉烤熟' };
    }
    // Seed 575133519: repeated empty trips over the ridge unloaded the only wheat
    // and consumed the last hunger points. Keep a recently inspected field ticking
    // while resting under cover. A failed, stale or empty survey is no food reserve.
    const field = memory.farm;
    const inside = memory.home.inside;
    const age = field?.checkedTick === undefined ? Infinity : obs.time.tick - field.checkedTick;
    const safeBase = !night && memory.home.builtAt && !memory.home.repair && inside && obs.at && distance(inside, obs.at) <= 40;
    if (safeBase && !field && !isBlocked('farm:new') && canPlantNow(inv, obs) && !nearbyFood(obs))
      return plantField(inside, 70);
    if (safeBase && field?.growing === 0 && field.tendedDay < obs.time.day && !isBlocked('farm')
        && food >= 10 && health >= 16 && !nearbyFood(obs) && obs.time.timeOfDay < HUT_BY) {
      const prep = !has.hoe(inv) ? farmHoeStep(inv, ctx) : !count.seeds(inv) ? nextStep('seeds', 4, inv, ctx) : null;
      if (prep && 'call' in prep) {
        const restore = fromStep('get_food', prep, '地里空了，先恢复生产', 71);
        if (restore) return restore;
      }
    }
    const conserve = field && !farmPaused && memory.home.builtAt && !memory.home.repair && inside && !isBlocked('farm') && !night
      && canRelyOnField(field, obs, inside);
    const fertilize = field?.compostTick !== undefined && field.compostTick >= (field.checkedTick ?? 0)
      && field.compostDay === obs.time.day && inv['minecraft:bone_meal'] && !obs.threats?.length && obs.time.timeOfDay < HUT_BY;
    if (field && !night && !farmPaused && !movePlot && (field.tendedDay < obs.time.day || conserve && age >= 4000 || fertilize) && !isBlocked('farm')) {
      if (field.growing && !inv['minecraft:bone_meal'] && inv['minecraft:bone'] && !isBlocked('craft:minecraft:bone_meal'))
        return call('get_food', 'craft:minecraft:bone_meal', { skill: 'craft', args: { item: 'minecraft:bone_meal', count: 3 } },
          '做骨粉给田施肥', '缺粮了，让小麦早点成熟', 71);
      return call('get_food', 'farm', { skill: 'farm', args: fieldArgs(field.centre, inv, true) }, '去田里收庄稼', '没吃的了', 70);
    }
    if (conserve && !nearbyFood(obs) && (isBlocked('hunt:food') || recentGrowth(field, obs.time.tick))) {
      if (indoors) return call('rest', 'farm:wait', { skill: 'rest', args: { ticks: 200 } }, '在家等庄稼成熟', '附近找不到吃的，省点体力', 69);
      // Zero selects the walkable cell. A radius of one measures from her eyes to
      // the block centre, 1.12 blocks apart even when standing exactly on target.
      if (!isBlocked('go_home')) return call('go_home', 'go_home', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } },
        '回家守着田地', '附近找不到吃的，省点体力', 69);
      // The hut may be a few metres higher than the field. A failed trip from
      // the last row must not start a 64-block expedition before the retry.
      return call('rest', 'farm:wait', { skill: 'rest', args: { ticks: 100 } }, '在田边歇一会儿', '刚才没找到回家的路，稍后再试', 69);
    }
    const fruit = !night && !input.request && fromStep('get_food', wildFoodStep(memory, obs, ctx), '先把附近的食物和种子带回去', 70);
    if (fruit) return fruit;
    const hunt = fromStep('get_food', nextStep('food', 1, inv, ctx), '没吃的了', 70);
    if (hunt) return hunt;
    // An empty, late hunting trip must not turn into another trip for wood or stone.
    if (!night && memory.home.builtAt && !memory.home.repair && inside && obs.at && !nearbyFood(obs)
        && shortOnDaylight(obs, distance(obs.at, inside), true)) {
      if (!indoors && !isBlocked('shelter:hut')) return call('go_home', 'shelter:hut',
        { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } }, '趁天亮先回家', '来不及再走一趟了', 70);
      if (indoors) return shelteredCraft(obs, memory, ctx, inv)
        ?? call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '留点体力明早再找吃的', 69);
    }
    // Any safe raw food was already counted by count.food. Raw chicken is
    // deliberately refused by the hands, so it must not send her back to eat.
    if (indoors && health < 10 && food > 6)
      return call('rest', 'recover:wait', { skill: 'rest', args: { ticks: 200 } }, '在家里养伤', '等一会儿再找吃的', 64);
  }

  // Evening: walk home before it gets dark (earlier if she is afraid of the night), unless it is too far to make it.
  const evening = bed ?? (memory.home.builtAt ? memory.home.inside : undefined);
  const backtrack = !night && !input.request && pastureReturn(memory, obs, isBlocked);
  if (backtrack) {
    if (!justHurt && !input.ownerFresh && canStopForWool(obs, memory)) {
      const step = nextStep('wool', 3, inv, ctx);
      if (step && 'call' in step && step.call.skill === 'craft' && step.call.args?.item === 'minecraft:shears'
          && (obs.freeSlots ?? 0) >= 2) {
        const shears = fromStep('home_project', step, '趁羊还在眼前，剪下羊毛后回家', 61);
        if (shears) {
          shears.call.args = { ...shears.call.args, stationary: true };
          return shears;
        }
      }
      if (step && 'call' in step && (step.call.skill === 'shear' || step.call.skill === 'hunt'
          && huntKind(step.call.args?.animals) === 'sheep')) {
        if (step.call.skill === 'hunt') step.call.args = { ...step.call.args, radius: 22 };
        const collect = fromStep('home_project', step, '回家前取下眼前的羊毛', 61);
        if (collect) return collect;
      }
    }
    const { at: [x, y, z], key, reach } = backtrack;
    const avoid = returnHazards(obs, memory, backtrack.at);
    return call('go_home', key, { skill: 'go_to', args: { x, y, z, reach, ...(avoid.length && { avoid }) } },
      key.startsWith('pasture:back:') ? '沿来时的路回家' : '把找到的材料带回去', '留出回家的时间和食物', 60);
  }
  if (!input.request && !night && memory.pastures?.returning && outside && !obs.afloat
      && obs.time.timeOfDay >= DUSK - 500 && rangeHome > 48 && !isBlocked('dig_in'))
    return call('shelter', 'dig_in', { skill: 'dig_in' }, '在途中找地方过夜', '天快黑了，明早再赶路', 61);
  if (isDusk(obs, fear(memory, 'night'))) {
    const mend = repairStep(inv, memory, obs, ctx, 59);
    if (mend && mend.key === 'repair_hut') return mend;
  }
  if (evening && obs.at && !night && !isBlocked('go_home')) {
    const away = distance(obs.at, evening);
    // Beyond one navigation leg reserve extra daylight for a detour around water.
    const longWay = away > 96 && obs.time.timeOfDay < NIGHT_START && obs.time.timeOfDay >= DUSK - Math.min(3000, Math.round(away * 10));
    if (away > 12 && (longWay || away < 200 && isDusk(obs, fear(memory, 'night'))))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 4 } }, '往家走', longWay ? '离家远，趁天亮赶路' : '天快黑了', 58);
  }

  // The owner's approved wand plan: safety, meals and sleep still come first; her own projects can wait.
  const plan = obs.plan;
  if (!night && !obs.sleeping && plan && (plan.status === 'confirmed' || plan.status === 'running')) {
    // Once home for the night, don't start a new trip to the worksite before bed.
    if (evening && obs.at && isDusk(obs, fear(memory, 'night')) && distance(obs.at, evening) <= 12)
      return call('rest', 'plan:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '天快黑了，明天接着盖', 58);
    const key = `plan:${plan.planId}`, supplyKey = `plan-supplies:${plan.planId}`;
    const missing = Object.entries(obs.planMissing ?? {}).filter(([, amount]) => amount > 0);
    // A previously reported shortage must not keep her gathering after the owner restocks.
    if (!memory.blocked[supplyKey] || isBlocked(supplyKey)) {
      for (const [id, amount] of missing) {
        const step = nextPlanMaterial(id, amount, inv, { ...ctx, furnace: memory.home.furnace, charcoalFurnace: memory.home.charcoalFurnace, table: memory.home.craftingTable });
        if (step && 'blocked' in step) continue;
        const preparation = fromStep('plan', step, '准备你选好的建筑所需的材料', 56);
        if (preparation) return preparation;
      }
    }
    if (!isBlocked(key) && (!missing.length || !isBlocked(supplyKey))) return call('plan', key,
      { skill: 'build_plan', args: { planId: plan.planId, ...(memory.home.chest ? { chest: memory.home.chest } : {}) } },
      '建造你选好的建筑', '你已经确认了这个设计', 56);
    if (missing.length) return call('plan', `plan-wait:${plan.planId}`, { skill: 'rest', args: { ticks: 100 } },
      '等待建筑材料', plan.blocked?.detail && /[\u4e00-\u9fff]/u.test(plan.blocked.detail)
        ? plan.blocked.detail : '材料还不够，请把缺少的材料放进她的箱子', 56);
  }

  // 5. The owner: go and say hello when they arrive, keep them company for a while.
  const owner = obs.owner;
  const sameWorld = owner && obs.dimension && owner.dimension === obs.dimension && owner.distance !== undefined;
  if (sameWorld && owner.mode !== 'spectator' && (owner.distance ?? 999) < 96) {
    const greetedLongAgo = !memory.lastGreeted || now - Date.parse(memory.lastGreeted) > 30 * MINUTE;
    if ((input.ownerFresh || greetedLongAgo) && !isBlocked('greet'))
      return call('greet', 'greet', { skill: 'follow', args: { distance: 3, ticks: 20 * 20 } }, '去找你', '你来了', 55);
    if ((owner.distance ?? 999) < 24 && !night && !isBlocked('company') && memory.mood > 0.3)
      return call('company', 'company', { skill: 'follow', args: { distance: 4, ticks: 20 * 60 } }, '陪着你', '你在附近', 30);
  }

  if (bed && memory.home.builtAt && obs.at && distance(bed, obs.at) <= 32 && (obs.wornPicks ?? 0) >= 2
    && !isBlocked('repair:picks') && obs.task?.skill !== 'prospect_iron')
    return call('tools', 'repair:picks', { skill: 'repair_picks' }, '把同材质的旧镐合起来', '修一修还能用，也能空出背包', 51);

  // 6. Store things when her pockets are full.
  if (grain && (obs.freeSlots ?? 36) <= 6)
    return call('store', grain.key, grain.call, grain.label, '腾出背包，留够吃饭和播种用的', 51);
  if (!input.request && (obs.freeSlots ?? 36) <= 6) {
    const space = putAway(obs, memory, isBlocked, false);
    if (space) return space;
  }

  // Once back at dusk, don't set off in search of sheep or timber again before nightfall.
  // Even the last local tree may require a detour down a cliff and back up.
  if (!input.request && !input.ownerFresh && !night && memory.home.builtAt && !memory.home.repair
      && memory.home.inside && obs.at && obs.time.timeOfDay >= DUSK - 1500 && obs.time.timeOfDay < NIGHT_START
      && distance(obs.at, memory.home.inside) <= 96) {
    if (indoors) return shelteredCraft(obs, memory, ctx, inv)
      ?? call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '天色晚了，明天再出门', 58);
    if (!isBlocked('go_home')) {
      const [x, y, z] = memory.home.inside;
      return call('go_home', 'go_home', { skill: 'go_to', args: { x, y, z, reach: 0 } }, '趁天亮回屋', '留出绕路回家的时间', 58);
    }
  }
  if (evening && obs.at && isDusk(obs, fear(memory, 'night')) && distance(obs.at, evening) <= 12) {
    if (distance(obs.at, evening) > 2.5 && !isBlocked('go_home'))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 2 } }, '进屋', '天快黑了', 58);
    return call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '天快黑了，明天再出门', 58);
  }

  // A distant old save can lack a return trail. Near home the spent daily allowance only
  // rules out another wool expedition. pastureReturn above handles an actual trip.
  if (!input.request && !bed && evening && obs.at && !night && woolOutingOver(obs, memory)
      && distance(obs.at, evening) > 96 && !isBlocked('go_home'))
    return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 2 } },
      '把找到的材料带回去', '留出回家的时间和食物', 56);

  // Stuck: a long while by day with nothing done (the service keeps count). Change course, harder each time:
  // set off somewhere new, then dig her way out (off a spire, out of a hollow), then somewhere new again.
  const stall = memory.stall?.level ?? 0;
  if (stall > 0 && !night && !isBlocked('unstick') && !restingAtHome(obs, memory)
      && !obs.time.thundering && !obs.threats?.length
      && !shortOnDaylight(obs, 96 + (evening && obs.at ? distance(evening, obs.at) : 0), !!memory.home.builtAt)) {
    if (stall % 2 === 1)
      return call('explore', 'unstick', { skill: 'explore', args: { yaw: Math.round(((memory.explore?.yaw ?? 0) + 90 * stall) % 360), distance: 96,
        ...(!bed && !memory.home.origin && !memory.home.builtAt ? { seekTrees: true } : {}) } },
        '换个地方看看', '在这里好久没做成事了', 48);
    return call('dig_out', 'unstick', { skill: 'dig_out', args: escape }, '想办法离开这里', '在这里好久没做成事了', 48);
  }

  // 7. Projects by daylight: a home, tools, a farm. Far from home (after dying, after exploring): go back first.
  if (!night) {
    // Sheep for her bed within reach of a hunt, in the morning: hunt them first, then go home (acceptance 1, 101-3: twice
    // she turned home with the only sheep for days in sight, just past the range, and never made the bed).
    const here = obs.at;
    const sheepInReach = !!here && memory.home.builtAt && !bed && !woolColour(inv) && obs.time.timeOfDay < 6000 && !isBlocked('hunt:sheep')
      && (obs.sightings ?? []).some(seen => seen.type === 'minecraft:sheep' && distance(here, seen.at) <= 40);
    if (!input.request && !sheepInReach && !count.beds(inv) && here && memory.home.inside && distance(here, memory.home.inside) > 40) {
      const gather = fromStep('get_food', wildFoodStep(memory, obs, ctx), '路上遇到可以带回家的收成', 34);
      if (gather) return gather;
    }
    if (evening && obs.at && distance(obs.at, evening) > woolRange(obs, memory) && !sheepInReach && !isBlocked('go_home'))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 4 } }, '回家', '离家太远了', 46);
    if (memory.home.repair) {
      const mend = repairStep(inv, memory, obs, ctx, 47);
      if (mend) return mend;
    }
    // No roof yet: that first, and a bed she has made goes straight in. Looking for sheep for a hut built without
    // a bed comes after tools and furniture, below.
    const bedInHand = Object.keys(inv).some(id => id.endsWith('_bed') && (inv[id] ?? 0) > 0);
    const needsBed = !bed || memory.home.campBed;
    if (memory.home.builtAt ? needsBed && bedInHand : needsBed || memory.home.origin) {
      const project = homeProject(inv, memory, ctx, null, obs);
      const go = project && atHut(project, obs, memory, isBlocked);
      if (go) return go;
    }
    // Three planks are enough for a bed at home but not for a spare table as well.
    // Reserve those planks before spending wood on tools in the field.
    if (memory.home.builtAt && needsBed && !bedInHand && woolColour(inv) && count.planks(inv) + count.logs(inv) * 4 >= 3) {
      const back = returnForTable(obs, memory, ctx, '羊毛和木头够做床了', 44);
      if (back) return back;
      const makeBed = homeProject(inv, memory, ctx, null, obs);
      if (makeBed?.call.skill === 'craft') return makeBed;
    }
    // The wool for the bed is in hand: make the bed now, before anything else takes the wood (acceptance 1, 101-2:
    // three white wool and two logs, and she burned the logs cooking meat to store, then searched for trees for days).
    if (memory.home.builtAt && needsBed) {
      if (obs.fibres?.loose && !isBlocked('wool:collect') && !woolColour(inv) && (obs.freeSlots ?? 1) > 0)
        return call('home_project', 'wool:collect', { skill: 'collect', args: { radius: 8, fibres: true } }, '捡起附近的羊毛和线', '留着做床', 33);
      if (obs.fibres?.web && canGatherString(input) && !dyeBedWool(inv, ctx))
        return call('home_project', 'wool:web', { skill: 'mine', args: { bedString: true } }, '收集露天蛛网的线', '四根线能做一块羊毛', 33);
      const colour = dyeBedWool(inv, ctx, obs.time.timeOfDay < HUT_BY && count.food(inv) > 0 && health >= 12);
      const project = woolColour(inv) ? homeProject(inv, memory, ctx, null, obs)
        : fromStep('home_project', colour, '给小屋做一张床', 30);
      const go = project && atHut(project, obs, memory, isBlocked);
      if (go) return go;
    }
    const furnace = memory.home.furnace;
    if (count.rawMeat(inv) >= 3 && furnace && count.fuel(inv) >= 1 && !isBlocked('smelt'))
      return call('cook', 'smelt', { skill: 'smelt', args: { x: furnace[0], y: furnace[1], z: furnace[2], items: Object.keys(RAW_MEAT).filter(id => (inv[id] ?? 0) > 0), count: Math.min(8, count.rawMeat(inv)) } }, '烤肉', '把生肉烤熟存着', 33);
    // Bake even with meat in hand, in batches. Leave three loaves in her pockets.
    if (memory.home.builtAt && memory.farm && (inv['minecraft:wheat'] ?? 0) >= 3 && bread < 6 && (reserve < 12 || bread < 3)) {
      const back = !isBlocked('craft:minecraft:bread') && returnForTable(obs, memory, ctx, '带收成回去做口粮', 33);
      if (back) return back;
      const bake = fromStep('farm', nextStep('bread', 6, inv, ctx), '把收成做成口粮', 33);
      if (bake) return bake;
    }
    if (memory.farm && !farmPaused && memory.farm.tendedDay < obs.time.day && obs.time.timeOfDay < 9000 && !isBlocked('farm')) {
      // A farm can survive her death while her hoe and seeds do not. Don't keep visiting bare soil.
      // Six dry rows on 1553755893 produced barely one loaf every few days.
      // A spare hoe is worth making at home, never a reason to postpone
      // harvest for a timber or seed expedition once the plot is established.
      const expand = indoors && ctx.tableNearby && !has.hoe(inv) && hoeMaterials(inv)
        && count.seeds(inv) >= 4 && (memory.farm.growing ?? 12) < 12;
      if (((memory.farm.growing ?? 4) < 4 || expand) && (count.meals(inv) >= 5 || food >= 15 && health >= 16)) {
        const prep = !has.hoe(inv) ? farmHoeStep(inv, ctx)
          : count.seeds(inv) < 4 && !isBlocked('mine:grass') ? nextStep('seeds', 4, inv, ctx) : null;
        if (prep && 'call' in prep) {
          const action = fromStep('farm', prep, '给稀疏的田地补种', 32);
          if (action) return action;
        }
      }
      // If the ridge was all rock, keep the old site as a fallback for a
      // well supplied, healthy morning. An empty-handed trip cannot help.
      if (!movePlot || memory.farm.terraceDay === obs.time.day && count.seeds(inv) && count.meals(inv) >= 10
          && health >= 18 && food >= 16 && !obs.time.raining && !obs.threats?.length && obs.time.timeOfDay < 5400) {
        const centre = memory.farm.centre;
        if (leaveRipe(memory, obs))
          return call('farm', 'farm', { skill: 'farm', args: { ...fieldArgs(centre, inv), leaveRipe: true } },
            '看看有没有缺苗', '存粮够了，熟麦留在田里', 32);
        return call('farm', 'farm', { skill: 'farm', args: fieldArgs(centre, inv) }, '照顾田地', '早上去看看庄稼', 32);
      }
    }
    // A working field needs its morning visit before a trip for tools.
    const quarry = !justHurt && !isBlocked('tools') && lowerQuarry(obs, memory, ctx, inv);
    if (quarry) return quarry;
    if (!has.pickaxe(inv) && !isBlocked('tools')) {
      const pick = count.cobblestone(inv) >= 3 ? 'stone_pickaxe' : 'wooden_pickaxe';
      const step = fromStep('tools', nextStep(pick, 1, inv, ctx), '需要一把还能用的镐子', 40);
      if (step) return step;
    }
    if (has.pickaxe(inv) && !has.stonePickaxe(inv) && !isBlocked('tools')) {
      const step = fromStep('tools', nextStep('stone_pickaxe', 1, inv, ctx), '想要一把更好的镐子', 36);
      if (step) return step;
    }
    if (!has.sword(inv) && count.cobblestone(inv) >= 2 && !isBlocked('tools')) {
      const step = fromStep('tools', nextStep('stone_sword', 1, inv, ctx), '晚上会有怪物，想要一把剑', 34);
      if (step) return step;
    }
    // A finished shelter is enough to locate a farm, even without wool.
    // If grass has already run out, plant the seeds we have before looking farther afield.
    // With a full day's food in hand, finish the furnace and bed first.
    const needsPlot = count.meals(inv) < 20 || count.seeds(inv) > 0;
    const fieldBase = bed ?? (needsPlot && memory.home.builtAt && !memory.home.repair ? memory.home.inside : null);
    if (!memory.farm && fieldBase && obs.time.timeOfDay < HUT_BY && !isBlocked('farm:new')
        && (!obs.at || distance(obs.at, fieldBase) <= 40)) {
      if (!has.hoe(inv)) { const step = fromStep('farm', farmHoeStep(inv, ctx), '想开一块田', 28); if (step) return step; }
      else if (!count.seeds(inv) || count.seeds(inv) < 4 && obs.time.timeOfDay < 5400
          && !woolOutingOver(obs, memory) && !isBlocked('mine:grass')) {
        const step = fromStep('farm', nextStep('seeds', 4, inv, ctx), '想开一块田', 28);
        if (step) return step;
      } else return plantField(fieldBase, 28);
    }
    // One loaf in hand, more at home and a productive plot are enough to
    // wait between harvests. Re-evaluate if the next survey shows a failure.
    const plot = memory.farm;
    const stocked = !input.request && food >= 14 && health >= 16 && count.meals(inv) >= 5
      && (reserve > 0 || count.meals(inv) >= 10) && plot && (plot.growing ?? 0) >= 6 && plot.lastHarvest > 0
      && plot.lastHarvest <= obs.time.day && obs.time.day - plot.lastHarvest <= 2 && plot.checkedTick !== undefined
      && plot.checkedTick <= obs.time.tick && obs.time.tick - plot.checkedTick < 24_000 && recentGrowth(plot, obs.time.tick)
      && memory.home.inside && distance(memory.home.inside, plot.centre) <= 56;
    if (!stocked && !input.request && !sheepInReach && count.food(inv) < 3) {
      const gather = fromStep('get_food', wildFoodStep(memory, obs, ctx), '给家里补点吃的', 26);
      if (gather) return gather;
    }
    if (!stocked && count.food(inv) < 3 && !isBlocked('hunt:food')) {
      const step = fromStep('get_food', nextStep('food', 3, inv, ctx), '存一点吃的', 26);
      if (step) return step;
    }
    // Little home projects: the furniture her hut is still missing, and some wood put by.
    const furnish = furnishStep(inv, memory, ctx);
    const goFurnish = furnish && atHut(furnish, obs, memory, isBlocked);
    if (goFurnish) return goFurnish;
    // The bed for a hut built without one: a search for sheep can take days where there are none (seed 22, r24:
    // every day spent exploring, and the furnace never made). Sheltered already, so after the rest of her home.
    if (memory.home.builtAt && needsBed) {
      if (!input.request && !input.ownerFresh && !bedInHand && !woolColour(inv) && !sheepInReach
          && !obs.fibres?.spider && !dyeBedWool(inv, ctx)) {
        if (!justHurt && canPrepareShears(obs, memory)) {
          const iron = ironStep(inv, memory, obs.time.day, isBlocked, 'shears');
          if (iron) return iron;
        }
        const improve = fromStep('home_project', renovationStep(memory, obs, ctx), '住得久了，先把屋外收拾好', 27);
        if (improve) return improve;
        const tree = !justHurt && !isBlocked('chop_tree') && !isBlocked('pasture:wood') && trailTimber(obs, memory);
        if (tree) {
          const [x, y, z] = tree;
          return call('home_project', 'pasture:wood', { skill: 'chop_tree', args: { trail: true, x, y, z } },
            '找羊路上顺手砍一棵小树', '给家里留点木料', 27);
        }
      }
      const project = homeProject(inv, memory, ctx, null, obs);
      const go = project && atHut(project, obs, memory, isBlocked);
      if (go) return go;
    }
    if (!input.request && !needsBed) {
      const improve = fromStep('home_project', renovationStep(memory, obs, ctx), '安顿好了，给家添点新东西', 26);
      if (improve) return improve;
    }
    if (memory.home.chest && count.logs(inv) + count.planks(inv) / 4 < 16 && !isBlocked('chop_tree') && !isBlocked('stock:wood'))
      return call('home_project', 'stock:wood', { skill: 'chop_tree', args: { radius: 40 } }, '囤点木头', '家里的木头不多了', 20);
    if (nearPantry && bread > 3 && reserve < 12 && !isBlocked('pantry:store'))
      return call('store', 'pantry:store', { skill: 'chest_store', args: { x: pantry[0], y: pantry[1], z: pantry[2], items: ['minecraft:bread'], count: Math.min(12 - reserve, bread - 3) } },
        '把多余的面包存起来', '给缺粮的时候留一份', 32);
    if (grain) return call('store', grain.key, grain.call, grain.label, '给下次收成前留一份储备', 25);
    if (nearPantry && !isBlocked('store:surplus') && (inv['minecraft:cobblestone'] ?? 0) > 32)
      return call('store', 'store:surplus', { skill: 'chest_store', args: { x: pantry[0], y: pantry[1], z: pantry[2],
        items: ['minecraft:cobblestone'], count: Math.min(64, inv['minecraft:cobblestone']! - 24) } },
      '把多余的圆石存回家', '留够维修和做工具的材料', 21);
    if (nearPantry && currentMine(memory) && !isBlocked('store:rock')) {
      const rock = ['andesite', 'diorite', 'granite', 'tuff', 'cobbled_deepslate', 'dirt', 'terracotta', 'sandstone']
        .map(id => 'minecraft:' + id).filter(id => (inv[id] ?? 0) >= 32);
      if (rock.length) return call('store', 'store:rock', { skill: 'chest_store',
        args: { x: pantry[0], y: pantry[1], z: pantry[2], items: rock, count: 128 } },
      '把矿道里的石料存回家', '给食物、火把和矿石留出位置', 21);
    }
    // Commission only a verified, owner-requested build. Test once with a spare stone.
    // On later trips route real ore through the line while the workshop is available.
    const line = memory.production;
    if (line && !ticket && !batch && obs.at && !night && !obs.time.thundering && health >= 16 && food >= 15
      && (obs.freeSlots ?? 0) >= 2 && obs.task?.skill !== 'station_run' && plan?.status !== 'running' && plan?.status !== 'confirmed') {
      const spare = (inv['minecraft:cobblestone'] ?? 0) >= 4;
      const ore = (inv['minecraft:raw_iron'] ?? 0) > 0;
      if (line.smelter && (ore || (spare && !line.smelterRuns)) && count.fuel(inv) >= 1
        && distance(obs.at, line.smelter.chest) <= 32 && !isBlocked('station:smelt')) {
        const [x, y, z] = line.smelter.chest;
        return call('tools', 'station:smelt', { skill: 'station_run', args: { x, y, z, smelter: true } },
          ore ? '用自动熔炉炼铁' : '试烧一块圆石', '从顶部进料，到箱子里取成品', 43);
      }
      if (line.collector && spare && !line.collectorRuns && distance(obs.at, line.collector) <= 32 && !isBlocked('station:pass')) {
        const [x, y, z] = line.collector;
        return call('tools', 'station:pass', { skill: 'station_run', args: { x, y, z, smelter: false } },
          '试着从漏斗送一块圆石', '确认箱子真的收到了', 43);
      }
    }
    if (bed && memory.home.builtAt && memory.home.furnace && obs.at && distance(obs.at, bed) <= 40
      && health >= 16 && food >= 15 && count.meals(inv) >= 8 && obs.time.timeOfDay < HUT_BY && (obs.freeSlots ?? 36) >= 3) {
      // First make enough for a collection hopper, then the two inlets of an automatic furnace.
      const stock = (inv['minecraft:iron_ingot'] ?? 0) + 5 * (inv['minecraft:hopper'] ?? 0);
      const mine = currentMine(memory);
      const iron = ironStep(inv, memory, obs.time.day, isBlocked, stock < 5 ? 1 : 3, !mine?.last.trail.length && (obs.pickUses ?? 1) > 0);
      if (iron) return iron;
      if (!inv['minecraft:raw_iron']) {
        const shift = prepareShift(obs, memory, ctx, 15 - stock);
        if (shift && 'activity' in shift) return shift;
        if (shift && 'call' in shift && shift.call.skill !== 'place') {
          const prep = fromStep('tools', shift, '给下矿准备工具和火把', 27);
          if (prep) return prep;
        }
      }
    }
    // 8. Curiosity: the god made something nearby she has not seen yet.
    const place = memory.places.find((item, index) => !item.visited && !isBlocked(`visit:${index}`) && (!obs.at || distance(obs.at, item.at) < 240));
    if (place) {
      const index = memory.places.indexOf(place);
      return call('visit', `visit:${index}`, { skill: 'go_to', args: { x: place.at[0], y: place.at[1], z: place.at[2], reach: 8 } }, `去看看${placeName(place.kind)}`, '附近多了一个地方', 24);
    }
  }

  // 9. Nothing needs doing: stroll near home, or wait out the night.
  if (night) return call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '待着休息', bed ? '睡不着，先待一会儿' : '没有床，等天亮', 5);
  // Strolling "near home" from far away (after dying, after a long search) means walking home first.
  if (home && obs.at && distance(obs.at, home) > 48 && !isBlocked('go_home'))
    return call('go_home', 'go_home', { skill: 'go_to', args: { x: home[0], y: home[1], z: home[2], reach: 4 } }, '回家', '离家有点远', 12);
  const idle = idleAtHut(input);
  if (idle) return idle;
  const around = home ?? obs.at ?? null;
  return call('wander', 'wander', { skill: 'wander', args: around ? { x: around[0], y: around[1], z: around[2], radius: 10 } : { radius: 10 } }, '在家附近走走', '没什么急事', 10);
}

/** One daylight search a day. Only exposed ore, no blind tunnelling below her house. */
function ironStep(inv: Inventory, memory: LifeMemory, day: number, blocked: (key: string) => boolean, goal: number | 'shears' = 1, scan = true): Intention | null {
  const furnace = memory.home.furnace;
  const ore = inv['minecraft:raw_iron'] ?? 0;
  const needed = goal === 'shears' ? 2 : 5 * (goal - (inv['minecraft:hopper'] ?? 0));
  const missing = needed - (inv['minecraft:iron_ingot'] ?? 0);
  if (!furnace || missing <= 0) return null;
  if (ore && !blocked('iron:smelt')) {
    const amount = Math.min(ore, missing, Math.floor(count.fuel(inv)));
    if (amount > 0) return call('tools', 'iron:smelt', { skill: 'smelt', args: {
      x: furnace[0], y: furnace[1], z: furnace[2], items: ['minecraft:raw_iron'], count: amount,
    } }, '用家里的熔炉炼铁', goal === 'shears' ? '留两块铁做剪刀' : '攒铁做漏斗', 20);
  }
  if (!scan || ore || !has.stonePickaxe(inv) || memory.ironSearchDay === day || blocked('iron:mine')) return null;
  return call('tools', 'iron:mine', { skill: 'mine', args: {
    blocks: ['minecraft:iron_ore', 'minecraft:deepslate_iron_ore'], count: missing, radius: goal === 'shears' ? 24 : 32,
  } }, '在附近找露天铁矿', goal === 'shears' ? '羊难找，先为剪羊毛备点铁' : '给漏斗备料', 20);
}

/** Things she keeps in her chest rather than her pockets. */
const STORE_BEFORE_BED = ['minecraft:dirt', 'minecraft:rotten_flesh', 'minecraft:gunpowder', 'minecraft:spider_eye',
  'minecraft:arrow', 'minecraft:flint', 'minecraft:andesite', 'minecraft:diorite', 'minecraft:granite', 'minecraft:gravel',
  'minecraft:feather', 'minecraft:leather', 'minecraft:egg', 'minecraft:tuff', 'minecraft:deepslate',
  'minecraft:leaf_litter', 'minecraft:coarse_dirt', 'minecraft:armadillo_scute'];
export const STORE_ITEMS = [...STORE_BEFORE_BED, 'minecraft:string', 'minecraft:bone', ...dyeFlowers];

/** A mesa quarry can fill every slot before the first furnace. Keep a stack for repairs and
 * roofing, and only try a transfer that could actually free space. Sand is for windows. */
function putAway(obs: Observation, memory: LifeMemory, isBlocked: (key: string) => boolean, stationary: boolean): Intention | null {
  const { chest, builtAt, repair } = memory.home;
  if (!chest || !builtAt || repair || !obs.at || distance(obs.at, chest) > (stationary ? 3 : 32)) return null;
  const inv = obs.inventory ?? {};
  const [x, y, z] = chest;
  const limit = Math.min(128, count.terracotta(inv) - 64);
  if (limit > 0 && !isBlocked('store:clay')) {
    const clay = Object.entries(inv)
      .filter(([id, n]) => terracotta(id) && n > 0 && Math.ceil((n - limit) / 64) < Math.ceil(n / 64))
      .sort((a, b) => Math.min(b[1], limit) - Math.min(a[1], limit) || b[1] - a[1])[0];
    if (clay) return call('store', 'store:clay', { skill: 'chest_store', args: {
      x, y, z, stationary, items: [clay[0]], count: Math.min(clay[1], limit),
    } }, '把多余的陶瓦收进箱子', '留一组修屋顶，给工具和收成腾地方', 51);
  }
  if (isBlocked('store')) return null;
  const items = (shelterBed(obs, memory) ? STORE_ITEMS : STORE_BEFORE_BED).filter(id => (inv[id] ?? 0) > 0);
  return items.length ? call('store', 'store', { skill: 'chest_store', args: { x, y, z, stationary, items } },
    '把东西放进箱子', '背包快满了', 50) : null;
}

const PLACE_NAMES: Record<string, string> = {
  village: '新出现的村庄', mansion: '林地府邸', pillager_outpost: '掠夺者前哨站', ruined_portal: '废弃传送门', shipwreck: '沉船',
  desert_pyramid: '沙漠神殿', jungle_pyramid: '丛林神殿', igloo: '雪屋', swamp_hut: '女巫小屋', trail_ruins: '古迹废墟',
};
export const placeName = (kind: string): string => {
  const key = Object.keys(PLACE_NAMES).find(name => kind.includes(name));
  return key ? PLACE_NAMES[key]! : '新出现的建筑';
};

/** A chest or furnace for the spot in her hut that is still empty: make it, then put it there. */
/** Work done at the hut itself (finishing it, putting the bed or furniture in) starts with walking back to it. */
function atHut(intention: Intention, obs: Observation, memory: LifeMemory, isBlocked: (key: string) => boolean): Intention | null {
  const origin = memory.home.origin;
  const atSite = intention.call.skill === 'build_hut' && intention.call.args?.x !== undefined || intention.key.startsWith('furnish:');
  if (!atSite || !origin || !obs.at || distance(obs.at, origin) <= 24) return intention;
  if (isBlocked('go_home:hut')) return null;
  const to = memory.home.inside ?? origin;
  return call(intention.activity, 'go_home:hut', { skill: 'go_to', args: { x: to[0], y: to[1], z: to[2], reach: 4 } }, '回小屋', intention.why, intention.priority);
}

/** How often (game ticks) she looks her hut over when she is at it: a quarter of a day. */
const HUT_CHECK_TICKS = 6000;

/**
 * Her finished hut, looked over when she is there of an evening or a night, and mended where it broke (a creeper
 * blows the door wall in, and every night after she would sit in a hut open to arrows). Looking over is the hut
 * skill on the same spot: it fills whatever floor, wall or roof is missing and hangs a door again.
 */
function repairStep(inv: Inventory, memory: LifeMemory, obs: Observation, ctx: PlanContext, priority: number): Intention | null {
  const { origin, facing, builtAt, repair } = memory.home;
  if (!builtAt || !origin || !facing || underHutFloor(obs, memory) || ctx.blocked('repair_hut')) return null;
  if (repair) {
    const door = repair.need.includes('door');
    const step = nextStep(door ? 'door' : 'building', door ? 1 : repair.count, inv, ctx);
    if (step) return fromStep('home_project', step, '小屋坏了，要修', Math.min(priority, 59));
  } else if (obs.time.tick - (memory.home.checkedTick ?? -HUT_CHECK_TICKS) < HUT_CHECK_TICKS) return null;
  if (!obs.at) return null;
  if (distance(obs.at, origin) > 24) {
    if (!repair || isNight(obs) || ctx.blocked('go_home:repair')) return null;
    return call('go_home', 'go_home:repair', { skill: 'go_to', args: { x: origin[0], y: origin[1], z: origin[2], reach: 5 } },
      '带材料回家', '材料够了，回去修小屋', priority);
  }
  return call('home_project', 'repair_hut', { skill: 'build_hut', args: { x: origin[0], y: origin[1], z: origin[2], facing } },
    repair ? '修小屋' : '看看小屋有没有坏', repair ? '小屋坏了，要修' : '回家先看一眼', priority);
}

/** After a blast there may be a usable kitchen but no way to make a bed or bread.
 * Work from the pack only. The original building skill validates the shell and
 * ownership again before replacing the missing table in its proper slot. */
function replaceBench(obs: Observation, memory: LifeMemory, inv: Inventory, ctx: PlanContext): Intention | null {
  const { home } = memory, { origin, inside, facing, survey } = home;
  const bench = home.spots?.craftingTable;
  if (!origin || !inside || !facing || !bench || home.craftingTable || distance(inside, bench) > 2 || !obs.at
      || distance(inside, obs.at) >= 2 || obs.dimension !== 'minecraft:overworld' || obs.threats?.length !== 0
      || obs.sleeping || obs.afloat || obs.owner || obs.plan || obs.furnaceWork || obs.stationWork || obs.time.thundering
      || (obs.health ?? 0) < 14 || (obs.food ?? 0) < 15 || ctx.blocked('repair_hut')
      || survey && !distance(survey.site, origin) && survey.base.some(([x, y, z]) => x === 3 && y === 1 && z === 2))
    return null;
  if (inv['minecraft:crafting_table']) {
    const [x, y, z] = origin;
    return call('home_project', 'repair_hut', { skill: 'build_hut', args: { x, y, z, facing } },
      '把工作台放回屋里', '原来的位置空了', 61);
  }
  if ((obs.freeSlots ?? 0) < 1 || ctx.blocked('craft:minecraft:crafting_table')) return null;
  const next = nextStep('crafting_table', 1, inv, ctx);
  if (!next || !('call' in next) || next.call.skill !== 'craft') return null;
  const step = fromStep('home_project', next, '屋里需要工作台', 61);
  if (step) {
    step.call.args = { ...step.call.args, stationary: true };
    if (step.call.args.item === 'minecraft:crafting_table') step.label = '补做屋里的工作台';
  }
  return step;
}

function furnishStep(inv: Inventory, memory: LifeMemory, ctx: PlanContext, cooking = false): Intention | null {
  const spots = memory.home.spots;
  if (!spots || !memory.home.builtAt) return null;
  for (const item of ['chest', 'furnace'] as const) {
    if (cooking && item !== 'furnace') continue;
    const spot = spots[item];
    if (!spot || memory.home[item] || ctx.blocked(`furnish:${item}`)) continue;
    const name = item === 'chest' ? '箱子' : '熔炉';
    if ((inv[`minecraft:${item}`] ?? 0) > 0)
      return call('home_project', `furnish:${item}`, { skill: 'place', args: { items: [`minecraft:${item}`], x: spot[0], y: spot[1], z: spot[2] } }, `把${name}放进小屋`, '家里还缺东西', 22);
    const step = fromStep('home_project', nextStep(item, 1, inv, ctx), '家里还缺东西', 22);
    if (step) return step;
  }
  return null;
}

/** From mid-afternoon a roof matters more than a bed: no more searching for sheep before the hut is up. */
const HUT_BY = 9000;

/** Her first seeds need a hoe, not a stone pick. Badlands may have no exposed stone for days. */
function firstField(obs: Observation, memory: LifeMemory, ctx: PlanContext, needsFood: boolean): Intention | null {
  const { home } = memory, { time, at } = obs, inv = obs.inventory ?? {};
  const food = obs.food ?? 0, health = obs.health ?? 0;
  if (!home.builtAt || home.repair || !home.inside || !at || nearbyFood(obs) || obs.threats?.length
      || time.thundering || time.timeOfDay >= HUT_BY || obs.afloat || obs.sleeping
      || needsFood && count.rawMeat(inv) || (inv['minecraft:wheat'] ?? 0) >= 3
      || !shelterBed(obs, memory) && (count.beds(inv) || woolColour(inv))
      || obs.plan && ['running', 'confirmed'].includes(obs.plan.status)) return null;
  const range = distance(at, home.inside);
  if (shortOnDaylight(obs, range) || isDusk(obs, fear(memory, 'night'))) return null;
  const priority = needsFood ? 70 : 38;
  const patch = !ctx.blocked('seeds:revisit') && !memory.pastures?.returning && revisitSeedPatch(memory, obs);
  if (patch) {
    const [x, y, z] = patch;
    return call('farm', 'seeds:revisit', { skill: 'go_to', args: { x, y, z, reach: 2 } },
      '去上次看见草的地方', '趁白天找点麦种', priority);
  }
  if (!count.seeds(inv) || range > 130 || ctx.blocked('farm:new')) return null;
  if (has.hoe(inv)) {
    const ready = count.seeds(inv) >= 4 || time.timeOfDay >= 5400 || woolOutingOver(obs, memory)
      || obs.forage && !obs.forage.seeds && !has.stonePickaxe(inv);
    return range <= 40 && ready ? plantField(home.inside, priority) : null;
  }

  const trip = home.timberDay === time.day, stocked = hoeMaterials(inv);
  // A rabbit may only bring her back to 13–15. An early, healthy trip
  // can still secure the first hoe. Once at the tree, finish and turn back.
  const finishTrip = trip && range > 32 && food >= 11;
  const canLeave = !needsFood && (food >= 16 || health >= 18 && food >= 13);
  if (!stocked && (canLeave || finishTrip) && !memory.pastures?.returning && health >= 16
      && (obs.freeSlots ?? 0) >= 2 && time.timeOfDay < 6000 && !time.raining) {
    if ((range <= 40 || trip) && !ctx.blocked('chop_tree'))
      return call('farm', 'chop_tree', { skill: 'chop_tree', args: { radius: 40 } }, '砍点木头做锄头', '有种子了，先开田', priority);
    if (range <= 32 && !trip && !ctx.blocked('explore') && time.timeOfDay < 3600 && canLeave) {
      const yaw = ((memory.explore?.yaw ?? 0) + 137) % 360;
      return call('home_project', 'explore', { skill: 'explore', args: { yaw, distance: 96, seekTrees: true } },
        '去林边找做锄头的木材', '家附近没树，趁早上去一趟', priority);
    }
  }
  if (!ctx.tableNearby && (trip || stocked) && !memory.pastures?.returning) {
    const back = returnForTable(obs, memory, ctx, '带材料回家做锄头', priority);
    if (back) return back;
  }
  const prep = range <= 40 && farmHoeStep(inv, ctx);
  return prep && 'call' in prep && prep.call.skill === 'craft'
    ? fromStep('farm', prep, '先用手边的材料做锄头', priority) : null;
}

function plantField([x, y, z]: Pos, priority: number): Intention {
  return call('farm', 'farm:new', { skill: 'farm', args: { x, y: y - 1, z, radius: 6, till: 8, findShore: true } },
    '去家附近找地方开田', '想自己种吃的', priority);
}

/** Gather what a hut needs, then build it. */
function homeProject(inv: Inventory, memory: LifeMemory, ctx: PlanContext, site: Pos | null, obs: Observation): Intention | null {
  const late = obs.time.timeOfDay >= HUT_BY;
  const isBlocked = ctx.blocked;
  const why = '还没有自己的家';
  // A hut built before she found enough wool: make a bed, then put it in.
  if (memory.home.builtAt && (!memory.home.bed || memory.home.campBed) && memory.home.origin && memory.home.facing) {
    const step = nextStep('bed', 1, inv, ctx);
    if (step) return fromStep('home_project', step, '小屋里还没有床', 30);
    if (isBlocked('build_hut')) return null;
    const origin = memory.home.origin;
    return call('home_project', 'build_hut', { skill: 'build_hut', args: { x: origin[0], y: origin[1], z: origin[2], facing: memory.home.facing } }, '把床放进小屋', '小屋里还没有床', 45);
  }
  // An unfinished hut already has its door and bed: only blocks to finish it.
  const resuming = !site && !!memory.home.origin && !memory.home.builtAt && !!memory.home.facing;
  const estimate = memory.home.estimate;
  const measured = estimate && !site && !memory.home.builtAt && obs.at && obs.dimension === 'minecraft:overworld'
    && estimate.day === obs.time.day && estimate.tick <= obs.time.tick && obs.time.tick - estimate.tick < 6000
    && distance(estimate.site, obs.at) <= 32 && (!memory.home.origin || distance(memory.home.origin, estimate.site) === 0)
    ? estimate.blocks : undefined;
  const wants: Array<[Want, number, string]> = resuming ? [['building', measured ?? HUT_BLOCKS / 4, '攒材料把小屋盖完']]
    : [['building', measured ?? HUT_BLOCKS, '攒盖房子的材料'], ['door', 1, '做门'], ['bed', 1, '做床'], ['chest', 1, '做箱子']];
  if (!resuming && !isBlocked('home:furniture')) wants.push(['crafting_table', 1, '再做一个工作台放家里']);
  for (const [want, amount] of wants) {
    const step = nextStep(want, amount, inv, ctx);
    if (want === 'bed' && memory.home.campBed) continue;
    if (want === 'bed' && late && step && 'call' in step && step.call.skill === 'hunt') continue;
    if (step && 'blocked' in step) {
      if (want === 'chest' || want === 'crafting_table') continue; // nice to have
      // Searched far and wide, nowhere left to look for now, or the afternoon is going: build the hut now, the bed can come later.
      if (want === 'bed' && ((memory.explore?.trips ?? 0) >= 4 || late)) continue;
      const search = fromStep('home_project', step, why, 45);
      if (want === 'bed' && !search && isBlocked('explore')) continue;
      return search;
    }
    if (step) return fromStep('home_project', step, why, 45);
  }
  if (isBlocked('build_hut')) return null;
  const origin = site ?? memory.home.origin;
  const table = memory.home.temporaryTable;
  const args = {
    ...(origin && !memory.home.builtAt ? { x: origin[0], y: origin[1], z: origin[2],
      ...(resuming && memory.home.facing ? { facing: memory.home.facing } : {}) } : {}),
    ...(!site && !memory.home.builtAt && table ? { temporaryTable: { x: table[0], y: table[1], z: table[2] } } : {}),
  };
  return call('home_project', 'build_hut', { skill: 'build_hut', args }, resuming ? '把小屋盖完' : '盖房子', why, 45);
}

/**
 * The next step for the owner's request; null when it is done (the service then reports it finished); blocked when
 * she cannot do it (the service reports it failed, with why). Never "done" for something she did not do (her-life
 * e2e: a farm with no ground by water, logs she had no way to hand over, all reported "弄好了").
 */
export function requestStep(request: OwnerRequest, obs: Observation, memory: LifeMemory, now: number, ctx = planContext(obs, memory, now)): Intention | RequestBlocked | null {
  const inv: Inventory = obs.inventory ?? {};
  const why = '你让我做的';
  // Gathering or making what the request needs. A step in its back-off for now waits; it is not done.
  const plan = (step: Step | null): Intention | RequestBlocked | null => {
    if (!step) return null;
    return fromStep('request', step, why, 75) ?? { blocked: 'blocked' in step ? step.blocked : RETRY_LATER };
  };
  const want = (key: Material): Want => key;
  const id = (key: Material): string => key === 'log' ? '#minecraft:logs' : key === 'planks' ? '#minecraft:planks' : `minecraft:${key}`;
  if (request.kind !== 'scout' && obs.dimension && obs.dimension !== 'minecraft:overworld') return { blocked: 'return_first' };
  switch (request.kind) {
    case 'scout': {
      const target = request.dimension === 'the_nether' ? '下界' : request.dimension === 'the_end' ? '末地' : '主世界';
      if (request.dimension === 'overworld' && (!obs.dimension || obs.dimension === 'minecraft:overworld')) return { blocked: 'already_home' };
      if (request.dimension !== 'overworld' && ((obs.health ?? 0) < 16 || (obs.food ?? 0) < 14)) return { blocked: 'not_ready' };
      const label = obs.dimension === 'minecraft:' + request.dimension ? '探查' + target + '落脚点' : '找传送门去' + target;
      return { ...call('request', 'portal:' + request.dimension, { skill: 'portal_scout', args: { dimension: request.dimension } }, label, why, 75), finishesRequest: true };
    }
    case 'station': {
      const auto = !request.chest || request.automatic;
      const bed = memory.home.bed;
      if (auto && (!memory.home.builtAt || !bed || memory.home.campBed)) return { blocked: 'station_no_home' };
      if (auto && (obs.task?.skill === 'prospect_iron' || !obs.at)) return { blocked: RETRY_LATER };
      const hopper = inv['minecraft:hopper'] ?? 0;
      const needed = request.smelter ? 3 : 1;
      const toCraft = Math.max(0, needed - hopper);
      const needsIron = (inv['minecraft:iron_ingot'] ?? 0) < 5 * toCraft;
      // While gathering, her farm and the mine can both be further from the house
      // than the site. A previous path failure must not cancel a later, different walk.
      if (request.chest && auto && needsIron && memory.home.furnace && memory.home.craftingTable && obs.pickUses !== undefined
        && (nextPassage(currentMine(memory)) || inv['minecraft:raw_iron'])) return { blocked: RETRY_LATER };
      if (auto && bed && obs.at && distance(obs.at, bed) > 12) {
        if (distance(obs.at, bed) > 64) return { blocked: RETRY_LATER };
        if (ctx.blocked('station:home')) return { blocked: RETRY_LATER };
        const [x, y, z] = bed;
        return call('request', 'station:home', { skill: 'go_to', args: { x, y, z, reach: 3 } }, '回家准备搭装置', why, 75);
      }
      if (!request.chest) {
        const [x, y, z] = bed!;
        return call('request', 'station:site', { skill: 'station_survey', args: { x, y, z, smelter: !!request.smelter } },
          '在家附近找一块平整的空地', why, 75);
      }
      if (!obs.at || distance(obs.at, request.chest) > 32) return { blocked: 'station_out_of_range' };
      if (needsIron) {
        const step = ironStep(inv, memory, obs.time.day, ctx.blocked, needed, (obs.pickUses ?? 1) > 0);
        if (!step || !memory.home.furnace || distance(request.chest, memory.home.furnace) > 24) return { blocked: request.smelter ? 'smelter_iron' : 'station_iron' };
        return { ...step, activity: 'request', priority: 75 };
      }
      const stock = (id: string) => inv['minecraft:' + id] ?? 0;
      const chests = 1 + toCraft - stock('chest');
      const stones = request.smelter ? (stock('furnace') ? 3 : 11) : (stock('lever') ? 1 : 2);
      if (auto && stock('cobblestone') < stones && (obs.pickUses ?? 0) > 0 && !ctx.blocked('station:stone')) {
        return call('request', 'station:stone', { skill: 'mine', args: {
          blocks: ['minecraft:stone', 'minecraft:cobblestone'], count: stones - stock('cobblestone'), radius: 24,
        } }, '给装置备圆石', why, 75);
      }
      if (request.smelter && stock('cobblestone') < stones) return { blocked: 'smelter_parts' };
      // Craft searches for a nearby workbench, including one the owner just placed.
      if (chests > 0 && count.planks(inv) >= chests * 8)
        return plan({ call: { skill: 'craft', args: { item: 'minecraft:chest', count: chests } }, label: '做收集箱和漏斗用的箱子' });
      if (chests > 0) return plan(nextStep('planks', chests * 8, inv, ctx));
      if (toCraft) return plan({ call: { skill: 'craft', args: { item: 'minecraft:hopper', count: toCraft } }, label: '合成漏斗' });
      if (request.smelter) {
        if (!stock('furnace')) return plan({ call: { skill: 'craft', args: { item: 'minecraft:furnace', count: 1 } }, label: '给自动装置做熔炉' });
        const [x, y, z] = request.chest;
        return { ...call('request', 'smelter', { skill: 'auto_smelter', args: { x, y, z } }, '搭建自动熔炉', why, 75), finishesRequest: true };
      }
      if (!stock('lever') && !stock('stick')) return plan(nextStep('stick', 1, inv, ctx));
      if (stock('cobblestone') < (stock('lever') ? 1 : 2)) return { blocked: 'station_stone' };
      if (!stock('lever')) return plan({ call: { skill: 'craft', args: { item: 'minecraft:lever', count: 1 } }, label: '合成拉杆' });
      const [x, y, z] = request.chest;
      return { ...call('request', 'station', { skill: 'collection_station', args: { x, y, z } }, '搭建并测试漏斗收集箱', why, 75), finishesRequest: true };
    }
    case 'follow':
      return { ...call('request', 'follow', { skill: 'follow', args: { distance: 3, ticks: request.stay ? 20 * 60 * 10 : 20 * 20 } }, request.stay ? '跟着你、保护你' : '到你身边', why, 75), finishesRequest: !request.stay };
    case 'logs':
      return plan(nextStep('log', request.count, inv, ctx));
    case 'materials': {
      const left = request.items.slice(request.stored ?? 0);
      for (const item of left) {
        const step = nextStep(want(item.key), item.count, inv, ctx);
        if (step) return plan(step);
      }
      const next = left[0];
      if (!next) return null;
      // One material at a time, only as many as asked for (her-life e2e: asked for one log, she put in all fourteen).
      return call('request', `request:store:${next.key}`, { skill: 'chest_store', args: { x: request.chest[0], y: request.chest[1], z: request.chest[2], items: [id(next.key)], count: next.count } },
        '把材料放进箱子', why, 75);
    }
    case 'give': {
      const step = nextStep(want(request.key), request.count, inv, ctx);
      if (step) return plan(step);
      if (!obs.owner) return { blocked: 'owner_away' };
      return { ...call('request', 'request:give', { skill: 'give', args: { items: [id(request.key)], count: request.count } }, '把东西拿给你', why, 75), finishesRequest: true };
    }
    case 'home': {
      if (memory.home.bed && !memory.home.campBed && memory.home.builtAt) return null;
      const site = request.nearOwner && obs.owner ? obs.owner.at : request.anchor;
      const step = homeProject(inv, memory, ctx, site, obs);
      return step ? { ...step, activity: 'request', priority: 75, why, finishesRequest: step.call.skill === 'build_hut' } : null;
    }
    case 'farm': {
      if (request.planted) return plan(nextStep('bread', request.bread, inv, ctx));
      const centre = request.centre ?? homePoint(obs, memory) ?? obs.at ?? null;
      if (!centre) return { blocked: 'no_farm_ground' };
      if (!has.hoe(inv)) { const step = farmHoeStep(inv, ctx); if (step) return plan(step); }
      if (count.seeds(inv) < request.plots) { const step = nextStep('seeds', request.plots, inv, ctx); if (step) return plan(step); }
      return { ...call('request', 'farm', { skill: 'farm', args: { x: centre[0], y: centre[1] - 1, z: centre[2], radius: 5, till: request.plots, plantingOnly: true } }, '开田种地', why, 75), finishesRequest: request.bread === 0 };
    }
  }
}
