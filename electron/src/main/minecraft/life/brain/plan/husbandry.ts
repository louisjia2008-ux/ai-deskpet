import { fieldArgs } from '../../field';
import { count, dyeBedWool, farmHoeStep, has, nextStep, planksWood, type Step, wooden, woolColour, woolShort } from '../../items';
import { animals } from '../../map-memory';
import { pastureCourse, pastureDetours } from '../../pastures';
import { distance, livestock, type Livestock, type Pos } from '../../protocol';
import { call } from '../common';
import type { Context } from '../context';
import { HUT_BY } from '../projects';
import { fromStep, returnForTable, yawToward } from '../search';
import { gearIngots } from './gear';
import type { Need } from './ledger';
import type { Source } from './methods';
import { P } from './priors';

const names = { 'minecraft:sheep': '羊', 'minecraft:cow': '牛', 'minecraft:pig': '猪', 'minecraft:chicken': '鸡' };
const feed = (kind: Livestock) => kind === 'minecraft:chicken' ? ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds']
  : kind === 'minecraft:pig' ? ['carrot', 'potato', 'beetroot'] : ['wheat'];
const xyz = ([x, y, z]: Pos) => ({ x, y, z });

export function yardNeeds({ memory: { home, farm }, obs, needsBed, bedInHand, inv, reserve, ctx }: Context, needs: Need[]) {
  const { pen, penCapacity } = obs;
  if (!home.builtAt || !home.inside || home.repair || !penCapacity) return;
  const add = (id: Need['id'], why: string, missing: number, target = 1, animal?: Livestock, weight = 1) => {
    if (missing > 0) needs.push({ id, why, ...(animal && { animal }), tier: 3, missing, urgency: weight * Math.min(1, missing / target) });
  };
  if (farm?.growing !== undefined) add('expand', '多种几行麦子，留些做饲料', P.fieldSize - farm.growing, P.fieldSize);
  if (!pen || pen.closed === false) {
    const gaps = (pen?.missing ?? 17) + Number(pen?.gateMissing ?? true);
    add('pen', pen ? '把圈补好，关上门' : '在家附近围个动物圈', Math.max(1, gaps), pen ? 1 : 18);
  }
  if (!pen?.closed || !pen.herds) return;
  if (!needsBed && !bedInHand && pen.herds.some(h => h.type === 'minecraft:sheep' && h.adults))
    add('bedding', '家里备一张替换的床', woolColour(inv) ? 1 : Math.max(1, woolShort(inv, ctx)), 3);
  const stock = count.food(inv) + reserve, breadGoal = P.loaves + P.pantry;
  const goal = breadGoal + P.oven * P.meatBatches;
  // Limit each shortage to one pantry refill. Count raw chicken only here, never as an emergency meal.
  if (stock >= P.daily * P.days && home.furnace && pen.herds.some(h => h.adults > 2))
    add('meat', '留下一对，给家里备点肉', Math.min(breadGoal, goal - stock - (inv['minecraft:chicken'] ?? 0)), breadGoal);
  const room = penCapacity - pen.herds.reduce((sum, h) => sum + h.adults + h.young, 0);
  if (room <= 0) return;
  // Keep two places per species. Young already occupy a place even before they can breed.
  const reserved = livestock.length * 2 - pen.herds.reduce((sum, h) => sum + Math.min(2, h.adults + h.young), 0);
  for (const [i, kind] of livestock.entries()) {
    const herd = pen.herds.find(h => h.type === kind);
    add('lure', '圈里还缺' + names[kind], 2 - (herd?.adults ?? 0), 2, kind, 1 - i * P.speciesStep);
    if (herd && herd.ready >= 2) add('breed', '圈里的' + names[kind] + '能繁殖了', Math.min(room - reserved, Math.floor(herd.ready / 2)), 1, kind);
  }
}

