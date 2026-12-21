import type { MinecraftHomeSummary, MinecraftHouseBlock } from '../../../shared/minecraft-world';
import { granaryPosition, grainStock, prepareGranary } from './granary';
import { count, has, mainWood, nextStep, woolColour } from './items';
import type { Inventory, PlanContext, Step } from './items';
import { houseBlocksSchema, renovationReportSchema } from './memory';
import type { LifeMemory } from './memory';
import { nextPlanMaterial } from './plan-materials';
import { distance } from './protocol';
import type { Observation, Outcome, Pos, SkillCall } from './protocol';
type RecordOfWork = NonNullable<LifeMemory['home']['renovation']>;
type Residence = NonNullable<LifeMemory['home']['residence']>;
const sheltered = (home: LifeMemory['home']) => home.residence && home.origin
  && distance(home.residence.site, home.origin) === 0 ? home.residence : null;
/** A night in the house is not a sleep event. Only persist complete stays
 * observed from dusk through the late night, never the in-progress timer. */
export class ShelterWatch {
  #stay: { world: string; site: Pos; day: number; start: number; last: number } | null = null;
  reset(): void { this.#stay = null; }
  observe({ home, worldId }: LifeMemory, obs: Observation): Residence | null {
    const { at, time: { day, tick, timeOfDay } } = obs;
    const { origin, inside } = home, previous = sheltered(home);
    if (!home.builtAt || !origin || !inside || home.repair || home.bed && !home.campBed
        || previous && (previous.day >= day || previous.nights >= 12)
        || !at || !obs.present || obs.alive === false || obs.dimension !== 'minecraft:overworld'
        || obs.sky !== false || obs.afloat || obs.sleeping || at[1] !== inside[1] || distance(at, inside) >= 2
        || day < 0 || timeOfDay < 13_000 || timeOfDay > 23_000 || (obs.health ?? 0) < 12 || (obs.food ?? 0) < 10) {
      this.reset();
      return null;
    }
    const prior = this.#stay;
    if (!prior || prior.world !== worldId || distance(prior.site, origin) || prior.day !== day
        || tick < prior.last || tick - prior.last > 1200) {
      this.#stay = timeOfDay <= 14_500 ? { world: worldId, site: origin, day, start: tick, last: tick } : null;
      return null;
    }
    prior.last = tick;
    if (timeOfDay < 21_500 || tick - prior.start < 7200) return null;
    this.reset();
    return { site: origin, day, nights: (previous?.nights ?? 0) + 1 };
  }
}
type Phase = 2 | 3 | 4 | 5;
const phases = {
  2: { label: '搭门廊和木阶', nights: 2, harvests: 1, meals: 10 },
  3: { label: '加盖坡屋顶', nights: 5, harvests: 3, meals: 12 },
  4: { label: '扩建带灯的工作露台', nights: 8, harvests: 6, meals: 15 },
  5: { label: '添置窗边粮仓', nights: 12, harvests: 10, meals: 20 },
} as const;
const targetAfter = (stage: number, span = 0): Phase =>
  stage <= 1 ? 2 : stage === 2 ? 3 : stage >= 4 && span >= 2 ? 5 : 4;
const projectLabel = (phase: Phase, style?: RecordOfWork['style']) =>
  phase === 3 && style === 'terrace' ? '搭陶土晒台' : phases[phase].label;
// Four pieces on the porch, seventeen on the roof and seven on the gallery.
const TERRACE_CLAY = 4 + 17 + 7;
const workHere = ({ home }: LifeMemory) => home.origin && home.renovation && distance(home.origin, home.renovation.site) === 0
  ? home.renovation : undefined;
/** A maintenance pass inspects the original building. Only a full inspection
 * of the extension may replace the last observed roof and workshop. */
export function recordHouseBlocks(memory: LifeMemory, facts: Record<string, unknown>): boolean {
  const { origin, survey } = memory.home;
  const site = facts.site ?? facts.origin;
  if (!origin || !Array.isArray(site) || site.length !== 3 || origin.some((n, i) => n !== site[i])) return false;
  const base = houseBlocksSchema.safeParse(facts.houseBlocks);
  if (!base.success || !base.data.length || base.data.some(([x, y, z, phase]) =>
    phase !== 1 || x < 0 || x > 4 || y < 0 || y > 3 || z < 0 || z > 4)) return false;
  const existing = survey && distance(survey.site, origin) === 0 ? survey : undefined;
  const floorHoles = typeof facts.floorHoles === 'number' && Number.isInteger(facts.floorHoles)
    && facts.floorHoles >= 0 && facts.floorHoles <= 25 ? facts.floorHoles : existing?.floorHoles;
  const additions = houseBlocksSchema.safeParse(facts.additions);
  const rugStage = base.data.some(([, , , , id]) => id.endsWith('_carpet'))
    ? existing?.rugStage ?? (workHere(memory)?.stage || 1) : undefined;
  memory.home.survey = { site: origin, base: base.data, ...(rugStage && { rugStage }), ...(floorHoles ? { floorHoles } : {}), additions: additions.success
    ? additions.data.filter(([, , , phase]) => phase > 1) : existing?.additions ?? [] };
  return true;
}
export function recordLight(memory: LifeMemory, call: SkillCall, outcome: Outcome): boolean {
  const { origin, facing } = memory.home;
  const { args } = call, facts = outcome.facts;
  if (call.skill !== 'light_hut' || !args || !origin || !facing || !outcome.ok || !facts
      || args.x !== origin[0] || args.y !== origin[1] || args.z !== origin[2] || args.facing !== facing
      || typeof facts.minBlockLight !== 'number' || !Number.isInteger(facts.minBlockLight)
      || facts.minBlockLight < 1 || facts.minBlockLight > 15 || typeof facts.checked !== 'number' || !Number.isInteger(facts.checked)
      || facts.checked < 1 || facts.checked > 9) return false;
  const blocks = houseBlocksSchema.safeParse(facts.houseBlocks);
  if (!blocks.success || !blocks.data.some(([x, y, z, , id]) => x === 3 && y === 2 && z >= 1 && z <= 3 && id === 'wall_torch')) return false;
  return recordHouseBlocks(memory, { site: facts.site, houseBlocks: blocks.data });
}
/** Light the room before leaving it unattended. Use only materials and
 * stations at hand. Keep the boards for a bed, and let food use the furnace first. */
export function lightStep(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null {
  const { home } = memory, { origin, survey, facing, inside } = home;
  const { inventory: inv, at } = obs;
  if (!inv || !at || !origin || !inside || !survey || !facing || !home.builtAt || home.repair || distance(origin, survey.site)
      || distance(at, inside) >= 2 || obs.dimension !== 'minecraft:overworld' || obs.threats?.length !== 0
      || obs.afloat || obs.sleeping || obs.plan || obs.owner || obs.stationWork || obs.furnaceWork || obs.time.thundering
      || (obs.health ?? 0) < 14 || (obs.food ?? 0) < 15 || ctx.blocked('light_hut')
      || survey.base.some(([x, y, z, , id]) => x >= 1 && x <= 3 && y >= 1 && y <= 2 && z >= 1 && z <= 3
        && (id === 'wall_torch' || id === 'torch'))) return null;
  if (inv['minecraft:torch']) {
    const [x, y, z] = origin;
    return { call: { skill: 'light_hut', args: { x, y, z, facing } }, label: '在工作台上方点一盏灯' };
  }
  if ((obs.freeSlots ?? 0) < 2 || !home.craftingTable || distance(at, home.craftingTable) > 3) return null;
  const burn = !inv['minecraft:charcoal'] && !inv['minecraft:coal'];
  const furnace = home.charcoalFurnace ?? home.furnace;
  if (burn && (!furnace || distance(at, furnace) > 3 || count.rawMeat(inv) || !count.logs(inv)
      || ctx.blocked('supply:busy') || ctx.blocked('supply:charcoal'))) return null;
  const spare = count.planks(inv) + 4 * (count.logs(inv) - Number(burn)) - Number(burn) - (count.sticks(inv) ? 0 : 2);
  const keep = home.bed && !home.campBed || count.beds(inv) ? 0 : 3;
  if (spare < keep && (burn || !count.sticks(inv))) return null;
  const next = nextPlanMaterial('minecraft:torch', 1, inv, { ...ctx, table: home.craftingTable,
    furnace: home.furnace, charcoalFurnace: home.charcoalFurnace });
  if (!next || !('call' in next)) return null;
  if (next.call.skill === 'craft') return { ...next, call: { ...next.call, args: { ...next.call.args, stationary: true } } };
  return next.call.skill === 'smelt' ? next : null;
}
export function recordRug(memory: LifeMemory, call: SkillCall, outcome: Outcome): boolean {
  const { origin, facing } = memory.home;
  const args = call.args;
  if (call.skill !== 'lay_rug' || !args || !origin || !facing || !outcome.ok || !outcome.facts
      || args.x !== origin[0] || args.y !== origin[1] || args.z !== origin[2] || args.facing !== facing
      || typeof args.item !== 'string' || !/^minecraft:[a-z_]+_carpet$/u.test(args.item)) return false;
  const { site, houseBlocks } = outcome.facts;
  if (!recordHouseBlocks(memory, { site, houseBlocks })) return false;
  return [1, 2].every(z => memory.home.survey?.base.some(([x, y, d, , id]) =>
    x === 2 && y === 1 && d === z && 'minecraft:' + id === args.item));
}
/** Credits only a same-site server inspection. In particular a packet marked "progress"
 * is not a completed roof. A later inspection can downgrade a damaged addition. */
export function recordRenovation(memory: LifeMemory, call: SkillCall, outcome: Outcome, tick: number): boolean {
  const parsed = renovationReportSchema.safeParse(outcome.facts);
  const { origin } = memory.home;
  if (call.skill !== 'renovate' || !origin || !parsed.success || outcome.kind === 'interrupted') return false;
  const report = parsed.data, args = call.args;
  const previous = workHere(memory);
  // A roof repair does not inspect the workshop. Preserve its location
  // independently of the current phase so repairs never start a second wing.
  const deck = previous?.deck ?? (previous?.wing ? { wing: previous.wing, span: previous.span } : undefined);
  if (distance(origin, report.site) !== 0 || args?.x !== origin[0] || args.y !== origin[1] || args.z !== origin[2]
      || report.style !== args.style || report.target !== args.phase || report.stage > report.target
      || (previous && previous.style !== report.style) || report.placed > report.total
      || (report.style === 'terrace' && report.span > 2)
      || (report.wing ? report.span < 1 || report.target < 4 : report.span !== 0)
      || (report.wing && deck && (deck.wing !== report.wing || deck.span !== report.span))
      || (report.stage >= 4 && !report.wing)
      || report.target === 5 && (!deck || report.span < 2 || args.wing !== deck.wing || args.span !== deck.span
        || args.facing !== memory.home.facing || (previous?.stage ?? 0) < 4)) return false;
  const missing = sumNeeded(report);
  if (missing > report.total || (outcome.ok && (missing || report.stage !== report.target))) return false;
  const stage = outcome.ok ? report.stage : Math.min(report.stage, report.target - 1);
  const state: RecordOfWork['state'] = outcome.ok ? 'complete' : outcome.kind === 'material' ? 'supplies'
    : ['addition_obstructed', 'no_room_for_workshop', 'check_original_hut'].includes(outcome.reason ?? '') ? 'obstructed' : 'paused';
  const renovation: RecordOfWork = {
    ...report, stage, state, inspected: tick,
    ...(report.wing ? { deck: { wing: report.wing, span: report.span } } : deck ? { deck } : {}),
    advanced: stage > (previous?.stage ?? 1) ? tick : previous?.advanced ?? 0,
  };
  if (stage === 5) {
    // Validate this packet alone. A previous inspection cannot stand in for
    // missing evidence if the barrel or windows have since been removed.
    const candidate = { ...memory, home: { ...memory.home, renovation, survey: undefined } } as LifeMemory;
    if (outcome.facts) recordHouseBlocks(candidate, outcome.facts);
    if (!granaryPosition(candidate)) return false;
  }
  memory.home.renovation = renovation;
  if (outcome.facts) recordHouseBlocks(memory, outcome.facts);
  if (!grainStock(memory)) delete memory.granary;
  return true;
}
const sumNeeded = ({ needs }: Pick<RecordOfWork, 'needs'>) => Object.values(needs).reduce<number>((total, n) => total + (n ?? 0), 0);
function foundationIssue({ home }: LifeMemory) {
  if (home.origin && home.survey?.floorHoles && distance(home.origin, home.survey.site) === 0)
    return '地基还缺 ' + home.survey.floorHoles + ' 格，先修好小屋';
  return null;
}
function requirement(memory: LifeMemory, inv: Inventory, phase: Phase) {
  const { home, stats, pantry } = memory;
  if (home.repair) return '先修好小屋';
  const reserveBed = !home.bed || home.campBed;
  if (reserveBed) {
    if (phase > 3) return '先安好床';
    const remaining = (phase === 2 ? 6 : 12) - (sheltered(home)?.nights ?? 0);
    if (remaining > 0) return `先安床，或在屋里再过 ${remaining} 晚`;
    if (count.meals(inv) < 12 || !memory.farm || (memory.farm.growing ?? 0) < 6 || stats.harvests < 3)
      return '先稳住收成和口粮';
  }
  if (!home.chest || !home.furnace || !home.craftingTable) return '先备齐日常用具';
  const { nights, harvests, meals } = phases[phase];
  if (!reserveBed && stats.nights < nights) return `再安睡 ${nights - stats.nights} 晚`;
  if (!memory.farm || !memory.farm.growing) return '先把田种好';
  if (stats.harvests < harvests) return `再收成 ${harvests - stats.harvests} 次`;
  const stored = pantry && distance(pantry.at, home.chest) === 0 ? pantry.bread * 5 : 0;
  if (count.meals(inv) < 5 || count.meals(inv) + stored < meals) return '先攒够口粮';
  return null;
}
export function homeSummary(memory: LifeMemory, inv: Inventory): MinecraftHomeSummary | undefined {
  if (!memory.home.builtAt || !memory.home.origin) return undefined;
  const [x, y, z] = memory.home.origin;
  const { survey } = memory.home;
  const work = workHere(memory), stage = work?.stage ?? 1;
  const span = stage >= 4 ? work?.span ?? 0 : 0;
  const phase = targetAfter(stage, span);
  const stock = grainStock(memory);
  const inventory = stock ? `上次盘点 · 小麦 ${stock.wheat} 份 · 麦种 ${stock.seeds} 粒` : '定期检查屋顶和粮仓';
  const waiting = requirement(memory, inv, phase);
  const next = foundationIssue(memory) ?? (memory.home.repair || stage === 0 ? '先修好小屋'
    : work?.state === 'obstructed' ? '场地受阻，稍后复查' : stage === 5 ? inventory
      : stage === 4 && span < 2 ? '留出窄廊通道，定期检查屋顶和露台'
      : waiting ?? (work?.state === 'supplies' ? '备料中' : '下一步') + ' · ' + projectLabel(phase, work?.style));
  return { stage, style: work?.style ?? null, width: 5 + (work?.wing === 'back' ? 0 : span),
    ...(survey && distance(survey.site, memory.home.origin) === 0 ? {
      blocks: [...survey.base, ...survey.additions].map(([bx, by, bz, phase, id]): MinecraftHouseBlock =>
        [bx, by, bz, phase === 1 && stage && survey.rugStage && id.endsWith('_carpet') ? Math.min(stage, survey.rugStage) : phase, id]),
    } : {}),
    depth: stage < 2 ? 5 : 7 + (work?.wing === 'back' ? span : 0), wing: span ? work?.wing || null : null,
    target: phase, progress: work && work.target === phase && work.stage < phase && work.state !== 'obstructed'
      ? Math.floor(100 * (work.total - sumNeeded(work)) / work.total) : null, next, position: { x, y, z } };
}
function prepare(work: RecordOfWork, memory: LifeMemory, inv: Inventory, ctx: PlanContext): Step | null {
  const needed = work.needs;
  const table = !!needed.table && !inv['minecraft:crafting_table'];
  const stockClay = count.terracotta(inv);
  const requiredClay = (needed.clay ?? 0) + (needed.log ?? 0) + (needed.stone ?? 0);
  const clayEaves = work.style === 'terrace' && work.target === 2 && (needed.plank ?? 0) <= 2
    && stockClay >= requiredClay + (needed.plank ?? 0) && count.logs(inv) <= 2;
  const planks = (clayEaves ? 0 : needed.plank ?? 0) + (table ? 4 : 0);
  const lights = Math.max(0, (needed.light ?? 0) - (inv['minecraft:torch'] ?? 0));
  // A saved order may predate the option to substitute terracotta. Ask
  // the server to remeasure the same site before leaving to mine or cut.
  const localClay = work.style === 'terrace' && work.target <= 3 && stockClay >= requiredClay;
  const fuel = lights && !inv['minecraft:charcoal'] && !inv['minecraft:coal'] ? 1 : 0;
  const boards = planks + fuel + (lights && !count.sticks(inv) ? 2 : 0);
  // On a clay roof, a spare door and enough clay for repairs can stand
  // in for the second spare log. Keep a whole log for the future bed.
  const clayReserve = localClay && work.target === 3 && !planks && count.doors(inv) > 0
    && stockClay >= requiredClay + 12 && (!memory.home.bed || memory.home.campBed);
  if (clayReserve && lights && !count.sticks(inv) && count.logs(inv) === fuel + 1
      && count.planks(inv) >= fuel && count.planks(inv) < boards && !ctx.blocked('mine:kindling'))
    return { call: { skill: 'mine', args: { kindling: true } }, label: '去屋旁的枯灌木找火把用的木棍' };
  const logs = (localClay ? 0 : needed.log ?? 0) + Math.ceil(Math.max(0, boards - count.planks(inv)) / 4)
    + (clayReserve ? 1 : 2) + fuel;
  if (count.logs(inv) < logs) return nextStep('log', logs, inv, ctx);
  if (count.planks(inv) < planks) return nextStep('planks', planks, inv, ctx);
  if (table) return nextStep('crafting_table', 1, inv, ctx);
  const missingClay = (needed.clay ?? 0) - stockClay;
  if (missingClay > 0) {
    if (!has.pickaxe(inv)) return nextStep('wooden_pickaxe', 1, inv, ctx);
    return { call: { skill: 'mine', args: { blocks: ['#minecraft:terracotta'], count: Math.min(24, missingClay), radius: 16 } },
      label: '给晒台补几块陶瓦' };
  }
  const slabs = Math.max(0, (needed.slab ?? 0) - (inv['minecraft:cobblestone_slab'] ?? 0));
  const stone = (needed.stone ?? 0) + Math.ceil(slabs / 6) * 3 - (inv['minecraft:cobblestone'] ?? 0);
  if (stone > 0 && !localClay) {
    if (!has.pickaxe(inv)) return nextStep('wooden_pickaxe', 1, inv, ctx);
    return { call: { skill: 'mine', args: { blocks: ['minecraft:stone', 'minecraft:cobblestone'],
      count: Math.min(24, stone + 2), radius: 24 } }, label: '为翻新小屋备石料' };
  }
  if (slabs) return { call: { skill: 'craft', args: { item: 'minecraft:cobblestone_slab', count: slabs } }, label: '给屋脊做半砖收边' };
  if (lights > 0)
    return nextPlanMaterial('minecraft:torch', lights, inv, { ...ctx, table: memory.home.craftingTable,
      furnace: memory.home.furnace, charcoalFurnace: memory.home.charcoalFurnace });
  return prepareGranary(work, memory, inv, ctx);
}
/** An optional fit-out, never another wool outing. The latest inspection, not
 * the craft or placement response alone, decides whether either tile is missing. */
function rugStep(memory: LifeMemory, obs: Observation, ctx: PlanContext, inv: Inventory): Step | null {
  const { home } = memory;
  const { origin, survey, facing } = home;
  if (!origin || !facing || !survey || distance(survey.site, origin) !== 0 || !home.bed || home.campBed
      || !obs.at || distance(obs.at, origin) > 8 || obs.dimension !== 'minecraft:overworld' || obs.owner
      || obs.threats?.length !== 0 || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 16 || ctx.blocked('lay_rug')
      || requirement(memory, inv, 4)) return null;
  const at = (x: number, y: number, z: number) =>
    survey.base.find(([bx, by, bz]) => bx === x && by === y && bz === z)?.[4];
  if (!at(1, 1, 2)?.endsWith('_bed') || !at(1, 1, 3)?.endsWith('_bed') || at(2, 1, 3)
      || [1, 2, 3].some(z => !at(2, 0, z) || at(2, 2, z))) return null;
  const existing = [at(2, 1, 1), at(2, 1, 2)].filter((s): s is string => !!s);
  if (existing.length === 2 || existing.some(id => !id.endsWith('_carpet'))) return null;
  const match = existing[0] ? 'minecraft:' + existing[0] : null;
  const carpet = Object.keys(inv).find(id => /^minecraft:[a-z_]+_carpet$/u.test(id) && id !== 'minecraft:moss_carpet'
    && id !== 'minecraft:pale_moss_carpet' && (!match || match === id) && inv[id]! >= 2 - existing.length);
  if (carpet) {
    const [x, y, z] = origin;
    return { call: { skill: 'lay_rug', args: { x, y, z, facing, item: carpet } }, label: '在床边铺一条小地毯' };
  }
  const colour = woolColour(inv, 2);
  const item = 'minecraft:' + colour + '_carpet';
  if (!colour || match && match !== item || ctx.blocked('craft:' + item) || (obs.freeSlots ?? 0) < 2) return null;
  return { call: { skill: 'craft', args: { item, count: 3, stationary: true } }, label: '把做床余下的羊毛织成地毯' };
}
/** A new addition must wait for another morning. Gather locally from an actual
 * bill of missing blocks, never start a blind long-distance search for decor. */
export function renovationStep(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null {
  const { home } = memory, { time } = obs, inv = obs.inventory ?? {};
  if (!home.builtAt || !home.origin || !home.facing || !home.inside || !obs.at || foundationIssue(memory)
      || obs.dimension && obs.dimension !== 'minecraft:overworld'
      || (obs.health ?? 0) < 16 || (obs.food ?? 0) < 14 || (obs.freeSlots ?? 0) < 1 || time.thundering || time.raining
      || time.timeOfDay < 600 || time.timeOfDay > 8400 || obs.afloat || obs.sleeping || obs.threats?.length
      || time.day !== memory.farm?.tendedDay || obs.stationWork || obs.furnaceWork || ctx.blocked('renovate')
      || obs.plan && ['running', 'confirmed'].includes(obs.plan.status)) return null;
  const work = workHere(memory), stage = work?.stage ?? 1;
  const phase = targetAfter(stage, work?.span);
  const pending = pendingWork(memory, obs, ctx);
  if (pending !== undefined) return pending;
  const range = distance(obs.at, home.origin);
  const reserveBed = !home.bed || home.campBed;
  if (reserveBed && (range > 12 || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 16 || obs.threats?.length !== 0
      || count.beds(inv) || obs.fibres?.sheep || obs.fibres?.loose || memory.pastures?.trail?.length
      || memory.pastures?.returning || (inv['minecraft:string'] ?? 0) >= 4)) return null;
  const timberTrip = home.timberDay === time.day;
  const supplying = work?.target === phase && work.state === 'supplies';
  const step = supplying ? prepare(work, memory, inv, ctx) : null;
  // While the bed is missing, keep the day for wool. Allow the home
  // furnace and one nearby gathering trip every three mornings. Never turn
  // a failed cut into a trip to a distant forest for decoration.
  if (reserveBed && step) {
    if (!('call' in step)) return null;
    if (step.call.skill === 'chop_tree' || step.call.skill === 'mine' && step.call.args?.kindling) {
      if (time.timeOfDay >= 3400 || (obs.freeSlots ?? 0) < 4 || timberTrip
          || home.localTimberDay !== undefined && time.day - home.localTimberDay < 3) return null;
      if (step.call.skill === 'mine') return time.raining || range > 5 ? null : step;
      return { call: { skill: 'chop_tree', args: { radius: 24 } }, label: '在屋旁补一点木料' };
    }
    if (step.call.skill === 'smelt') {
      const furnace = home.charcoalFurnace ?? home.furnace;
      if (!furnace || distance(obs.at, furnace) > 4 || count.logs(inv) < 2) return null;
    } else if (step.call.skill !== 'craft') return null;
  }
  // A finished bench or granary frees its slot on placement. With two
  // slots, top up the existing boards and make the final screen locally.
  // Keep the larger margin for trips, smelting and starting a new stack.
  if ((obs.freeSlots ?? 0) < 3) {
    if (!supplying || range > 12) return null;
    const fittings = phase === 5 && !!inv['minecraft:barrel'];
    if (obs.freeSlots === 1 && (step || !(fittings || work.needs.table && inv['minecraft:crafting_table']))) return null;
    if (step) {
      const item = 'call' in step && step.call.skill === 'craft' ? String(step.call.args?.item ?? '') : '';
      const stack = inv[item] ?? 0;
      const topUp = item.endsWith('_planks') && stack > 0 && stack <= 60;
      if (item !== 'minecraft:crafting_table' && !(fittings && ctx.tableNearby && (topUp || item.endsWith('_fence')))) return null;
    }
  }
  if (range > 12) {
    if (timberTrip && range < 120 && time.timeOfDay < 5600 && step && 'call' in step && step.call.skill === 'chop_tree')
      return { call: { skill: 'chop_tree', args: { radius: range >= 76 ? 40 : 28 } }, label: '挑一棵树补足木料' };
    if (range > (timberTrip ? 150 : 48) || ctx.blocked('go_to')) return null;
    const [x, y, z] = home.inside;
    return { call: { skill: 'go_to', args: { x, y, z, reach: 0 } }, label: '带材料回家' };
  }
  if (step) {
    if ('call' in step) return step;
    // A bare hilltop is not a reason to go farther every time. Try a single forest edge in
    // the morning and leave time for the return journey, even if she finds nothing there.
    if (step.blocked === 'no_trees' && !timberTrip && time.timeOfDay < 3600 && !ctx.blocked('explore')
        && count.meals(inv) >= 12 && (obs.health ?? 0) >= 18 && (obs.food ?? 0) >= 15) {
      const yaw = ((memory.explore?.yaw ?? 0) + 137) % 360;
      return { call: { skill: 'explore', args: { yaw, distance: 96, seekTrees: true } }, label: '去林边找翻新用的木料' };
    }
    return null;
  }
  const [x, y, z] = home.origin;
  const wood = mainWood(inv);
  const style = work?.style ?? (count.terracotta(inv) >= TERRACE_CLAY ? 'terrace' : ['birch', 'acacia', 'cherry'].includes(wood)
    || wood === 'oak' && (x + z) % 2 === 0 ? 'hip' : 'gable');
  const wing = phase >= 4 ? work?.deck ?? (work?.wing ? { wing: work.wing, span: work.span } : {}) : {};
  return { call: { skill: 'renovate', args: { x, y, z, facing: home.facing, style, phase, ...wing,
    ...(reserveBed ? { reserveBed: true } : {}) } },
    label: stage === phase ? (phase === 5 ? '检查粮仓和屋顶' : '检查露台和屋顶') : projectLabel(phase, style) };
}

function pendingWork(memory: LifeMemory, obs: Observation, ctx: PlanContext): Step | null | undefined {
  const { time } = obs, inv = obs.inventory ?? {};
  const work = workHere(memory), stage = work?.stage ?? 1;
  const phase = targetAfter(stage, work?.span);
  if (work && stage >= 3 && work.state !== 'obstructed' && work.state !== 'paused'
      && time.tick >= work.advanced + 12_000) {
    const rug = rugStep(memory, obs, ctx, inv);
    if (rug) return rug;
  }
  if (requirement(memory, inv, phase)) return null;
  if (work && time.tick >= work.inspected) {
    const delay = work.state === 'obstructed' ? 24_000 : work.state === 'paused' ? 6_000
      : work.state === 'complete' && work.stage === phase ? 48_000 : 0;
    if (time.tick - work.inspected < delay || work.advanced && time.tick - work.advanced < 12_000) return null;
  }
  return undefined;
}
