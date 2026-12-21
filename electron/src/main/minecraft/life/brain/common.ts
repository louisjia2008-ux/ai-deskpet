import { count, nextStep } from '../items';
import type { Inventory, PlanContext } from '../items';
import type { LifeMemory } from '../memory';
import { distance } from '../protocol';
import type { Observation, Pos, SkillCall } from '../protocol';
import { belowCover } from '../safety';
import type { RecentHurt } from '../safety';
import type { EstimateHook } from './plan/estimate';
import { fieldTripPaused } from '../field';
import { shelterBed, woolOutingOver } from '../pastures';
import { fromStep } from './search';
import { HUT_BY } from './projects';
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
  estimateWith?: EstimateHook;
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
export function blocksExit(memory: LifeMemory, at: Pos): boolean {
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
export function rearExit(input: BrainInput, watch: DoorWatch, inv: Inventory, ctx: PlanContext): Intention | null {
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
export const DUSK = 11_300;
export const MINUTE = 60_000;
/** How far from her base she wanders looking for things before turning back; nearer once she has a home to get back to by dark. */
export const EXPLORE_RANGE = 256;
export const EXPLORE_RANGE_HOME = 160;
export const isNight = (obs: Observation): boolean => obs.time.timeOfDay >= NIGHT_START && obs.time.timeOfDay < NIGHT_END;
export const isDusk = (obs: Observation, fearOfNight: number): boolean => obs.time.timeOfDay >= DUSK - fearOfNight * 1500 && obs.time.timeOfDay < NIGHT_START;
export function homePoint(obs: Observation, memory: LifeMemory): Pos | null {
  if (obs.dimension && obs.dimension !== 'minecraft:overworld') return null;
  return shelterBed(obs, memory) ?? memory.home.origin ?? memory.home.inside ?? null;
}
export function underHutFloor(obs: Observation, { home }: LifeMemory): boolean {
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
export const fear = (memory: LifeMemory, cause: string): number => Math.max(0, Math.min(1, memory.fears[cause] ?? 0));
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
export function blocked(memory: LifeMemory, now: number): (key: string) => boolean {
  return key => (memory.blocked[key]?.until ?? 0) > now;
}
/** Match the vertical search window used by Craft, including in steep terrain. */
export function tableInRange(here: Pos, table?: Pos | null): boolean {
  return !!table && Math.abs(here[1] - table[1]) <= 8 && distance(here, table) <= 22;
}
export function planContext(obs: Observation, memory: LifeMemory, now: number): PlanContext {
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
export const call = (activity: Activity, key: string, skill: SkillCall, label: string, why: string, priority: number): Intention =>
  ({ activity, key, call: skill, label, why, priority });
