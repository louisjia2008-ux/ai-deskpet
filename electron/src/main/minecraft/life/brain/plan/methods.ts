import { animals, recentlyBarren, untriedForWater } from '../../map-memory';
import { fieldArgs, hoeMaterials, recentGrowth, wildFoodStep } from '../../field';
import { leaveRipe } from '../../granary';
import { count, dyeBedWool, farmHoeStep, has, nextStep, RAW_MEAT, woolColour, woolShort } from '../../items';
import { currentMine, prepareShift } from '../../mining';
import { canPrepareShears, trailTimber, woolOutingOver } from '../../pastures';
import { distance, type Pos } from '../../protocol';
import { renovationStep } from '../../renovation';
import { call, type Intention } from '../common';
import type { Context } from '../context';
import { atHut, canGatherString, furnishStep, homeProject, hutBudget, HUT_BY, ironStep, lowerQuarry, placeName, plantField, repairStep } from '../projects';
import { exploreFor, fromStep, returnForTable } from '../search';
import { trip, type Method } from './estimate';
import { diamondGoal, diamondStep, emptyBucket, gearIngots, gearStep, ingots } from './gear';
import { localSupply, yard } from './husbandry';
import { surplusRock, type Need } from './ledger';
import { P } from './priors';

// Materials are outstanding recipe quantities. The step itself has already checked what can be used now.
// Keep service interruption priorities on the intentions. They do not enter the comparison.
type Offer = (action: Intention | null, missing?: Method['materials'], units?: number) => void;
export type Source = (c: Context, n: Need, offer: Offer) => void;
const xyz = ([x, y, z]: Pos) => ({ x, y, z });
const atHome = (c: Context, a: Intention | null) => a && atHut(a, c.obs, c.memory, c.isBlocked);
const boards = (c: Context) => count.planks(c.inv) + P.boards * count.logs(c.inv);

const bed: Source = (c, n, offer) => {
  const { obs, inv, ctx, memory, health, input, bedInHand } = c;
  if (!memory.home.builtAt) return;
  const ready = woolColour(inv);
  if (!bedInHand && !ready) localSupply(c, n, offer);
  const missing = bedInHand ? {} : { wool: woolShort(inv, ctx), planks: Math.max(0, P.bedBoards - boards(c)) };
  const back = ready && !bedInHand && boards(c) >= P.bedBoards && returnForTable(obs, memory, ctx, '羊毛和木头够做床了', 44);
  if (memory.home.origin && memory.home.facing) offer(back || atHome(c, homeProject(inv, memory, ctx, null, obs)), missing);
  if (bedInHand || ready) return;
  if (obs.fibres?.loose && (obs.freeSlots ?? 1) > 0)
    offer(call('home_project', 'wool:collect', { skill: 'collect', args: { radius: 8, fibres: true } }, '捡起附近的羊毛和线', n.why, 33));
  const dye = dyeBedWool(inv, ctx, obs.time.timeOfDay < HUT_BY && count.food(inv) > 0 && health >= 12);
  offer(fromStep('home_project', dye, '给小屋做一张床', 30));
  if (obs.fibres?.web && !dyeBedWool(inv, ctx) && canGatherString(input))
    offer(call('home_project', 'wool:web', { skill: 'mine', args: { bedString: true } }, '收集露天蛛网的线', n.why, 33));
};

