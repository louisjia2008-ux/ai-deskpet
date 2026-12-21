import type { LifeMemory } from './memory';
import type { Observation, Outcome, Pos, SkillCall } from './protocol';
import { distance, posSchema } from './protocol';
import { count, dyeBedWool, has, logWood, nextStep, planksWood, woolColour } from './items';
import type { Inventory, PlanContext, Step } from './items';

type Field = NonNullable<LifeMemory['farm']>;
const MAX_IDLE_TICKS = 72_000;

/** A cancelled walk never produces a field receipt. Without this memory she
 * ran the same few metres eighty times in a day, using up her last food. */
export function noteFieldRetreat(field: Field, { tick, day }: Observation['time']): void {
  const last = field.retreat;
  const count = last && last.day === day && last.tick <= tick ? Math.min(3, last.count + 1) : 1;
  field.retreat = { tick, day, count };
}

export function fieldTripPaused(field: LifeMemory['farm'], { tick, day }: Observation['time']): boolean {
  const last = field?.retreat;
  if (!last || day !== last.day || tick < last.tick) return false;
  return last.count >= 3 || tick - last.tick < (last.count === 1 ? 1200 : 3600);
}

// Use existing materials after the morning farm visit. Never start a logging trip to make a bin.
export function compostStep(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null {
  const { farm, home } = memory, { at, time } = obs, inv = obs.inventory ?? {};
  const seeds = inv['minecraft:wheat_seeds'] ?? 0;
  if (!at || !farm?.growing || !home.builtAt || home.repair || !home.inside
      || time.timeOfDay < 500 || time.timeOfDay >= 8000 || time.thundering || time.raining || obs.afloat
      || obs.sleeping || obs.owner || obs.plan || obs.dimension !== 'minecraft:overworld' || obs.threats?.length
      || (obs.health ?? 0) < 14 || (obs.freeSlots ?? 2) < 2 || ctx.blocked('compost')
      || farm.compostDay === time.day || farm.tendedDay !== time.day || farm.checkedTick === undefined
      || time.tick < farm.checkedTick || time.tick - farm.checkedTick > 3000 || distance(home.inside, farm.centre) > 56
      || inv['minecraft:bone'] || count.beds(inv) || woolColour(inv)) return null;
  const mixed = (!home.bed || home.campBed) && count.wool(inv) >= 3 && !dyeBedWool(inv, ctx);
  const trimmings = seeds < 48;
  const spare = trimmings ? Object.entries(inv).reduce((sum, [id, n]) =>
    sum + (id.endsWith('_sapling') ? Math.max(0, n - 4) : 0), inv['minecraft:leaf_litter'] ?? 0) : seeds - 16;
  // A pre-husbandry body would ignore the option and could spend wheat seeds instead.
  if (trimmings && (!obs.penCapacity || !mixed || count.food(inv) < 3 || spare < (farm.bin ? 1 : 7))) return null;
  const short = !count.food(inv) && !count.rawMeat(inv) && (inv['minecraft:wheat'] ?? 0) < 3;
  if ((!mixed && !short && seeds < 96) || (inv['minecraft:bone_meal'] ?? 0) >= (mixed ? 3 : 1)) return null;
  const [x, y, z] = farm.centre;
  if (farm.bin || inv['minecraft:composter']) {
    if (distance(at, farm.centre) > 9) return null;
    const bin = farm.bin && { x: farm.bin[0], y: farm.bin[1], z: farm.bin[2] };
    return { call: { skill: 'compost', args: { x, y, z, ...(bin ? { bin } : {}), ...(trimmings && { trimmings }),
      budget: bin ? Math.min(40, spare) : 0 } },
      label: !bin ? '在麦田边放堆肥桶' : trimmings ? '用落叶和多余树苗堆肥染羊毛' : '用余下的麦种堆肥' };
  }
  return makeBin(obs, memory, ctx, false);
}

/** A screened cave allows a short, supervised round trip, never a general departure. */
function gardenWindow(memory: LifeMemory, obs: Observation, knownPlot = false): boolean {
  const { home } = memory, { time, at, inventory: inv } = obs;
  if (!inv || !at || !home.inside || !home.builtAt || home.repair || obs.forage?.berries
      || memory.grassDay === time.day || distance(home.inside, at) >= 2 || time.raining || time.thundering || time.timeOfDay < 900
      || time.timeOfDay > 5500 || obs.afloat || obs.sleeping || obs.plan || obs.owner || obs.stationWork || obs.furnaceWork
      || obs.dimension !== 'minecraft:overworld' || (obs.freeSlots ?? 0) < 3 || !has.hoe(inv)
      || count.food(inv) || count.rawMeat(inv) || (inv['minecraft:wheat'] ?? 0) >= 3 || inv['minecraft:hay_block']
      || memory.pantry?.bread || nearbyFood(obs) || !obs.threats) return false;
  return obs.threats.every(mob => {
    if (!mob.hidden || mob.targeting || !mob.at || mob.distance < 10) return false;
    const drop = at[1] - mob.at[1];
    if (mob.type === 'minecraft:creeper')
      return knownPlot && (obs.food ?? 20) <= 6 && mob.ledgeBelow === true && drop >= 10;
    return mob.terrainScreen && drop >= 8 && ['minecraft:zombie', 'minecraft:skeleton'].includes(mob.type);
  });
}

/** The old field may be at the bottom of a cliff. Only the replacement plot or a known
 * nearby crop is eligible. The body screens every step and walks all the way back. */
export function gardenField(memory: LifeMemory, obs: Observation, ctx: PlanContext) {
  const { farm, home: { inside } } = memory, { inventory: inv, time } = obs;
  if (!farm || !inside || !inv || !obs.threats?.length || (obs.health ?? 20) >= 12
      || !gardenWindow(memory, obs, !!farm.growing) || fieldTripPaused(farm, time) || ctx.blocked('farm')
      || farm.tendedDay >= time.day || farm.checkedTick === undefined || farm.checkedTick > time.tick
      || farm.guardedTick !== undefined && time.tick - farm.guardedTick < 200) return null;
  const [x, y, z] = inside, returnHome = { x, y, z };
  if (exhaustedSlope(memory, time.tick) && canPlantNow(inv, obs) && farm.terraceDay !== time.day && !ctx.blocked('farm:terrace'))
    return { key: 'farm:terrace', args: { x, y: y - 1, z, till: 8, localPlot: true, returnHome }, label: '在屋旁安全的高地重新播种' };
  if (!farm.growing || Math.abs(farm.centre[1] - (y - 1)) > 2 || distance(farm.centre, [x, y - 1, z]) > 18) return null;
  return { key: 'farm', args: { ...fieldArgs(farm.centre, inv, true), returnHome }, label: '查看屋旁的麦田再回家' };
}

/** On wooded mesas the last wheat can drop no seed. Gather nearby grass
 * before spending loose leaves on bare turf, only with no faster food source. */
export function leafStep(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null {
  const { home, farm } = memory, { time, forage, inventory: inv } = obs;
  const patch = forage?.seeds ? forage.grass : forage?.turf;
  if (!inv || !home.inside || !forage || !patch || !gardenWindow(memory, obs) || count.seeds(inv)
      || distance(home.inside, patch) >= 19 || Math.abs(home.inside[1] - patch[1]) > (forage.seeds ? 2 : 3)
      || ctx.blocked(forage.seeds || inv['minecraft:bone_meal'] || inv['minecraft:bone']
        ? 'gather_seeds' : 'compost:leaves')
      || farm && (farm.growing !== 0 || farm.checkedTick === undefined || farm.checkedTick > time.tick))
    return null;
  const [x, y, z] = home.inside, [tx, ty, tz] = patch;
  if (forage.seeds) return { call: { skill: 'gather_seeds', args: { x, y, z, plant: { x: tx, y: ty, z: tz } } },
    label: '去附近的草丛收麦种再回家' };
  // An interrupted trip may have already produced fertilizer. Recover from
  // the inventory even if the bin and the leaves are no longer in sight.
  if (inv['minecraft:bone_meal']) return { call: { skill: 'gather_seeds', args: { x, y, z, turf: { x: tx, y: ty, z: tz } } },
    label: '带上现成的骨粉，催草收麦种再回家' };
  if (inv['minecraft:bone'] && !ctx.blocked('craft:minecraft:bone_meal'))
    return { call: { skill: 'craft', args: { item: 'minecraft:bone_meal', count: 3, stationary: true } }, label: '把捡到的骨头做成骨粉' };
  if (!forage.reusableBin && (inv['minecraft:leaf_litter'] ?? 0) < 7) return null;
  if (!forage.reusableBin && !inv['minecraft:composter']) return makeBin(obs, memory, ctx, true);
  return { call: { skill: 'compost', args: { x, y, z, turf: { x: tx, y: ty, z: tz },
    budget: Math.min(40, inv['minecraft:leaf_litter'] ?? 0) } }, label: '用落叶做骨粉，催草找麦种' };
}

function makeBin(obs: Observation, memory: LifeMemory, ctx: PlanContext, stationary: boolean): Step | null {
  const { home } = memory, { at, inventory: inv } = obs;
  if (!at || !inv) return null;
  const slabs = count.woodenSlabs(inv);
  const boards = Math.ceil(Math.max(0, 7 - slabs) / 6) * 3;
  if (!ctx.tableNearby || !home.craftingTable || distance(home.craftingTable, at) > (stationary ? 3 : 12)
      || count.planks(inv) + count.logs(inv) * 4 < 11 + boards || ctx.blocked('craft:minecraft:composter')) return null;
  const craft = (item: string, amount: number, label: string): Step | null => ctx.blocked('craft:' + item) ? null
    : { call: { skill: 'craft', args: { item, count: amount, ...(stationary && { stationary }) } }, label };
  if (slabs >= 7) return craft('minecraft:composter', 1, '给麦田做堆肥桶');
  const wood = planksWood(inv, 3);
  if (wood) return craft('minecraft:' + wood + '_slab', 7 - slabs, '用木板做堆肥桶的半砖');
  const logs = logWood(inv);
  return logs ? craft('minecraft:' + logs + '_planks', slabs ? 4 : 8, '用余木做木板') : null;
}

/** Never adopt a nearby village composter or apply a late result to another field. */
export function recordCompost(field: Field, call: SkillCall, result: Outcome, time: Observation['time']): void {
  const { args } = call;
  if (call.skill !== 'compost' || !args || args.x !== field.centre[0] || args.y !== field.centre[1] || args.z !== field.centre[2]) return;
  const at = posSchema.safeParse(result.facts?.at);
  if (!field.bin && !args.bin && args.budget === 0 && result.ok && result.progress && result.facts?.installed === true
      && at.success && distance(at.data, field.centre) <= 7 && distance(at.data, field.centre) >= 3) {
    field.bin = at.data;
    return;
  }
  // A cancelled cycle may already have used seeds. Do not repeat its budget today.
  field.compostDay = time.day;
  if (!field.bin || !args.bin || !result.ok || !result.progress || !at.success
      || distance(field.bin, at.data) !== 0 || result.facts?.boneMeal !== 1) return;
  const bin = args.bin as Record<string, unknown>;
  if (bin.x === field.bin[0] && bin.y === field.bin[1] && bin.z === field.bin[2]) field.compostTick = time.tick;
}

/** A survey is valid only for the farm she actually tended, never for the owner's requested rows. */
export function recordFieldSurvey(field: Field, facts: Record<string, unknown>, tick: number): void {
  delete field.guardedTick;
  delete field.compostTick;
  const plants = facts.growing, age = facts.cropAge;
  if (typeof plants !== 'number' || !Number.isInteger(plants) || plants < 0 || plants > 128) return;
  field.growing = plants;
  if (facts.skipped) {
    // A remaining mature plant might be behind a wall. Do not keep waiting on it.
    delete field.checkedTick;
    return;
  }
  delete field.retreat;
  field.checkedTick = tick;
  if (!plants || typeof age !== 'number' || !Number.isInteger(age) || age < 0 || age > plants * 7) {
    delete field.growth;
    return;
  }
  const last = field.growth;
  const advanced = !last || tick < last.advancedAt || age > last.age || Number(facts.harvested) > 0 || Number(facts.sown) > 0;
  field.growth = { age, advancedAt: advanced ? tick : last.advancedAt };
}

export function recentGrowth(field: Field, tick: number): boolean {
  return !!field.growth && field.growth.advancedAt <= tick && tick - field.growth.advancedAt < MAX_IDLE_TICKS;
}

export function exhaustedSlope({ home, farm }: LifeMemory, tick: number): boolean {
  return !!home.builtAt && !!home.inside && !home.repair && farm?.growing === 0 && farm.checkedTick !== undefined
    && farm.checkedTick <= tick && Math.abs(home.inside[1] - 1 - farm.centre[1]) > 8;
}

/** A failed search or freshly tilled dirt cannot replace the last known plot. */
export function recordTerrace(memory: LifeMemory, call: SkillCall, facts: Record<string, unknown>, { tick, day }: Observation['time']): void {
  const { args } = call, inside = memory.home.inside, at = posSchema.safeParse(facts.firstSown);
  const { sown, growing } = facts;
  if (!exhaustedSlope(memory, tick) || memory.farm?.terraceDay !== day || !inside || call.skill !== 'farm' || !args?.localPlot
      || args.x !== inside[0] || args.y !== inside[1] - 1 || args.z !== inside[2] || args.till !== 8
      || !at.success || distance(at.data, [args.x, args.y, args.z]) > 18 || Math.abs(at.data[1] - args.y) > 3
      || typeof sown !== 'number' || !Number.isInteger(sown) || sown < 1 || sown > 8
      || typeof growing !== 'number' || !Number.isInteger(growing) || growing < 1 || growing > 128) return;
  memory.farm = { centre: at.data, tendedDay: day, lastHarvest: 0 };
  recordFieldSurvey(memory.farm, facts, tick);
}

/** Go back while the field is still loaded and there is time to spare, not after the last hunger point. */
export function canRelyOnField(field: Field, obs: Observation, inside: Pos): boolean {
  if (!obs.at || !field.growing || field.checkedTick === undefined || field.checkedTick > obs.time.tick
      || obs.time.tick - field.checkedTick >= 24_000 || distance(inside, field.centre) > 56 || distance(inside, obs.at) > 56) return false;
  if (field.growth && !recentGrowth(field, obs.time.tick)) return false;
  const recentYield = field.lastHarvest > 0 && field.lastHarvest <= obs.time.day && obs.time.day - field.lastHarvest <= 2;
  return (obs.food ?? 20) <= 8 || ((obs.health ?? 20) < 14 && recentYield)
    || (recentGrowth(field, obs.time.tick) && ((obs.food ?? 20) <= 12 || (obs.health ?? 20) < 14));
}

export function fieldArgs(centre: Pos, inv: Inventory, hungry = false) {
  return { x: centre[0], y: centre[1], z: centre[2], radius: 4, till: has.hoe(inv) ? 4 : 0,
    ...(hungry && inv['minecraft:bone_meal'] ? { fertilize: true } : {}) };
}

export function nearbyFood(obs: Observation): boolean {
  const here = obs.at;
  return !!here && !!obs.sightings?.some(s => distance(here, s.at) <= 32 && Math.abs(here[1] - s.at[1]) <= 8);
}

/** Pulling all the wild grass sometimes yields no seed. A bone dropped nearby
 * can give her another chance without extending a trip or spending her last dye. */
export function regrowStep(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null {
  const { home } = memory, { at, time, forage, inventory: inv } = obs;
  if (!home.builtAt || home.repair || !home.inside || memory.farm || memory.grassDay === time.day || memory.pastures?.returning
      || !at || !inv || !forage?.turf || forage.seeds || forage.berries || distance(at, forage.turf) > 18
      || distance(home.inside, at) > 112 || Math.abs(at[1] - forage.turf[1]) > 3
      || obs.dimension !== 'minecraft:overworld' || obs.threats?.length !== 0 || nearbyFood(obs) || obs.fibres?.sheep
      || obs.plan || obs.owner || obs.afloat || obs.sleeping || time.thundering || time.raining || time.timeOfDay < 600
      || time.timeOfDay > 6400 || (obs.health ?? 0) < 14 || (obs.food ?? 0) < 10 || (obs.freeSlots ?? 0) < 2
      || ctx.blocked('grow_grass') || count.seeds(inv) || !has.hoe(inv) && !hoeMaterials(inv)
      || (inv['minecraft:wheat'] ?? 0) >= 3) return null;
  const needWool = !home.bed || home.campBed;
  if (needWool && (count.beds(inv) || count.wool(inv) >= 3)) return null;
  const keepDye = needWool && count.wool(inv) > 0;
  if ((inv['minecraft:bone_meal'] ?? 0) > (keepDye ? 2 : 0)) {
    const [x, y, z] = forage.turf;
    return { call: { skill: 'grow_grass', args: { x, y, z } }, label: '用一份骨粉催草找麦种' };
  }
  if ((inv['minecraft:bone'] ?? 0) > (keepDye ? 1 : 0) && !ctx.blocked('craft:minecraft:bone_meal'))
    return { call: { skill: 'craft', args: { item: 'minecraft:bone_meal', count: 3, stationary: true } }, label: '把捡到的骨头做成骨粉' };
  return null;
}

export function canPlantNow(inv: Inventory, obs: Observation): boolean {
  return has.hoe(inv) && count.seeds(inv) > 0 && obs.time.timeOfDay < 9000;
}

export function hoeMaterials(inv: Inventory): boolean {
  return count.logs(inv) > 0 || count.planks(inv) >= 4
    || count.sticks(inv) >= 2 && (count.planks(inv) >= 2 || count.cobblestone(inv) >= 2);
}

const PATCH_LIFETIME = 3 * 24_000;

/** A patch is where she actually stood when she saw wild grass or ferns. The
 * location guides a later visit. It never counts as seed stock or as a farm. */
export function noteSeedPatch(memory: LifeMemory, obs: Observation): void {
  const base = memory.home.inside, here = obs.at, last = memory.seedPatch;
  if (!here || !base || !memory.home.builtAt || memory.farm?.growing || !obs.forage?.seeds || obs.afloat
      || count.seeds(obs.inventory ?? {}) || obs.dimension && obs.dimension !== 'minecraft:overworld') return;
  const away = distance(here, base);
  if (away < 24 || away > 160) return;
  const recent = last && last.tick <= obs.time.tick && obs.time.tick - last.tick < PATCH_LIFETIME;
  if (recent && distance(last.at, base) <= away + 16
      && (last.triedDay === undefined || distance(last.at, here) <= 36)) return;
  memory.seedPatch = { at: here, tick: obs.time.tick,
    ...(recent && last.triedDay === obs.time.day ? { triedDay: obs.time.day } : {}) };
}

export function revisitSeedPatch(memory: LifeMemory, obs: Observation): Pos | null {
  const saved = memory.seedPatch, inv = obs.inventory ?? {}, { home } = memory;
  if (!saved || !obs.at || !home.inside || !home.builtAt || home.repair || memory.farm?.growing
      || obs.time.tick < saved.tick || obs.time.tick - saved.tick >= PATCH_LIFETIME || saved.triedDay === obs.time.day
      || obs.time.timeOfDay < 500 || obs.time.timeOfDay > 4500 || obs.time.thundering || obs.afloat || obs.sleeping
      || obs.threats?.length || obs.forage?.seeds || obs.forage?.berries || (obs.freeSlots ?? 0) < 1
      || nearbyFood(obs) || count.seeds(inv) || (obs.health ?? 0) < 14 || (obs.food ?? 0) < 10
      || distance(home.inside, obs.at) > 32 || distance(obs.at, saved.at) < 20 || distance(home.inside, saved.at) > 160) return null;
  return saved.at;
}

/** Pick ripe fruit or gather the first seed while passing a wild patch.
 * Looking only in the forty blocks around the hut misses the next valley. */
export function wildFoodStep(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null {
  const { at, time, forage } = obs, { home, farm } = memory;
  const inv = obs.inventory ?? {}, health = obs.health ?? 0, food = obs.food ?? 0;
  if (!at || !home.builtAt || !home.inside || home.repair || obs.afloat || obs.sleeping
      || obs.threats?.length || time.thundering || time.timeOfDay < 500 || time.timeOfDay > 8500
      || obs.plan && ['running', 'confirmed'].includes(obs.plan.status)) return null;
  if (forage?.berries && (obs.freeSlots ?? 0) > 0 && count.food(inv) < 3 && !ctx.blocked('forage')
      && distance(at, forage.berries) <= (health < 8 ? 5 : 20)) {
    const [x, y, z] = forage.berries;
    return { call: { skill: 'forage', args: { x, y, z } }, label: '摘点成熟的甜浆果' };
  }
  if (farm?.growing || nearbyFood(obs) || (obs.sightings ?? []).some(s => s.type === 'minecraft:sheep')) return null;
  const away = distance(at, home.inside);
  if (away > 40 && away <= 160 && count.seeds(inv) && (has.hoe(inv) || hoeMaterials(inv))
      && !ctx.blocked('go_to') && !ctx.blocked('go_home')) {
    const [x, y, z] = home.inside;
    return { call: { skill: 'go_to', args: { x, y, z, reach: 0 } }, label: '带种子回家开田' };
  }
  if (!forage?.seeds || (obs.freeSlots ?? 0) < 1 || count.seeds(inv) > 0 || away > 192 || health < 10 || food < 8
      || ctx.blocked('mine:grass')) return null;
  return nextStep('seeds', 4, inv, ctx);
}