const rail = new RegExp('^minecraft:' + wooden + '_fence$', 'u');
const gate = new RegExp('^minecraft:' + wooden + '_fence_gate$', 'u');
const penWork: Source = (c, n, offer) => {
  const { obs, inv, memory, ctx, isBlocked, rangeHome } = c;
  if (isBlocked('build_pen')) return;
  const have = (re: RegExp) => count.any(inv, Object.keys(inv).filter(id => re.test(id)));
  const rails = Math.max(0, (obs.pen?.missing ?? 17) - have(rail));
  const gates = Number((obs.pen?.gateMissing ?? true) && !have(gate));
  if (!rails && !gates) {
    if (rangeHome > P.local) return;
    offer(call('home_project', 'build_pen', { skill: 'build_pen', args: { ...xyz(memory.home.inside!), ...(memory.home.bed && { bed: memory.home.bed }) } },
      obs.pen ? '修好动物圈' : '围栅栏、装门', n.why, 26));
    return;
  }
  const sets = Math.ceil(rails / 3), sticks = sets * 2 + gates * 4;
  const wood = planksWood(inv, rails ? 4 : 2);
  const planks = sets * 4 + gates * 2 + Math.max(0, Math.ceil((sticks - count.sticks(inv)) / 4)) * 2;
  const missing = { planks: Math.max(0, planks - count.planks(inv)), sticks: Math.max(0, sticks - count.sticks(inv)) };
  const prep = nextStep('stick', sticks, inv, ctx) ?? (!wood ? nextStep('planks', count.planks(inv) + planks, inv, ctx) : null);
  if (prep) return gatherWood(c, n, offer, prep, missing);
  if (rangeHome > P.local) return;
  if (!ctx.tableNearby) offer(returnForTable(obs, memory, ctx, n.why, 26), missing);
  else if (wood) {
    const item = 'minecraft:' + wood + (rails ? '_fence' : '_fence_gate');
    offer(fromStep('home_project', { call: { skill: 'craft', args: { item, count: rails || 1 } },
      label: rails ? '做木栅栏' : '做栅栏门' }, n.why, 26), missing);
  }
};

function gatherWood(c: Context, n: Need, offer: Parameters<Source>[2], prep: Step | null, missing: Record<string, number>) {
  const { obs, here, inv, memory, bed, health, food, rangeHome } = c;
  if (!prep) return;
  // A stockpile search near home may still be cooling down at a newly surveyed stand.
  if (rangeHome > P.local) {
    if ('call' in prep && prep.call.skill === 'chop_tree' && bed && here && rangeHome <= 120
        && memory.home.timberDay === obs.time.day && obs.time.timeOfDay < 6000 && memory.explore?.at
        && distance(here, memory.explore.at) <= P.approach && (obs.freeSlots ?? 0) >= 2
        && !obs.time.raining && !obs.threats?.length && health >= 16) offer(fromStep('home_project', prep, n.why, 26), missing);
  } else if ('blocked' in prep && prep.blocked === 'no_trees') {
    const { time } = obs;
    if (!bed || rangeHome > P.approach || time.timeOfDay >= 3600 || memory.home.timberDay === time.day
        || health < 18 || food < 16 || (obs.freeSlots ?? 0) < 2 || count.meals(inv) < 10 || obs.threats?.length || time.raining) return;
    const yaw = ((memory.explore?.yaw ?? 0) + P.turn) % 360;
    offer(call('home_project', 'explore', { skill: 'explore', args: { yaw, distance: 96, seekTrees: true } },
      n.id === 'meat' ? '去林边找烤肉的柴火' : '去林边找做栅栏的木料', n.why, 26), missing);
  } else offer(fromStep('home_project', prep, n.why, 26), missing);
}

function canScout({ bed, rangeHome, health, food, obs, inv, memory: { home } }: Context) {
  return bed && rangeHome <= P.approach && health >= 18 && food >= 16 && count.meals(inv) >= 10
    && !obs.threats?.length && !obs.time.raining && obs.time.tick - (home.scoutTick ?? -P.day) >= P.scoutInterval;
}

