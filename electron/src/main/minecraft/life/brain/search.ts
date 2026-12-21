import { animals, bearing } from '../map-memory';
import { count, woolColour } from '../items';
import type { PlanContext, Step } from '../items';
import type { LifeMemory } from '../memory';
import { distance } from '../protocol';
import type { Observation, Pos } from '../protocol';
import { HEALED } from '../safety';
import { nearbyFood } from '../field';
import { canSearchPasture, lostGround, pastureBread, pastureCourse, shelterBed, woolRange } from '../pastures';
import type { Activity, Intention, BrainInput } from './common';
import { EXPLORE_RANGE, EXPLORE_RANGE_HOME, isNight, isDusk, homePoint, fear, blocked, call } from './common';
import { context } from './context';
import { idle } from './layers/idle';
import { plan } from './plan/planner';
import { canGatherString } from './projects';
import { decideNow } from './pipeline';
/** Nothing of what she needs is around here: she sets off to look further away. */
export const EXPLORABLE: Record<string, string> = { no_trees: '去远一点的地方找树', no_food_animals: '去远一点的地方找吃的', no_sheep: '去远一点的地方找羊',
  no_stone: '去远一点的地方找石头', no_grass: '去远一点的地方找草' };
export const ANIMAL_NAMES = { 'minecraft:sheep': '羊', 'minecraft:cow': '牛', 'minecraft:pig': '猪', 'minecraft:chicken': '鸡', 'minecraft:rabbit': '兔子' };
let exploring: { obs: Observation; memory: LifeMemory; now: number; at: Pos | null; base: Pos | null; health: number; settled: boolean; daylight: boolean } | null = null;
/** Minecraft yaw (0 = south, 90 = west) of the direction from one place to another. */
export const yawToward = (from: Pos, to: Pos): number => (Math.atan2(-(to[0] - from[0]), to[2] - from[2]) * 180 / Math.PI + 360) % 360;
/** Allow for both directions of the next leg. A long climb back can cost
 * more daylight than the walk to the valley floor. */
export function shortOnDaylight(obs: Observation, away: number, roundTrip = false): boolean {
  const fragile = (obs.health ?? 20) < HEALED || (obs.food ?? 20) <= 5;
  const remaining = (fragile ? 9200 : 10_900) - obs.time.timeOfDay;
  const steps = away + (roundTrip ? 128 : 0);
  return remaining <= Math.min(4000, steps * (fragile ? 18 : 13));
}
export const exploreFor = (blockedReason: string, why: string, priority: number, activity: Activity): Intention | null => {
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
  const sighting = visitSighting(obs, memory, at, base, seekingWool, range, blockedReason, why, priority, isBlocked);
  if (sighting) return sighting;
  if (isBlocked('explore')) return null;
  let yaw = memory.explore?.yaw ?? Math.floor(Math.random() * 360);
  // A trip that ended away from home is over once she has come back. Sweep a
  // different sector next time instead of retracing an empty valley every morning.
  if ((blockedReason === 'no_sheep' || blockedReason === 'no_food_animals' || blockedReason === 'no_stone') && exploring.daylight && exploring.settled
      && at && base && memory.explore?.at && distance(at, base) <= 24 && distance(memory.explore.at, base) >= 50)
    yaw = Math.round(yawToward(base, memory.explore.at) + 137) % 360;
  if (at && (!base || distance(at, base) <= range)) yaw = bearing(memory, obs.time.tick, at, yaw, blockedReason);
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
    const seekStone = !(memory.patrolGuard ?? memory.pastures?.hazards)?.some(p => p.tick <= obs.time.tick && obs.time.tick - p.tick < 48_000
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
export const huntKind = (animals: unknown): string => {
  const list = Array.isArray(animals) ? animals : [];
  return list.length === 1 && list[0] === 'minecraft:sheep' ? 'sheep' : list.length === 1 && list[0] === 'minecraft:spider' ? 'spider' : 'food';
};
export const fromStep = (activity: Activity, step: Step | null, why: string, priority: number): Intention | null => {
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
export function returnForTable(obs: Observation, memory: LifeMemory, ctx: PlanContext, why: string, priority: number): Intention | null {
  const { builtAt, repair, inside, craftingTable } = memory.home;
  if (ctx.tableNearby || !builtAt || repair || !inside || !craftingTable || distance(inside, craftingTable) > 8
      || !obs.at || distance(obs.at, inside) > EXPLORE_RANGE_HOME || ctx.blocked('go_home') || obs.time.thundering) return null;
  return call('go_home', 'go_home', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 2 } },
    '回家用工作台', why, priority);
}
/** One search context for all recipe expansions, including direct planner calls. */
export function withSearch<T>(input: BrainInput, choose: () => T): T {
  const previous = exploring;
  if (previous?.obs === input.obs && previous.memory === input.memory && previous.now === input.now) return choose();
  exploring = { obs: input.obs, memory: input.memory, now: input.now, at: input.obs.at ?? null, base: homePoint(input.obs, input.memory) ?? input.memory.explore?.base ?? null,
    health: input.obs.health ?? 20, settled: !!(input.memory.home.bed ?? input.obs.bed ?? input.memory.home.builtAt),
    daylight: !isNight(input.obs) && !isDusk(input.obs, fear(input.memory, 'night')) };
  try { return choose(); } finally { exploring = previous; }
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
  return withSearch(input, () => {
    let intention = decideNow(input);
    const { door, inside, builtAt } = input.memory.home;
    // A last guard against loops: a step that just failed is not chosen again unless it is about her safety.
    if (intention.priority < 85 && (input.memory.blocked[intention.key]?.until ?? 0) > input.now) {
      const c = context(input);
      intention = (!c.night && !input.request && !input.ownerFresh ? plan(c) : null) ?? idle(c);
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
  });
}
export function visitSighting(obs: Observation, memory: LifeMemory, at: Pos | null, base: Pos | null, seekingWool: boolean, range: number, blockedReason: string, why: string, priority: number, isBlocked: (key: string) => boolean) {
  if (at && (blockedReason === 'no_sheep' || blockedReason === 'no_food_animals')) {
    const visible = obs.sightings?.filter(s => blockedReason !== 'no_sheep' || s.type === 'minecraft:sheep');
    const leads = memory.map && visible?.length
      ? visible.map(s => ({ ...s, tick: obs.time.tick, weight: 1 })) : animals(memory, obs.time.tick);
    let nearest: typeof leads[number] | undefined;
    let nearestDistance = Infinity;
    for (const sighting of leads) {
      if (blockedReason === 'no_sheep' && sighting.type !== 'minecraft:sheep') continue;
      if (!memory.map && seekingWool && (sighting.tick > obs.time.tick || obs.time.tick - sighting.tick > 48_000)) continue;
      // Old saves can remember animals deep under the hill (a chicken
      // 44 blocks below her on seed 346148959). Keep a climbable return.
      const drop = at[1] - sighting.at[1];
      if (drop > 12 && drop * 2 > Math.hypot(at[0] - sighting.at[0], at[2] - sighting.at[2])) continue;
      if (isBlocked(`goto:sighting:${sighting.type}`) || (base && distance(base, sighting.at) > range)) continue;
      const away = distance(at, sighting.at);
      if (seekingWool && !obs.fibres?.sheep && away <= 16) continue;
      if ((away <= 200 || seekingWool) && away / sighting.weight < nearestDistance / (nearest?.weight ?? 1)) { nearest = sighting; nearestDistance = away; }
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
  return null;
}
