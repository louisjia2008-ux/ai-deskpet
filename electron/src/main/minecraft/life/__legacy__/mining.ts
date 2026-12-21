import type { MinecraftMineSummary } from '../../../../shared/minecraft-world';
import type { Intention } from './brain';
import { count } from './items';
import type { PlanContext, Step } from './items';
import type { LifeMemory } from '../memory';
import { nextPlanMaterial } from './plan-materials';
import { distance, mineReportSchema } from '../protocol';
import type { Observation } from '../protocol';

/** Tied to this bed in this world. An old staircase must not move with her house. */
export function currentMine(memory: LifeMemory) {
  return memory.mine && memory.home.bed && distance(memory.home.bed, memory.mine.last.home) === 0
    ? memory.mine : null;
}

const deadEnd = (last: NonNullable<LifeMemory['mine']>['last']) =>
  last.trail.length >= 160 || ['unsafe', 'blocked', 'face', 'footing'].includes(last.why);

// Rank only the geometry she has walked. The server checks the actual wall,
// floor and protected blocks at the chosen junction when she gets there.
function openSide(mine: NonNullable<ReturnType<typeof currentMine>>) {
  const { trail, home } = mine.last;
  let best: { score: number; fork: number; side: number } | null = null;
  const known = new Set(trail.map(p => p[0] + ',' + p[2]));
  for (let fork = 6; fork <= Math.min(125, trail.length - 3); fork++) {
    const at = trail[fork]!, after = trail[fork + 1]!, before = trail[fork - 1]!;
    if (at[1] > 28 || mine.junctions?.some(p => distance(p, at) < 5)) continue;
    const dx = after[0] - at[0], dz = after[2] - at[2];
    if (dx !== at[0] - before[0] || dz !== at[2] - before[2]) continue;
    for (const side of [1, -1]) {
      let clear = 0;
      for (let n = 1; n <= 32; n++) {
        const x = at[0] - side * dz * n, z = at[2] + side * dx * n;
        const radius = Math.max(Math.abs(x - home[0]), Math.abs(z - home[2]));
        if (radius < 9 || radius > 50 || known.has(x + ',' + z)) break;
        clear++;
      }
      if (clear < 12) continue;
      const score = clear - Math.abs(16 - at[1]) * 2 - fork / 160;
      if (!best || score > best.score) best = { score, fork, side };
    }
  }
  return best ? { trail, fork: best.fork, side: best.side } : null;
}

/** Keep a finite search budget. Six further junctions are worthwhile only
 * in a mine where a previous shift really brought iron back. */
export function nextPassage(mine: ReturnType<typeof currentMine>) {
  if (!mine) return { trail: [] };
  const { last, rotation, branches = 0 } = mine;
  if (!deadEnd(last)) return { trail: last.trail };
  if (last.returned && (last.why === 'unsafe' || last.trail.length >= 160) && branches < (mine.found > 0 ? 12 : 6)) {
    if (mine.found > 0 || branches > 0) {
      const side = openSide(mine);
      if (side) return side;
    }
    const depth = last.trail.length - 1;
    let fork = depth - (12 + 4 * (branches % 3));
    while (fork < depth - 5 && (fork < 6 || last.trail[fork]![1] > 32)) fork++;
    if (fork >= 6 && last.trail[fork]![1] <= 36 && !mine.junctions?.some(p => distance(p, last.trail[fork]!) < 5))
      return { trail: last.trail, fork };
  }
  return rotation >= 4 ? null : { trail: [] };
}

/** In-progress observations replace the open trip. Only its final event advances the counters. */
export function recordMine(memory: LifeMemory, facts: unknown, day: number, finished: boolean, returning: boolean): void {
  const parsed = mineReportSchema.safeParse(facts);
  if (!parsed.success || !memory.home.bed || distance(memory.home.bed, parsed.data.home) !== 0) return;
  const prev = currentMine(memory);
  const last = parsed.data;
  const closed = finished && !returning;
  memory.mine = {
    last, day, trips: (prev?.trips ?? 0) + Number(closed),
    found: (prev?.found ?? 0) + (closed ? last.raw : 0),
    dug: (prev?.dug ?? 0) + (closed ? last.dug : 0),
    lamps: (prev?.lamps ?? 0) + (closed ? last.lamps : 0),
    rotation: Math.min(4, (prev?.rotation ?? 0) + Number(closed && deadEnd(last))),
    branches: Math.min(12, (prev?.branches ?? 0) + Number(closed && last.branch === true)),
    junctions: closed && last.junction && last.trail.some(p => distance(p, last.junction!) === 0)
      ? [...(prev?.junctions ?? []), last.junction].slice(-12) : prev?.junctions,
  };
}

