import type { MinecraftMineSummary } from '../../../shared/minecraft-world';
import type { Intention } from './brain';
import { count } from './items';
import type { PlanContext, Step } from './items';
import type { LifeMemory } from './memory';
import { nextPlanMaterial } from './plan-materials';
import { distance, mineReportSchema } from './protocol';
import type { MineReport, Observation, Pos } from './protocol';

/** Tied to this bed in this world. An old staircase must not move with her house. */
export function currentMine(memory: LifeMemory) {
  return memory.mine && memory.home.bed && distance(memory.home.bed, memory.mine.last.home) === 0
    ? memory.mine : null;
}

// A shift that turned back on the first stairs, empty-handed, took a short walk, not a day's work.
// Two of them count as one toward the daily limit.
const barren = (last: NonNullable<LifeMemory['mine']>['last']) =>
  last.steps < 8 && last.raw === 0 && !last.diamonds && !['shift', 'daylight'].includes(last.why);

const deadEnd = (last: NonNullable<LifeMemory['mine']>['last']) =>
  last.trail.length >= 160 || ['unsafe', 'blocked', 'face', 'footing'].includes(last.why);

// Rank only the geometry she has walked. The server checks the actual wall,
// floor and protected blocks at the chosen junction when she gets there.
function openSide(mine: NonNullable<ReturnType<typeof currentMine>>, { trail, home }: MineReport) {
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

function entrances(mine: NonNullable<LifeMemory['mine']>): Pos[] {
  const mouth = mine.last.trail[0];
  return mine.mouths ?? (mouth ? [mouth] : []);
}

function face(mine: NonNullable<LifeMemory['mine']>, deep: boolean) {
  return [mine.last, mine.other].find(r => r && !!r.deep === deep && distance(r.home, mine.last.home) === 0);
}

/** Exhaust the useful forks before opening a separate flight. An owner's
 * station request still has the original bounded material search. */
export function nextPassage(mine: ReturnType<typeof currentMine>, renew = true) {
  if (!mine) return { trail: [] };
  const last = face(mine, false);
  if (!last) return { trail: [], avoid: entrances(mine) };
  const { rotation, branches = 0 } = mine;
  if (!deadEnd(last)) return { trail: last.trail };
  if (last.returned && (last.why === 'unsafe' || last.trail.length >= 160) && branches < (mine.found > 0 ? 12 : 6)) {
    if (mine.found > 0 || branches > 0) {
      const side = openSide(mine, last);
      if (side) return side;
    }
    const depth = last.trail.length - 1;
    let fork = depth - (12 + 4 * (branches % 3));
    while (fork < depth - 5 && (fork < 6 || last.trail[fork]![1] > 32)) fork++;
    if (fork >= 6 && last.trail[fork]![1] <= 36 && !mine.junctions?.some(p => distance(p, last.trail[fork]!) < 5))
      return { trail: last.trail, fork };
  }
  if (rotation < 4) return { trail: [] };
  if (!renew || !last.returned) return null;
  return { trail: [], avoid: entrances(mine) };
}

/** Follow the iron stairs to their first low landing. After that, keep the deep
 * staircase independent so a trip for armour never loses the way back down. */
export function deepPassage(mine: ReturnType<typeof currentMine>) {
  if (!mine) return { trail: [] };
  const below = face(mine, true);
  if (below) {
    const { trail } = below;
    if (!deadEnd(below) && below.why !== 'lava') return { trail };
    if (!below.returned) return null;
    // Turn off BEFORE the hazard or the end of a full notebook. Never invent a step.
    for (let fork = Math.min(trail.length - 5, 140); fork >= 6; fork--) {
      if (!mine.deepJunctions?.some(p => distance(p, trail[fork]!) < 4)) return { trail, fork };
    }
    return { trail: [], avoid: entrances(mine) };
  }
  const iron = face(mine, false);
  if (!iron?.returned) return null;
  const { trail } = iron;
  const low = trail.findIndex(p => p[1] <= 16);
  if (low > 0 && low < trail.length - 1) return { trail, fork: low };
  if (!deadEnd(iron)) return { trail };
  return { trail: [], avoid: entrances(mine) };
}

export function equipped(obs: Observation) {
  const inv = obs.inventory ?? {};
  return obs.ironChestplate === true && ['iron_pickaxe', 'shield', 'iron_chestplate', 'water_bucket']
    .every(item => (inv['minecraft:' + item] ?? 0) > 0);
}

/** A second shift fits between a morning shift and the afternoon cut-off; the skill still ends each by its own clock. */
export const SHIFTS = 2;
/** The skill turns back at 9400. Before this, the shield's daylight budget decides whether the stairs are short enough. */
const LATEST_SHIFT = 8000;

function rememberLinks(prev: ReturnType<typeof currentMine>, report: MineReport) {
  const links = [...(prev?.links ?? [])];
  const fork = report.junction;
  if (!fork || !report.branch || !report.trail.some(p => distance(fork, p) === 0)) return links;
  // Save the old side as soon as the first live checkpoint replaces the old tail.
  // The new side is saved only after she has actually taken that step.
  for (const r of [prev?.last, prev?.other, report]) {
    if (!r || distance(r.home, report.home) !== 0) continue;
    const i = r.trail.findIndex(p => distance(fork, p) === 0);
    const next = r.trail[i + 1];
    if (i > 0 && next && !links.some(([a, b]) => distance(a, fork) === 0 && distance(b, next) === 0))
      links.push([fork, next]);
  }
  return links.slice(-32);
}

/** Only a unit step relative to a junction still on this flight can be sent. */
export function forkLinks(mine: ReturnType<typeof currentMine>, trail: Pos[]) {
  const links: number[][] = [];
  for (const [a, b] of mine?.links ?? []) {
    const i = trail.findIndex(p => distance(a, p) === 0);
    if (i < 1 || trail.some(p => distance(b, p) === 0)) continue;
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    if (Math.abs(dx) + Math.abs(dz) === 1 && (dy === -1 || dy === 0)) links.push([i, dx, dy, dz]);
  }
  return links;
}

/** In-progress observations replace the open trip. Only its final event advances the counters. */
export function recordMine(memory: LifeMemory, facts: unknown, day: number, finished: boolean, returning: boolean): void {
  const parsed = mineReportSchema.safeParse(facts);
  if (!parsed.success || !memory.home.bed || distance(memory.home.bed, parsed.data.home) !== 0) return;
  const prev = currentMine(memory);
  const last = parsed.data;
  const closed = finished && !returning;
  const mouth = last.trail[0], old = prev ? entrances(prev) : [];
  const fresh = closed && mouth && !old.some(p => distance(mouth, p) === 0);
  const iron = closed && !last.deep;
  const reset = iron && fresh && prev?.rotation === 4;
  const junction = closed && last.junction && last.trail.some(p => distance(p, last.junction!) === 0) ? last.junction : null;
  memory.mine = {
    last, day, trips: (prev?.trips ?? 0) + Number(closed),
    other: prev ? face(prev, !last.deep) : undefined,
    links: rememberLinks(prev, last),
    diamonds: (prev?.diamonds ?? 0) + (closed ? last.diamonds ?? 0 : 0),
    deepJunctions: last.deep && junction ? [...(prev?.deepJunctions ?? []), junction].slice(-16) : prev?.deepJunctions,
    today: Math.min(4, (prev?.day === day ? prev.today ?? 1 : 0) + Number(closed)),
    barren: Math.min(4, (prev?.day === day ? prev.barren ?? 0 : 0) + Number(closed && barren(last))),
    found: (prev?.found ?? 0) + (closed ? last.raw : 0),
    dug: (prev?.dug ?? 0) + (closed ? last.dug : 0),
    lamps: (prev?.lamps ?? 0) + (closed ? last.lamps : 0),
    mouths: fresh ? [...old, mouth].slice(-24) : old,
    rotation: Math.min(4, (reset ? 0 : prev?.rotation ?? 0) + Number(iron && deadEnd(last))),
    branches: Math.min(12, (reset ? 0 : prev?.branches ?? 0) + Number(iron && last.branch === true)),
    junctions: iron && junction ? [...(prev?.junctions ?? []), junction].slice(-12) : reset ? undefined : prev?.junctions,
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
    call: { skill: 'prospect_iron', args: { x, y, z, trail: shift.trail, returning: true, ...(shift.deep && { deep: true }) } } };
}

export function prepareShift(obs: Observation, memory: LifeMemory, ctx: PlanContext, missing: number,
  goal: 'iron' | 'diamond' | 'station' = 'iron'): Intention | Step | null {
  const inv = obs.inventory ?? {};
  const { bed, furnace, craftingTable: table, charcoalFurnace } = memory.home;
  const mine = currentMine(memory);
  const deep = goal === 'diamond', key = deep ? 'diamond:shift' : 'iron:shift';
  const passage = deep ? deepPassage(mine) : nextPassage(mine, goal !== 'station');
  if (!bed || !furnace || !table || !memory.home.builtAt || memory.home.repair || !obs.at || obs.pickUses === undefined
    || missing <= 0 || ctx.blocked(key) || obs.time.thundering || obs.time.timeOfDay >= LATEST_SHIFT
    || obs.task?.skill === 'prospect_iron' || (obs.health ?? 0) < 18 || (obs.food ?? 0) < 15
    || (obs.freeSlots ?? 0) < 5 || count.meals(inv) < 12 || distance(obs.at, bed) > 40
    || mine?.day === obs.time.day && (mine.today ?? SHIFTS) - (mine.barren ?? 0) / 2 >= SHIFTS || !passage) return null;
  if (deep) {
    const n = passage.fork ?? Math.max(0, passage.trail.length - 1);
    const mouth = passage.trail[0], approach = mouth ? distance(bed, mouth) : 25;
    if (!equipped(obs) || obs.time.timeOfDay + approach * 28 + n * 22 + 600 >= 9400) return null;
  }

  if (obs.food === 15 && !ctx.blocked('eat')) return { key: 'eat', activity: 'eat', label: '出发前吃点东西',
    why: '下矿后还要爬回地面', priority: 60, call: { skill: 'eat' } };
  if (obs.food === 15) return null;
  const supply = { ...ctx, table, furnace, charcoalFurnace };
  const keepIron = goal !== 'station' && !!inv['minecraft:iron_pickaxe'];
  if (obs.pickUses < 64 || keepIron && (obs.workPickUses ?? obs.pickUses) < 64 && count.cobblestone(inv) >= 3)
    return nextPlanMaterial('minecraft:stone_pickaxe', 1, inv, supply);
  if ((inv['minecraft:torch'] ?? 0) < 8) return nextPlanMaterial('minecraft:torch', 1, inv, supply);
  const [x, y, z] = bed;
  const prefix = passage.fork === undefined ? passage.trail : passage.trail.slice(0, passage.fork + 1);
  const links = goal === 'station' ? [] : forkLinks(mine, prefix);
  const label = passage.fork !== undefined ? '沿旧矿道开一条支路' : passage.trail.length ? '沿矿道继续找铁' : '在屋外挖阶梯找铁';
  return { key, activity: 'tools', label: deep ? '沿阶梯下去找钻石' : label,
    why: deep ? '带好水桶，给原路回家留足时间' : '给漏斗备料，天黑前带回家', priority: 48,
    call: { skill: 'prospect_iron', args: { x, y, z, ...passage, ...(deep && { deep }), ...(links.length && { links }), rotation: mine?.rotation ?? 0,
      ...(keepIron && { keepIron }), count: Math.min(missing, deep ? 3 : 15) } } };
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