const field: Source = (c, n, offer) => {
  const { memory, obs, inv, ctx, food, health, bed, indoors, farmPaused, movePlot } = c;
  const { home, farm } = memory, seeds = count.seeds(inv), hoe = has.hoe(inv), time = obs.time;
  if (time.timeOfDay >= HUT_BY || farmPaused) return;
  if (!farm) {
    const base = bed ?? ((count.meals(inv) < 20 || seeds) && home.builtAt && !home.repair ? home.inside : null);
    if (!base && !home.builtAt && !home.origin && !seeds && obs.forage?.seeds && obs.forage.grass && (obs.freeSlots ?? 0) > 0
        && !c.input.ownerFresh && !c.input.request && !c.justHurt && !obs.afloat && !obs.threats?.length && health >= P.health && food >= P.hunger
        && c.isBlocked('chop_tree') && c.isBlocked('hunt:food') && !c.isBlocked('mine:grass'))
      offer(fromStep('farm', nextStep('seeds', 4, inv, ctx), n.why, 28), { seeds: 4 });
    if (!base || c.isBlocked('farm:new') || obs.at && distance(obs.at, base) > P.local) return;
    const gather = !seeds || seeds < 4 && time.timeOfDay < 5400 && !woolOutingOver(obs, memory) && !c.isBlocked('mine:grass');
    if (hoe && !gather) offer(plantField(base, 28));
    else offer(fromStep('farm', hoe ? nextStep('seeds', 4, inv, ctx) : farmHoeStep(inv, ctx), n.why, 28),
      { hoe: Number(!hoe), seeds: Math.max(0, 4 - seeds) });
    return;
  }
  if (c.isBlocked('farm')) return;
  const expand = indoors && ctx.tableNearby && !hoe && hoeMaterials(inv) && seeds >= 4 && (farm.growing ?? P.rows) < P.rows;
  if (((farm.growing ?? 4) < 4 || expand) && (count.meals(inv) >= 5 || food >= 15 && health >= 16)) {
    const prep = !hoe ? farmHoeStep(inv, ctx) : seeds < 4 && !c.isBlocked('mine:grass') ? nextStep('seeds', 4, inv, ctx) : null;
    const recover = prep && 'call' in prep && fromStep('farm', prep, '给稀疏的田地补种', 32);
    if (recover) { offer(recover); return; }
  }
  if (movePlot && !(farm.terraceDay === time.day && seeds && count.meals(inv) >= 10 && health >= 18 && food >= 16
      && !time.raining && !obs.threats?.length && time.timeOfDay < 5400)) return;
  const leave = leaveRipe(memory, obs);
  offer(call('farm', 'farm', { skill: 'farm', args: { ...fieldArgs(farm.centre, inv), ...(leave && { leaveRipe: true }) } },
    leave ? '看看有没有缺苗' : '照顾田地', leave ? '存粮够了，熟麦留在田里' : n.why, 32));
};

const food: Source = (c, n, offer) => {
  const { obs, inv, ctx, memory, reserve, input, sheepInReach } = c;
  const plot = memory.farm, meals = count.meals(inv);
  localSupply(c, n, offer);
  const stocked = c.food >= 14 && c.health >= 16 && meals >= 5 && (reserve > 0 || meals >= 10)
    && plot && (plot.growing ?? 0) >= 6 && plot.lastHarvest > 0 && plot.lastHarvest <= obs.time.day
    && obs.time.day - plot.lastHarvest <= P.harvest && plot.checkedTick !== undefined && plot.checkedTick <= obs.time.tick
    && obs.time.tick - plot.checkedTick < P.day && recentGrowth(plot, obs.time.tick)
    && memory.home.inside && distance(memory.home.inside, plot.centre) <= P.shore;
  const passing = c.rangeHome > P.local && !!memory.home.inside && !count.beds(inv);
  if (!input.request && !sheepInReach && (!stocked || passing))
    offer(fromStep('get_food', wildFoodStep(memory, obs, ctx), '路上遇到可以带回家的收成', 34));
  if (stocked || count.food(inv) >= P.daily) return;
  const meal = fromStep('get_food', nextStep('food', P.daily, inv, ctx), n.why, 26);
  if (meal?.call.skill === 'hunt' && obs.time.timeOfDay >= HUT_BY)
    meal.call.args = { ...meal.call.args, radius: P.near };
  if (meal?.call.skill === 'hunt' && recentlyBarren(memory, obs) && !input.request && !input.ownerFresh
      && obs.time.timeOfDay < HUT_BY && !c.justHurt && !obs.threats?.length && !obs.afloat)
    offer(exploreFor('no_food_animals', n.why, 26, 'get_food'), {}, P.daily);
  if (!c.isBlocked('hunt:food')) offer(meal, {}, P.daily);
  // A local miss can still leave a route to a sighting outside the search.
  // Stranded before building, also try an animal still in view beyond the immediate work area.
  else if (meal?.call.skill === 'go_to' && !input.request && !input.ownerFresh && !c.isBlocked('go_to')) {
    const { target, outward } = trip(c, meal);
    const visible = target && !memory.home.builtAt && c.isBlocked('chop_tree') && !c.justHurt
      && outward > P.approach && obs.sightings?.some(s => distance(s.at, target) === 0);
    if (target && (outward > P.local || visible) && animals(memory, obs.time.tick).some(s => distance(s.at, target) === 0
        && s.tick <= obs.time.tick && obs.time.tick - s.tick < P.day))
      offer(meal, { food: P.daily }, P.daily);
  }
};

