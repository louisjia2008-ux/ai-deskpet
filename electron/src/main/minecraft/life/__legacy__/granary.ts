import { count, logWood, nextStep, planksWood, wooden } from './items';
import type { Inventory, PlanContext, Step } from './items';
import type { LifeMemory } from '../memory';
import { distance, posSchema } from '../protocol';
import type { Observation, Outcome, Pos, SkillCall } from '../protocol';

type Project = NonNullable<LifeMemory['home']['renovation']>;
const fence = new RegExp('^' + wooden + '_fence$', 'u');
const windowPart = (id: string) => id === 'glass' || fence.test(id);

/** A Phase 5 label by itself gives no permission to open a container.
 * Match the four surveyed parts to HomeDesign.granary and the original deck. */
export function granaryPosition({ home }: LifeMemory): Pos | undefined {
  const { origin, facing, renovation: work, survey } = home;
  if (!origin || !facing || !work || !survey?.base.length || work.stage !== 5 || work.state !== 'complete'
      || distance(origin, work.site) || distance(origin, survey.site) || work.span < 2 || !work.wing
      || work.deck?.wing !== work.wing || work.deck.span !== work.span) return;
  const parts = survey.additions.filter(([, , , phase]) => phase === 5);
  const wing = work.wing, edge = wing === 'left' ? -work.span : 4 + work.span;
  const part = (along: number, height: number) => parts.find(([x, y, z]) =>
    y === height && x === (wing === 'back' ? along : edge) && z === (wing === 'back' ? edge : along))?.[4] ?? '';
  const sill = part(2, 2);
  if (parts.length !== 4 || part(1, 2) !== 'barrel' || !windowPart(part(1, 3)) || !windowPart(part(2, 3))
      || !(work.style === 'gable' ? /_(?:wood|log|stem|hyphae)$/u.test(sill) : windowPart(sill))) return;
  const [dx, dz] = ({ north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const)[facing];
  const side = (wing === 'back' ? 1 : edge) - 2, back = wing === 'back' ? edge : 1;
  return [origin[0] - dz * side - dx * back, origin[1] + 2, origin[2] + dx * side - dz * back];
}

export function grainStock(memory: LifeMemory) {
  const at = granaryPosition(memory);
  return at && memory.granary && !distance(at, memory.granary.at) ? memory.granary : undefined;
}

function breadChest({ home, pantry }: LifeMemory) {
  return home.builtAt && home.chest && home.inside && distance(home.chest, home.inside) <= 3
    && pantry && !distance(home.chest, pantry.at) ? home.chest : undefined;
}

/** No trip to a barrel while injured. Both the last stock count and the
 * server's stationary transfer must refer to this hut's own single chest. */
export function shelteredGrain(memory: LifeMemory, obs: Observation, blocked: PlanContext['blocked']):
  { key: string; label: string; call: SkillCall } | null {
  const { home, grainChest, pantry } = memory, inv = obs.inventory ?? {};
  if (!obs.at || !home.inside || !home.builtAt || home.repair || home.campBed || distance(obs.at, home.inside) >= 2
      || obs.dimension && obs.dimension !== 'minecraft:overworld' || obs.owner || obs.plan || obs.afloat || obs.sleeping
      || obs.stationWork || obs.furnaceWork || (obs.freeSlots ?? 0) < 1 || count.food(inv) || count.rawMeat(inv)
      || obs.threats?.some(mob => !mob.hidden) || !home.craftingTable || distance(obs.at, home.craftingTable) > 3) return null;
  const wheat = inv['minecraft:wheat'] ?? 0;
  const chest = breadChest(memory);
  if (wheat >= 3 || chest && pantry?.bread && !blocked('pantry:take')) return null;
  if (inv['minecraft:hay_block'] && !blocked('craft:minecraft:wheat')) {
    return { key: 'craft:minecraft:wheat', label: '在屋里拆一捆干草做面包',
      call: { skill: 'craft', args: { item: 'minecraft:wheat', count: 9, stationary: true } } };
  }
  if (!chest || !grainChest || grainChest.checkedTick > obs.time.tick
      || distance(chest, grainChest.at) || distance(obs.at, chest) > 3) return null;
  const bake = grainChest.wheat + wheat >= 3;
  if (!bake && (!grainChest.seeds || count.seeds(inv) || memory.farm?.growing !== 0
      || obs.threats?.length !== 0 || obs.time.thundering || obs.time.raining
      || obs.time.timeOfDay < 500 || obs.time.timeOfDay >= 8500)) return null;
  const key = bake ? 'granary:take:wheat' : 'granary:take:seeds';
  if (blocked(key)) return null;
  const [x, y, z] = chest;
  return { key, label: bake ? '取出手边的小麦烤面包' : '从箱里取麦种补上空田',
    call: { skill: 'chest_take', args: { x, y, z, grainChest: true, stationary: true,
      items: [bake ? 'minecraft:wheat' : 'minecraft:wheat_seeds'],
      count: bake ? Math.min(6 - wheat, grainChest.wheat) : Math.min(8, grainChest.seeds) } } };
}

/** At most one output stack. Leave enough loose grain for twelve loaves,
 * and use the reverse recipe in her pocket when the loose grain is gone. */
export function baleStep(memory: LifeMemory, obs: Observation): Step | null {
  const inv = obs.inventory ?? {}, wheat = inv['minecraft:wheat'] ?? 0;
  const { home } = memory;
  if (!obs.at || !home.builtAt || !home.inside || distance(obs.at, home.inside) > 4 || home.repair
      || obs.dimension && obs.dimension !== 'minecraft:overworld' || (obs.freeSlots ?? 0) < 1
      || obs.threats?.length || obs.afloat || obs.sleeping || obs.stationWork || obs.furnaceWork
      || obs.plan && ['running', 'confirmed'].includes(obs.plan.status)) return null;
  if (inv['minecraft:hay_block'] && wheat < 3 && count.food(inv) < 3)
    return { call: { skill: 'craft', args: { item: 'minecraft:wheat', count: 9, stationary: true } },
      label: '拆一捆干草做面包' };
  if (!home.craftingTable || distance(home.craftingTable, obs.at) > 3 || (obs.freeSlots ?? 36) > 6
      || wheat < 129 || count.meals(inv) < 10 || (obs.health ?? 0) < 14 || (obs.food ?? 0) < 13) return null;
  const amount = Math.min(64, Math.floor((wheat - 36) / 9));
  return { call: { skill: 'craft', args: { item: 'minecraft:hay_block', count: amount, stationary: true } },
    label: '把多余的小麦捆成干草块' };
}

/** Keep ripe wheat standing when there is no room for the next harvest.
 * Still check the field and patch empty rows. A food shortage bypasses this. */
export function leaveRipe(memory: LifeMemory, obs: Observation): boolean {
  const inv = obs.inventory ?? {};
  if (count.meals(inv) < 10 || (inv['minecraft:wheat'] ?? 0) < 24 || (obs.food ?? 0) < 14) return false;
  const stock = grainStock(memory);
  const spare = (obs.freeSlots ?? 36) > 6 && !!granaryPosition(memory);
  return ((inv['minecraft:wheat'] ?? 0) >= 48 && (!spare || (stock?.wheat ?? 0) >= 64 * 15))
    || ((inv['minecraft:wheat_seeds'] ?? 0) >= 96 && (!spare || (stock?.seeds ?? 0) >= 64 * 12));
}

/** A partial transfer or an empty barrel is still an inventory reading.
 * Never infer the remaining stock from the requested count. */
export function recordGrain(memory: LifeMemory, call: SkillCall, outcome: Outcome, tick: number): boolean {
  const args = call.args, facts = outcome.facts;
  if (!args || (args.granary === true) === (args.grainChest === true)) return false;
  const indoor = args.grainChest === true, at = indoor ? breadChest(memory) : granaryPosition(memory);
  if (!at || !outcome.ok || outcome.wait || !facts
      || !['chest_take', 'chest_store'].includes(call.skill) || !Array.isArray(args.items) || args.items.length !== 1
      || !['minecraft:wheat', 'minecraft:wheat_seeds'].includes(args.items[0])
      || args.x !== at[0] || args.y !== at[1] || args.z !== at[2]) return false;
  const chest = posSchema.safeParse(facts.chest);
  const { moved, wheat, seeds } = facts;
  const valid = (n: unknown, limit: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= limit;
  if (!chest.success || distance(chest.data, at) || !valid(args.count, 64) || !args.count
      || !valid(moved, args.count) || !valid(wheat, 1728) || !valid(seeds, 1728 - wheat)
      || call.skill === 'chest_store' && moved > (args.items[0] === 'minecraft:wheat' ? wheat : seeds)) return false;
  memory[indoor ? 'grainChest' : 'granary'] = { at, wheat, seeds, checkedTick: tick };
  return true;
}

export function grainMove(memory: LifeMemory, obs: Observation, blocked: PlanContext['blocked']) {
  if (!obs.at || !memory.home.builtAt || memory.home.repair || memory.home.campBed
      || obs.dimension && obs.dimension !== 'minecraft:overworld'
      || obs.threats?.length || obs.time.thundering || obs.time.timeOfDay > 11000 || obs.time.timeOfDay < 300
      || obs.afloat || obs.sleeping || (obs.health ?? 0) < 14 || obs.stationWork || obs.furnaceWork
      || obs.plan && ['confirmed', 'running'].includes(obs.plan.status)) return null;
  const inv = obs.inventory ?? {}, wheat = inv['minecraft:wheat'] ?? 0, seeds = inv['minecraft:wheat_seeds'] ?? 0;
  const barrel = granaryPosition(memory), chest = breadChest(memory);
  const indoor = chest && distance(chest, obs.at) <= 3 ? chest : undefined;
  const reserve = indoor && memory.grainChest && !distance(indoor, memory.grainChest.at) ? memory.grainChest : undefined;
  const stock = grainStock(memory);
  const move = (at: Pos, take: boolean, grain: 'wheat' | 'seeds', amount: number, label: string) => {
    const key = 'granary:' + (take ? 'take:' : 'store:') + grain;
    if (amount < 1 || blocked(key)) return null;
    const call: SkillCall = { skill: take ? 'chest_take' : 'chest_store', args: {
      x: at[0], y: at[1], z: at[2], ...(at === indoor ? { grainChest: true } : { granary: true }),
      items: [grain === 'wheat' ? 'minecraft:wheat' : 'minecraft:wheat_seeds'], count: Math.min(64, amount),
    } };
    return { call, label, key, take };
  };
  const nearby = barrel && distance(barrel, obs.at) <= 18 ? barrel : undefined;
  for (const [at, contents] of [[indoor, reserve], [nearby, stock]] as const) {
    if (!at || !contents || (obs.freeSlots ?? 0) < 1) continue;
    if (!count.food(inv) && wheat < 3 && contents.wheat + wheat >= 3)
      return move(at, true, 'wheat', Math.min(6 - wheat, contents.wheat), at === indoor ? '取出箱里的麦子做面包' : '从粮仓取麦子做面包');
    if (contents.seeds && !count.seeds(inv) && (memory.farm?.growing ?? 0) < 4 && count.meals(inv) >= 5)
      return move(at, true, 'seeds', Math.min(12, contents.seeds), at === indoor ? '取出箱里的麦种补种' : '从粮仓取麦种补种');
  }
  if ((obs.food ?? 0) < 13 || count.meals(inv) < 5) return null;
  // A hillside home may never have space for the workshop. Use at most three
  // stacks in the indoor chest, with the last slot reserved by the server.
  if (!barrel && indoor && memory.pantry?.bread && (obs.freeSlots ?? 36) <= 6) {
    const put = move(indoor, false, 'wheat', Math.min(wheat - 32, 128 - (reserve?.wheat ?? 0)), '把多余的小麦存进家里的箱子');
    return put ?? move(indoor, false, 'seeds', Math.min(seeds - 64, 64 - (reserve?.seeds ?? 0)), '把多余的麦种存进家里的箱子');
  }
  if (!nearby) return null;
  // Keep seed multiplication from filling all 27 slots at the expense of grain.
  if (wheat > 48) {
    const put = move(nearby, false, 'wheat', Math.min(wheat - 24, 64 * 15 - (stock?.wheat ?? 0)), '把余粮收进木桶');
    if (put) return put;
  }
  return seeds > 56 ? move(nearby, false, 'seeds', Math.min(seeds - 32, 64 * 12 - (stock?.seeds ?? 0)), '把来季的麦种收进粮仓') : null;
}

/** Use sand only if already on hand with fuel left for dinner. Otherwise
 * choose a timber screen. Fence and slab recipes need one wood species. */
export function prepareGranary({ needs }: Project, memory: LifeMemory, inv: Inventory, ctx: PlanContext): Step | null {
  const craft = (item: string, amount: number, label: string): Step =>
    ({ call: { skill: 'craft', args: { item: 'minecraft:' + item, count: amount } }, label });
  const moreBoards = () => {
    const wood = logWood(inv, true) ?? logWood(inv);
    return wood ? craft(wood + '_planks', 4, '给粮仓备同种木板') : nextStep('log', 1, inv, ctx);
  };
  if (needs.barrel && !inv['minecraft:barrel']) {
    const pieces = count.woodenSlabs(inv);
    if (pieces < 2) {
      const wood = planksWood(inv, 3);
      return wood ? craft(wood + '_slab', 6, '锯木半砖做桶盖') : moreBoards();
    }
    if (count.planks(inv) < 6) return nextStep('planks', 6, inv, ctx);
    return craft('barrel', 1, '为余粮做个木桶');
  }
  const windows = (needs.window ?? 0) - Object.entries(inv).reduce((n, [id, qty]) =>
    n + (windowPart(id.replace(/^minecraft:/u, '')) ? qty : 0), 0);
  if (windows <= 0) return null;
  const sand = ['minecraft:sand', 'minecraft:red_sand'].find(id => (inv[id] ?? 0) >= windows);
  if (memory.home.furnace && sand && !ctx.blocked('smelt') && count.fuel(inv) >= windows + count.rawMeat(inv) + 4) {
    const [x, y, z] = memory.home.furnace;
    return { call: { skill: 'smelt', args: { x, y, z, items: [sand], count: windows } }, label: '用手边的沙子烧玻璃窗' };
  }
  if (count.sticks(inv) < 2) return nextStep('stick', 2, inv, ctx);
  const wood = planksWood(inv, 4);
  return wood ? craft(wood + '_fence', 3, '给粮仓做木格窗') : moreBoards();
}