function findSeeds(c: Context, n: Need, offer: Parameters<Source>[2], seeds: number) {
  const { obs, here, inv, memory, ctx, isBlocked } = c;
  if (!here || !memory.home.inside || !obs.pen?.closed || !obs.forage || c.rangeHome > P.shore
      || obs.threats?.length || (obs.freeSlots ?? 0) < 1) return;
  if (obs.forage.seeds) {
    if (!isBlocked('mine:grass')) offer(fromStep('farm', nextStep('seeds', count.seeds(inv) + seeds, inv, ctx),
      n.id === 'expand' ? n.why : '给鸡备点麦种，也留下播种的份', 26), { seeds });
  } else if (canScout(c) && !isBlocked('explore') && !isBlocked('mine:grass')) {
    const heading = ((memory.explore?.yaw ?? 0) + P.turn) % 360;
    const course = pastureCourse(here, memory.home.inside, heading, obs, memory, P.local);
    offer(call('farm', 'herd:scout', { skill: 'explore', args: { ...course, distance: P.local, seekForage: true } },
      '去草坡找麦种', n.why, 23), { seeds });
  }
}

export const yard: Source = (c, n, offer) => {
  const { obs, here, memory, inv, ctx, input, health, food, farmPaused, isBlocked } = c;
  const { pen, time } = obs, { farm, home } = memory;
  if (input.ownerFresh || input.request || c.justHurt || !here || !home.inside || obs.afloat || health < P.health
      || food < P.hunger || time.timeOfDay >= HUT_BY || obs.plan && ['confirmed', 'running'].includes(obs.plan.status)) return;
  if (n.id === 'expand') {
    if (!farm || farmPaused || c.movePlot || farm.expandDay === time.day || farm.tendedDay < time.day
        || isBlocked('farm') || distance(farm.centre, home.inside) > P.shore) return;
    if (count.seeds(inv) < 5) return findSeeds(c, n, offer, 5 - count.seeds(inv));
    if (!has.hoe(inv)) offer(fromStep('farm', farmHoeStep(inv, ctx), n.why, 26));
    else offer(call('farm', 'farm', { skill: 'farm', args: { ...fieldArgs(farm.centre, inv), expand: true,
      leaveRipe: true, till: Math.min(4, n.missing) } }, '给麦田添几行新苗', n.why, 26));
    return;
  }
  if (n.id === 'pen') return penWork(c, n, offer);
  if (!pen?.closed || !pen.herds) return;
  if (n.id === 'meat') {
    if (obs.threats?.length || (obs.freeSlots ?? 0) < 2 || !has.weapon(inv)) return;
    if (count.fuel(inv) < 1) {
      if (food >= 16) gatherWood(c, n, offer, nextStep('log', 1, inv, ctx), { fuel: 1 });
      return;
    }
    return localSupply(c, n, offer);
  }
  if (n.id === 'bedding') {
    if (woolColour(inv) || dyeBedWool(inv, ctx)) offer(returnForTable(obs, memory, ctx, n.why, 26)
      ?? fromStep('home_project', nextStep('bed', 1, inv, ctx), n.why, 26));
    else localSupply(c, n, offer);
    return;
  }
  const animal = n.animal!;
  const portions = count.any(inv, feed(animal).map(id => 'minecraft:' + id));
  const minimum = n.id === 'lure' ? 1 : animal === 'minecraft:chicken' ? 4 : 2;
  if (portions < minimum) {
    if (animal === 'minecraft:chicken') return findSeeds(c, n, offer, minimum - portions);
    if (c.rangeHome > P.local || obs.threats?.length || (obs.freeSlots ?? 0) < 1) return;
    if ((animal === 'minecraft:sheep' || animal === 'minecraft:cow') && inv['minecraft:hay_block'])
      offer(fromStep('farm', { call: { skill: 'craft', args: { item: 'minecraft:wheat', count: 9, stationary: true } },
        label: '拆一捆干草备饲料' }, n.why, 26), { wheat: minimum - portions });
    return;
  }
  if (n.id === 'breed') {
    if (count.food(inv) + c.reserve >= P.daily + (animal === 'minecraft:pig' ? 2 : 0))
      offer(call('farm', 'breed:' + animal, { skill: 'breed', args: { animal, ...xyz(pen.gate) } }, '喂两只' + names[animal], n.why, 26));
    return;
  }
  const range = c.bed && time.timeOfDay < 6000 && !time.raining && !obs.threats?.length && health >= 18
    && food >= 16 && count.meals(inv) >= 10 ? P.leadHome : P.herdRange;
  const target = obs.sightings?.filter(s => s.type === animal && distance(s.at, here) < P.herdRange && distance(s.at, pen.gate) < range)
    .sort((a, b) => distance(a.at, pen.gate) - distance(b.at, pen.gate))[0];
  if (target) {
    const avoid = pastureDetours(here, home.inside, obs, memory);
    offer(call('farm', 'lure:' + animal, { skill: 'lure', args: { animal, ...xyz(target.at), ...(avoid.length && { avoid }) } },
      '把' + names[animal] + '引回家', n.why, 26));
  } else if (canScout(c)) {
    const recent = animals(memory, time.tick).find(s => s.type === animal && s.tick > (home.scoutTick ?? 0)
      && s.tick <= time.tick && time.tick - s.tick < P.day && distance(s.at, pen.gate) < P.herdRange && distance(s.at, here) > P.local);
    const heading = recent ? yawToward(here, recent.at) : ((memory.explore?.yaw ?? 0) + P.turn) % 360;
    const course = pastureCourse(here, home.inside, heading, obs, memory, P.shore);
    if (isBlocked('explore')) {
      // A repeated wool landing is not a failed walk. Exclude it from this trip without dropping any hazards.
      const last = memory.blocked.explore?.revisit;
      if (!last || distance(last, here) <= P.local || course.avoid?.length === 4) return;
      (course.avoid ??= []).push(xyz(last));
    }
    offer(call('farm', 'herd:scout', { skill: 'explore', args: { ...course, distance: P.shore, herd: animal } },
      '去草地找' + names[animal], n.why, 23));
  }
};

