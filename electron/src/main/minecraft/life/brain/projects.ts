import { dyeFlowers, count, dyeBedWool, farmHoeStep, has, HUT_BLOCKS, nextStep, terracotta, woolColour } from '../items';
import type { Inventory, PlanContext, Want } from '../items';
import type { LifeMemory } from '../memory';
import { distance } from '../protocol';
import type { Observation, Pos } from '../protocol';
import { hoeMaterials, nearbyFood, revisitSeedPatch } from '../field';
import { canSearchPasture, restFromPasture, shelterBed, woolOutingOver } from '../pastures';
import type { Intention, BrainInput } from './common';
import { isNight, isDusk, underHutFloor, fear, blocked, call } from './common';
import { shortOnDaylight, fromStep, returnForTable } from './search';
import { gearStep } from './plan/gear';
export function lowerQuarry(obs: Observation, memory: LifeMemory, ctx: PlanContext, inv: Inventory): Intention | null {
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
export function shelteredCraft(obs: Observation, memory: LifeMemory, ctx: PlanContext, inv: Inventory): Intention | null {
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
  // The iron she already carries becomes the next piece at the same table, dusk or dawn.
  const step = bake || needBed ? nextStep(bake ? 'bread' : 'bed', bake ? 3 : 1, inv, ctx) : gearStep(inv, ctx);
  if (!step || !('call' in step) || step.call.skill !== 'craft') return null;
  const plan = fromStep(bake ? 'get_food' : needBed ? 'home_project' : 'tools', step, '在屋里就能做', 81);
  if (plan) plan.call.args = { ...plan.call.args, stationary: true };
  return plan;
}
/** Even a short walk can take her downhill into a blind spot. Keep one idle outing for a quiet morning.
 * Food, wool and building trips have their own rules and always come first. */
export function idleAtHut({ obs, memory, now, recentHurt }: BrainInput): Intention | null {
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
/** Stop for one visible web on a well provisioned daylight walk only. */
export function canGatherString({ obs, memory, request, ownerFresh, recentHurt, now }: BrainInput): boolean {
  const inv = obs.inventory;
  return !request && !ownerFresh && !!inv && !!obs.fibres && !obs.fibres.sheep && !obs.fibres.loose
    && !memory.pastures?.returning && !memory.home.repair && !shelterBed(obs, memory)
    && !count.beds(inv) && !woolColour(inv) && (inv['minecraft:string'] ?? 0) < 4 && has.sword(inv)
    && (obs.health ?? 0) >= 16 && (obs.food ?? 0) >= 14 && count.meals(inv) >= 8 && (obs.freeSlots ?? 0) > 0
    && !obs.afloat && !obs.time.raining && obs.time.timeOfDay < 5800 && obs.threats?.length === 0
    && (!recentHurt || now - recentHurt.at > 20_000) && !blocked(memory, now)('wool:web')
    && canSearchPasture(obs, memory);
}
/** One daylight search a day. Only exposed ore, no blind tunnelling below her house. */
export function ironStep(inv: Inventory, memory: LifeMemory, day: number, blocked: (key: string) => boolean, goal: number | 'shears' = 1, scan = true, target?: number): Intention | null {
  const furnace = memory.home.furnace;
  const ore = inv['minecraft:raw_iron'] ?? 0;
  const needed = target ?? (goal === 'shears' ? 2 : 5 * (goal - (inv['minecraft:hopper'] ?? 0)));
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
export const STORE_BEFORE_BED = ['minecraft:dirt', 'minecraft:rotten_flesh', 'minecraft:gunpowder', 'minecraft:spider_eye',
  'minecraft:arrow', 'minecraft:flint', 'minecraft:andesite', 'minecraft:diorite', 'minecraft:granite', 'minecraft:gravel',
  'minecraft:feather', 'minecraft:leather', 'minecraft:egg', 'minecraft:tuff', 'minecraft:deepslate',
  'minecraft:leaf_litter', 'minecraft:coarse_dirt', 'minecraft:armadillo_scute',
  // Gallery finds that no recipe of hers uses yet. Carried home, they would keep her from the next shift.
  'minecraft:raw_copper', 'minecraft:raw_gold', 'minecraft:redstone', 'minecraft:lapis_lazuli', 'minecraft:emerald',
  'minecraft:amethyst_shard'];
export const STORE_ITEMS = [...STORE_BEFORE_BED, 'minecraft:string', 'minecraft:bone', ...dyeFlowers];
/** A mesa quarry can fill every slot before the first furnace. Keep a stack for repairs and
 * roofing, and only try a transfer that could actually free space. Sand is for windows. */
export function putAway(obs: Observation, memory: LifeMemory, isBlocked: (key: string) => boolean, stationary: boolean): Intention | null {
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
export const PLACE_NAMES: Record<string, string> = {
  village: '新出现的村庄', mansion: '林地府邸', pillager_outpost: '掠夺者前哨站', ruined_portal: '废弃传送门', shipwreck: '沉船',
  desert_pyramid: '沙漠神殿', jungle_pyramid: '丛林神殿', igloo: '雪屋', swamp_hut: '女巫小屋', trail_ruins: '古迹废墟',
};
export const placeName = (kind: string): string => {
  const key = Object.keys(PLACE_NAMES).find(name => kind.includes(name));
  return key ? PLACE_NAMES[key]! : '新出现的建筑';
};
/** Work done at the hut itself (finishing it, putting the bed or furniture in) starts with walking back to it. */
export function atHut(intention: Intention, obs: Observation, memory: LifeMemory, isBlocked: (key: string) => boolean): Intention | null {
  const origin = memory.home.origin;
  const atSite = intention.call.skill === 'build_hut' && intention.call.args?.x !== undefined || intention.key.startsWith('furnish:');
  if (!atSite || !origin || !obs.at || distance(obs.at, origin) <= 24) return intention;
  if (isBlocked('go_home:hut')) return null;
  const to = memory.home.inside ?? origin;
  return call(intention.activity, 'go_home:hut', { skill: 'go_to', args: { x: to[0], y: to[1], z: to[2], reach: 4 } }, '回小屋', intention.why, intention.priority);
}
/** How often (game ticks) she looks her hut over when she is at it: a quarter of a day. */
export const HUT_CHECK_TICKS = 6000;
/**
 * Her finished hut, looked over when she is there of an evening or a night, and mended where it broke (a creeper
 * blows the door wall in, and every night after she would sit in a hut open to arrows). Looking over is the hut
 * skill on the same spot: it fills whatever floor, wall or roof is missing and hangs a door again.
 */
export function repairStep(inv: Inventory, memory: LifeMemory, obs: Observation, ctx: PlanContext, priority: number): Intention | null {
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
export function replaceBench(obs: Observation, memory: LifeMemory, inv: Inventory, ctx: PlanContext): Intention | null {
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
export function furnishStep(inv: Inventory, memory: LifeMemory, ctx: PlanContext, cooking = false): Intention | null {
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
export const HUT_BY = 9000;
/** Her first seeds need a hoe, not a stone pick. Badlands may have no exposed stone for days. */
export function firstField(obs: Observation, memory: LifeMemory, ctx: PlanContext, needsFood: boolean): Intention | null {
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
export function plantField([x, y, z]: Pos, priority: number): Intention {
  return call('farm', 'farm:new', { skill: 'farm', args: { x, y: y - 1, z, radius: 6, till: 8, findShore: true } },
    '去家附近找地方开田', '想自己种吃的', priority);
}
/** Use the same current survey for the recipe and for the reservation of building blocks. */
export function hutBudget(memory: LifeMemory, site: Pos | null, obs: Observation) {
  const resuming = !site && !!memory.home.origin && !memory.home.builtAt && !!memory.home.facing;
  const estimate = memory.home.estimate;
  const measured = estimate && !site && !memory.home.builtAt && obs.at && obs.dimension === 'minecraft:overworld'
    && estimate.day === obs.time.day && estimate.tick <= obs.time.tick && obs.time.tick - estimate.tick < 6000
    && distance(estimate.site, obs.at) <= 32 && (!memory.home.origin || distance(memory.home.origin, estimate.site) === 0)
    ? estimate.blocks : undefined;
  return { resuming, blocks: measured ?? (resuming ? memory.home.remaining ?? HUT_BLOCKS / 4 : HUT_BLOCKS) };
}
/** Gather what a hut needs, then build it. */
export function homeProject(inv: Inventory, memory: LifeMemory, ctx: PlanContext, site: Pos | null, obs: Observation,
  autonomous?: { chest: boolean }): Intention | null {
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
  const { resuming, blocks } = hutBudget(memory, site, obs);
  const wants: Array<[Want, number]> = resuming ? [['building', blocks]] : [['building', blocks], ['door', 1], ['bed', 1]];
  if (!resuming && autonomous?.chest !== false) wants.push(['chest', 1]);
  if (!resuming && !isBlocked('home:furniture')) wants.push(['crafting_table', 1]);
  for (const [want, amount] of wants) {
    const step = nextStep(want, amount, inv, ctx);
    const optional = want === 'chest' || want === 'crafting_table';
    if (want === 'bed' && memory.home.campBed) continue;
    if (want === 'bed' && late && step && 'call' in step && step.call.skill === 'hunt') continue;
    if (step && 'blocked' in step) {
      if (optional) continue;
      // Searched far and wide, nowhere left to look for now, or the afternoon is going: build the hut now, the bed can come later.
      if (want === 'bed' && ((memory.explore?.trips ?? 0) >= 4 || late)) continue;
      const search = fromStep('home_project', step, why, 45);
      if (want === 'bed' && !search && isBlocked('explore')) continue;
      return search;
    }
    if (step) {
      const action = fromStep('home_project', step, why, 45);
      if (action || !optional || !autonomous) return action;
    }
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