const tools: Source = (c, n, offer) => {
  const { inv, ctx, memory: { home, farm } } = c;
  if (c.isBlocked('tools')) return;
  const stone = count.cobblestone(inv);
  if (n.id === 'sword' && stone < 2) return;
  const want = n.id === 'sword' ? 'stone_sword' : n.id === 'stone' || stone >= 3 ? 'stone_pickaxe' : 'wooden_pickaxe';
  const sticks = Math.max(0, (n.id === 'sword' ? 1 : 2) - count.sticks(inv));
  const planks = (want === 'wooden_pickaxe' ? 3 : 0) + (sticks ? 2 : 0);
  const rock = want === 'stone_pickaxe' ? 3 : want === 'stone_sword' ? 2 : 0;
  // The builder can use masonry and planks immediately, but cannot place a log.
  const reserve = !home.builtAt && (c.needsBed || home.origin)
    && count.building(inv) - planks - rock < hutBudget(c.memory, null, c.obs).blocks
    || home.builtAt && !home.furnace && rock > 0 && stone >= rock && stone - rock < P.container
    || farm && farm.tendedDay < c.obs.time.day && !c.farmPaused && c.obs.time.timeOfDay < HUT_BY
    || planks > 0 && c.needsBed && !c.bedInHand && woolColour(inv) && count.planks(inv) - planks < P.bedBoards;
  offer(fromStep('tools', nextStep(want, 1, inv, ctx), n.why, n.id === 'pick' ? 40 : n.id === 'stone' ? 36 : 34),
    { cobblestone: Math.max(0, rock - stone), sticks, planks: Math.max(0, planks - boards(c)) }, reserve ? P.competing : 1);
};

const store: Source = (c, n, offer) => {
  const { grain, pantry, nearPantry, inv, bread, reserve } = c;
  if (grain) offer(call('store', grain.key, grain.call, grain.label, n.why, 25));
  if (!pantry || !nearPantry) return;
  const put = (key: string, items: string[], amount: number, label: string, why: string, priority: number) => {
    if (items.length && amount > 0)
      offer(call('store', key, { skill: 'chest_store', args: { ...xyz(pantry), items, count: amount } }, label, why, priority));
  };
  put('pantry:store', ['minecraft:bread'], Math.min(P.pantry - reserve, bread - P.daily), '把多余的面包存起来', n.why, 32);
  const rocks = inv['minecraft:cobblestone'] ?? 0;
  if (rocks > P.spoil) put('store:surplus', ['minecraft:cobblestone'], Math.min(64, rocks - 24), '把多余的圆石存回家', '留够维修和做工具的材料', 21);
  put('store:rock', surplusRock(c), 128, '把矿道里的石料存回家', '给食物、火把和矿石留出位置', 21);
};

const station: Source = ({ obs, memory, ticket, batch, plan, health, food, inv }, _n, offer) => {
  const line = memory.production, here = obs.at;
  if (!line || ticket || batch || !here || health < 16 || food < 15 || (obs.freeSlots ?? 0) < 2
      || obs.task?.skill === 'station_run' || plan?.status === 'running' || plan?.status === 'confirmed') return;
  const spare = (inv['minecraft:cobblestone'] ?? 0) >= 4, ore = !!inv['minecraft:raw_iron'];
  if (line.smelter && (ore || spare && !line.smelterRuns) && count.fuel(inv) >= 1 && distance(here, line.smelter.chest) <= 32)
    offer(call('tools', 'station:smelt', { skill: 'station_run', args: { ...xyz(line.smelter.chest), smelter: true } },
      ore ? '用自动熔炉炼铁' : '试烧一块圆石', '从顶部进料，到箱子里取成品', 43));
  if (line.collector && spare && !line.collectorRuns && distance(here, line.collector) <= 32)
    offer(call('tools', 'station:pass', { skill: 'station_run', args: { ...xyz(line.collector), smelter: false } },
      '试着从漏斗送一块圆石', '确认箱子真的收到了', 43));
};

const iron: Source = ({ inv, ctx, obs, memory, bed, health, food, isBlocked, input }, n, offer) => {
  if (!bed || !memory.home.builtAt || !memory.home.furnace || !obs.at || distance(obs.at, bed) > P.local) return;
  const goal = P.iron - n.missing < P.hopper ? 1 : 3, target = gearIngots(inv) ? ingots(inv) + n.missing : undefined;
  // Her own furnace is at home: smelting what she brought back needs no daylight or strength.
  if (inv['minecraft:raw_iron']) offer(ironStep(inv, memory, obs.time.day, isBlocked, goal, false, target));
  if (health < 16 || food < 15 || count.meals(inv) < 8 || obs.time.timeOfDay >= HUT_BY || (obs.freeSlots ?? 36) < 3) return;
  const scan = !currentMine(memory)?.last.trail.length && (obs.pickUses ?? 1) > 0;
  const surface = ironStep(inv, memory, obs.time.day, isBlocked, goal, scan, target);
  offer(surface, {}, Math.min(P.hopper, Number(surface?.call.args?.count ?? 0)));
  if (inv['minecraft:raw_iron']) return;
  const shift = prepareShift(obs, memory, ctx, n.missing, input.request || input.ownerFresh ? 'station' : 'iron');
  if (shift && 'activity' in shift) {
    const ore = Number(shift.call.args?.count ?? 0);
    offer(shift, { raw_iron: ore }, ore || P.hopper);
  } else if (shift && 'call' in shift && shift.call.skill !== 'place')
    offer(fromStep('tools', shift, n.why, 27), { torch: Math.max(0, 8 - (inv['minecraft:torch'] ?? 0)) }, P.hopper);
};