export const localSupply: Source = ({ obs, inv, input, here }, n, offer) => {
  const { pen } = obs;
  if (!here || !pen?.closed || !pen.herds || input.request || input.ownerFresh || distance(here, pen.gate) > P.far) return;
  const wool = n.id === 'bed' || n.id === 'bedding', args = { herd: true, ...xyz(pen.gate) };
  if (wool && pen.herds.some(h => h.wool)) {
    if (inv['minecraft:shears']) offer(call('home_project', 'pen:shear', { skill: 'shear', args }, '到圈里剪羊毛', n.why, 33));
    else if ((inv['minecraft:iron_ingot'] ?? 0) >= 2 + (n.id === 'bedding' ? gearIngots(inv) : 0))
      offer(fromStep('home_project', { call: { skill: 'craft', args: { item: 'minecraft:shears', count: 1 } },
        label: '做一把剪羊毛的剪刀' }, n.why, 30));
    if (inv['minecraft:shears']) return;
  }
  const spare = pen.herds.find(h => h.adults > 2 && (!wool || h.type === 'minecraft:sheep' && h.wool));
  if (spare) offer(call(wool ? 'home_project' : 'get_food', 'pen:meat', { skill: 'hunt',
    args: { ...args, ...(wool && { wool }), count: 1, animals: [spare.type] } },
    wool ? '留下一对，从圈里取羊毛和肉' : '留下一对，从圈里取肉', n.why, 30), {}, P.daily);
};