// A mob behind a wall is a reason to turn back, never a waypoint in an unlit
// side passage. Keep immediate danger, suffocation and water with normal safety.
export function canRetreatOnTrail(memory: LifeMemory, obs: Observation): boolean {
  const shift = currentMine(memory)?.last;
  return !!shift && !shift.returned && !!obs.at && !obs.afloat && (obs.air ?? 300) > 100
    && distance(obs.at, shift.home) > 6 && shift.trail.some(p => distance(p, obs.at!) <= 3)
    && !!obs.threats?.length && obs.threats.every(t => (t.hidden && !t.targeting) || t.distance > 4);
}

export function returnFromMine(memory: LifeMemory, obs: Observation, blocked: (key: string) => boolean): Intention | null {
  const shift = currentMine(memory)?.last;
  if (!shift || shift.returned || !shift.trail.length || obs.task?.skill === 'prospect_iron'
    || !obs.at || distance(obs.at, shift.home) <= 6 || blocked('iron:return')) return null;
  if (!shift.trail.some(p => distance(p, obs.at!) < 32)) return null;
  const [x, y, z] = shift.home;
  return { key: 'iron:return', activity: 'go_home', label: '沿矿道回家', why: '先回地面，再接着做事', priority: 80,
    call: { skill: 'prospect_iron', args: { x, y, z, trail: shift.trail, returning: true } } };
}

export function prepareShift(obs: Observation, memory: LifeMemory, ctx: PlanContext, missing: number): Intention | Step | null {
  const inv = obs.inventory ?? {};
  const { bed, furnace, craftingTable: table, charcoalFurnace } = memory.home;
  const mine = currentMine(memory);
  const passage = nextPassage(mine);
  if (!bed || !furnace || !table || !memory.home.builtAt || memory.home.repair || !obs.at || obs.pickUses === undefined
    || missing <= 0 || ctx.blocked('iron:shift') || obs.time.thundering || obs.time.timeOfDay >= 6400
    || obs.task?.skill === 'prospect_iron' || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 15
    || (obs.freeSlots ?? 0) < 5 || count.meals(inv) < 12 || distance(obs.at, bed) > 40
    || mine?.day === obs.time.day || !passage) return null;

  if (obs.food === 15 && !ctx.blocked('eat')) return { key: 'eat', activity: 'eat', label: '出发前吃点东西',
    why: '下矿后还要爬回地面', priority: 60, call: { skill: 'eat' } };
  if (obs.food === 15) return null;
  const supply = { ...ctx, table, furnace, charcoalFurnace };
  if (obs.pickUses < 64) return nextPlanMaterial('minecraft:stone_pickaxe', 1, inv, supply);
  if ((inv['minecraft:torch'] ?? 0) < 8) return nextPlanMaterial('minecraft:torch', 1, inv, supply);
  const [x, y, z] = bed;
  const label = passage.fork !== undefined ? '沿旧矿道开一条支路' : passage.trail.length ? '沿矿道继续找铁' : '在屋外挖阶梯找铁';
  return { key: 'iron:shift', activity: 'tools', label,
    why: '给漏斗备料，天黑前带回家', priority: 48,
    call: { skill: 'prospect_iron', args: { x, y, z, ...passage, rotation: mine?.rotation ?? 0, count: Math.min(missing, 15) } } };
}

/** Place the marker only when she really is on a recorded step. */
export function mineSummary(memory: LifeMemory, obs: Observation, at = obs.at, dimension = obs.dimension): MinecraftMineSummary | undefined {
  if (dimension && dimension !== 'minecraft:overworld') return undefined;
  const book = currentMine(memory);
  if (!book?.last.trail.length) return undefined;
  const live = obs.task?.skill === 'prospect_iron' ? obs.task.mine : null;
  const { trail } = book.last;
  let step: number | null = null;
  if (live && at) {
    const index = trail.findIndex(p => distance(p, at) === 0);
    if (index >= 0) step = index;
  }
  const status = live ? live.why === 'returning' ? 'returning' : step === null ? 'outbound' : 'working'
    : book.last.returned ? 'home' : 'away';
  return { elevations: trail.map(p => p[1]), status, step, trips: book.trips, found: book.found,
    torches: obs.inventory?.['minecraft:torch'] ?? 0, pickUses: obs.pickUses ?? null };
}