const sources: Record<Need['id'], Source> = {
  pen: yard, lure: yard, breed: yard, bedding: yard, meat: yard, expand: yard,
  bed, field, food, pick: tools, sword: tools, stone: tools, store, station, iron,
  diamond({ inv, ctx, obs, memory }, n, offer) {
    const goal = diamondGoal(inv);
    if (!goal) return;
    if (!goal.short) {
      offer(fromStep('tools', diamondStep(inv, ctx), n.why, 30) ?? returnForTable(obs, memory, ctx, '回家做钻石工具', 30));
      return;
    }
    const shift = prepareShift(obs, memory, ctx, n.missing, 'diamond');
    if (shift && 'activity' in shift) offer(shift);
    else if (shift && 'call' in shift && shift.call.skill !== 'place')
      offer(fromStep('tools', shift, n.why, 27), { torch: Math.max(0, 8 - (inv['minecraft:torch'] ?? 0)) });
  },
  gear({ inv, ctx, obs, memory, isBlocked, input, justHurt }, n, offer) {
    if (emptyBucket(inv)) {
      const wider = !input.request && !input.ownerFresh && !justHurt && !obs.threats?.length && !obs.afloat
        && (memory.blocked.fill_bucket?.count ?? 0) > 0 && (obs.food ?? 0) >= 15 && (obs.health ?? 0) >= 18;
      const args = wider ? { radius: 24, findShore: true } : { radius: 24 };
      if (isBlocked('fill_bucket')) {
        // Out and about where she has not looked yet: the house on the hill has no walkable way down
        // to the bank, a spot partway down often has. One look per place (a miss marks it dry).
        const away = memory.home.inside && obs.at && distance(obs.at, memory.home.inside) >= 16;
        if (away && wider && !isBlocked('fill_bucket:here') && untriedForWater(memory, obs))
          offer(call('tools', 'fill_bucket:here', { skill: 'fill_bucket', args }, '顺路装一桶水', n.why, 30));
        return;
      }
      offer(call('tools', 'fill_bucket', { skill: 'fill_bucket', args }, '去水边装一桶水', n.why, 30));
      return;
    }
    offer(fromStep('tools', gearStep(inv, ctx), n.why, 30) ?? returnForTable(obs, memory, ctx, '回家做装备', 30));
  },
  hut(c, _n, offer) {
    const { inv, memory, obs, ctx } = c;
    const { repair } = memory.home, { resuming, blocks } = hutBudget(memory, null, obs);
    const site = memory.home.origin;
    if (resuming && site && !repair && c.isBlocked('build_hut') && !c.isBlocked('go_home')
        && !c.input.request && count.building(inv) >= blocks && c.here && distance(c.here, site) > 6)
      offer(call('go_home', 'go_home:hut', { skill: 'go_to', args: { ...xyz(site), reach: 4 } },
        '带材料回工地', '小屋还没盖完', 45));
    const door = repair ? repair.need.includes('door') : !resuming;
    const spare = Math.min(count.planks(inv), count.building(inv) - blocks) + P.boards * count.logs(inv);
    const autonomous = c.input.request ? undefined : { chest: spare >= P.container };
    offer(repair ? repairStep(inv, memory, obs, ctx, 47) : atHome(c, homeProject(inv, memory, ctx, null, obs, autonomous)),
      { blocks: Math.max(0, (repair ? door ? 0 : repair.count : blocks) - count.building(inv)), door: Number(door && !count.doors(inv)) });
  },
  return({ evening, sheepInReach }, n, offer) {
    if (evening && !sheepInReach)
      offer(call('go_home', 'go_home', { skill: 'go_to', args: { ...xyz(evening), reach: 4 } }, '回家', n.why, 46));
  },
  bake({ inv, ctx, obs, memory, isBlocked }, n, offer) {
    if ((inv['minecraft:wheat'] ?? 0) < 3 || isBlocked('craft:minecraft:bread')) return;
    offer(returnForTable(obs, memory, ctx, '带收成回去做口粮', 33)
      ?? fromStep('farm', nextStep('bread', P.loaves, inv, ctx), n.why, 33), {}, Math.floor(inv['minecraft:wheat']! / 3));
  },
  cook({ inv, memory }, n, offer) {
    const furnace = memory.home.furnace;
    const items = Object.keys(RAW_MEAT).filter(id => inv[id]);
    if (furnace && count.fuel(inv) >= 1)
      offer(call('cook', 'smelt', { skill: 'smelt', args: { ...xyz(furnace), items, count: Math.min(P.oven, n.missing) } },
        '烤肉', n.why, 33), {}, Math.min(P.oven, Math.floor(count.fuel(inv))));
  },
  furnish(c, _n, offer) {
    const { inv, memory, ctx, obs } = c;
    if (!c.justHurt && !c.isBlocked('tools')) offer(lowerQuarry(obs, memory, ctx, inv));
    const { chest, spots } = memory.home;
    if (!chest && spots?.chest && !c.isBlocked('furnish:chest'))
      offer(atHome(c, furnishStep(inv, memory, ctx)), { planks: inv['minecraft:chest'] ? 0 : Math.max(0, P.container - boards(c)) });
    offer(atHome(c, furnishStep(inv, memory, ctx, true)),
      { cobblestone: inv['minecraft:furnace'] ? 0 : Math.max(0, P.container - count.cobblestone(inv)) });
  },
  wood({ obs, memory, justHurt, input, isBlocked }, n, offer) {
    if (isBlocked('chop_tree')) return;
    const tree = !justHurt && !input.ownerFresh && !input.request && trailTimber(obs, memory);
    if (tree) offer(call('home_project', 'pasture:wood', { skill: 'chop_tree', args: { trail: true, ...xyz(tree) } },
      '找羊路上顺手砍一棵小树', n.why, 27), {}, P.haul);
    if (tree) return;
    offer(call('home_project', 'stock:wood', { skill: 'chop_tree', args: { radius: P.local } }, '囤点木头', n.why, 20), {}, P.haul);
  },
  shears({ input, justHurt, obs, memory, inv, isBlocked }, _n, offer) {
    if (!input.request && !input.ownerFresh && !justHurt && canPrepareShears(obs, memory))
      offer(ironStep(inv, memory, obs.time.day, isBlocked, 'shears'));
  },
  renovate({ input, memory, obs, ctx, needsBed, bedInHand, inv, sheepInReach }, n, offer) {
    if (input.request || needsBed && (input.ownerFresh || bedInHand || woolColour(inv) || sheepInReach || obs.fibres?.spider || dyeBedWool(inv, ctx))) return;
    offer(fromStep('home_project', renovationStep(memory, obs, ctx), n.why, 26));
  },
  visit({ obs, memory }, n, offer) {
    memory.places.forEach(({ at, visited, kind }, i) => {
      if (!visited && (!obs.at || distance(obs.at, at) < 240))
        offer(call('visit', `visit:${i}`, { skill: 'go_to', args: { ...xyz(at), reach: 8 } }, `去看看${placeName(kind)}`, n.why, 24));
    });
  },
};

export function methods(c: Context, need: Need): Method[] {
  const result: Method[] = [];
  sources[need.id](c, need, (action, materials = {}, units = need.missing) => {
    if (!action || c.isBlocked(action.key) || result.some(m => m.action.key === action.key)) return;
    // Before the first haul, alternate a failed long leg with a local approach to the canopy.
    if (need.id === 'bed' && action.call.skill === 'explore' && woolColour(c.inv) && boards(c) < P.bedBoards)
      action.call.args = { ...action.call.args, seekTrees: true };
    const last = c.memory.blocked.explore;
    if (action.call.args?.seekTrees && !c.memory.stats.trees && !boards(c) && !c.input.request && !c.input.ownerFresh
        && c.health >= P.health && c.food >= P.hunger && c.obs.time.timeOfDay < HUT_BY
        && last && last.until > c.now - P.recent) {
      if (last.count % 2 === 1) action.call.args.distance = P.local;
      // Four quarter-turns would revisit the original heading. Break the cycle on repeated misses.
      if (last.count > 2) action.call.args.yaw = (Number(action.call.args.yaw) + P.turn) % 360;
    }
    result.push({ action, need, materials, units, trip: trip(c, action) });
  });
  return result;
}
