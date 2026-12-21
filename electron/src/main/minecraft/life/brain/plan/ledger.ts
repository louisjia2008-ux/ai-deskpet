import { count, has } from '../../items';
import type { FocusKey } from '../../memory';
import { currentMine, equipped } from '../../mining';
import { trailTimber, woolRange } from '../../pastures';
import { distance, type Livestock } from '../../protocol';
import type { Context } from '../context';
import { diamondGoal, emptyBucket, gearIngots, ingots, nextGear } from './gear';
import { yardNeeds } from './husbandry';
import { P } from './priors';

type Goal = 'hut' | 'bed' | 'pick' | 'sword' | 'food' | 'field' | 'bake' | 'cook' | 'furnish' | 'wood'
  | 'pen' | 'lure' | 'breed' | 'bedding' | 'meat' | 'expand'
  | 'store' | 'stone' | 'shears' | 'iron' | 'gear' | 'diamond' | 'station' | 'renovate' | 'visit' | 'return';
export interface Need { id: Goal; tier: 1 | 2 | 3; urgency: number; why: string; missing: number; animal?: Livestock }

export function lineOf(n: Need, c: Context): FocusKey | undefined {
  if (n.tier !== 3) return;
  if (n.id === 'iron' && gearIngots(c.inv) > ingots(c.inv)) return 'gear';
  if (n.id === 'diamond') return 'gear';
  if (n.id === 'gear' || n.id === 'expand' || n.id === 'renovate') return n.id;
  if (['pen', 'lure', 'breed', 'bedding', 'meat'].includes(n.id)) return 'animals';
  return undefined;
}

export const surplusRock = ({ memory, inv }: Context) => currentMine(memory)
  ? ['andesite', 'diorite', 'granite', 'tuff', 'cobbled_deepslate', 'dirt', 'terracotta', 'sandstone']
    .map(id => 'minecraft:' + id).filter(id => (inv[id] ?? 0) >= P.spoil) : [];

export function ledger(c: Context): Need[] {
  const { obs, memory, inv, needsBed, reserve, bread, grain, evening } = c;
  const { home, farm, production, places } = memory, needs: Need[] = [];
  const add = (id: Goal, tier: Need['tier'], why: string, gap: number | boolean, target = 1, outstanding = Number(gap)) => {
    const missing = Number(gap);
    if (missing > 0) needs.push({ id, tier, why, missing, urgency: Math.min(1, outstanding / target) });
  };
  const stock = count.food(inv) + reserve, meals = P.days * P.daily;
  const tools = has.pickaxe(inv), raw = count.rawMeat(inv);
  if (!home.builtAt && home.origin && home.facing && !home.repair)
    needs.push({ id: 'hut', tier: 1, why: '补齐材料盖完小屋', missing: home.remaining ?? 1,
      urgency: 1 + Math.min(1, obs.time.timeOfDay / 12000) });
  else add('hut', 1, home.repair ? '小屋需要修补' : '还没有自己的家', !!home.repair || !home.builtAt && !!(needsBed || home.origin));
  add('bed', 1, home.campBed ? '要把临时床换成家里的床' : '小屋里还没有床', !!needsBed);
  add('pick', 1, '需要一把还能用的镐子', !tools);
  add('sword', 1, '晚上会有怪物，想要一把剑', !has.sword(inv));
  add('food', 1, '存粮还不够三天', meals - stock, meals);
  add('return', 1, '离家太远了', !!evening && !!obs.at && distance(obs.at, evening) > woolRange(obs, memory));
  if (!farm) add('field', 2, '想开一块田', meals + P.daily - Math.min(stock, meals), meals + P.daily);
  else if (farm.tendedDay < obs.time.day) {
    const due = (obs.time.day - farm.tendedDay) / P.harvest;
    add('field', 2, '早上去看看庄稼', Math.max(due, 1 - (farm.growing ?? 0) / P.rows, 1 - stock / meals));
  }
  if (farm && home.builtAt && (reserve < P.pantry || bread < P.daily))
    add('bake', 2, '把收成做成口粮', P.loaves - bread, P.loaves);
  if (raw >= P.batch || !stock) add('cook', 2, '把生肉烤熟存着', raw, P.daily);
  add('furnish', 2, '小屋里还缺家具', !!home.builtAt && (!home.chest || !home.furnace));
  if (!c.justHurt && !c.input.ownerFresh && !c.input.request && trailTimber(obs, memory))
    add('wood', 2, '找羊途中只补一棵树的木料', P.haul, P.haul);
  else if (home.chest) add('wood', 2, '家里的木头不多了', P.timber - count.logs(inv) - count.planks(inv) / P.boards, P.timber);
  const stack = grain || (inv['minecraft:cobblestone'] ?? 0) > P.spoil || surplusRock(c).length;
  add('store', 2, '给下次收成前留一份储备', stack ? 1 : reserve < P.pantry ? (bread - P.daily) / (P.pantry - reserve) : 0);
  add('stone', 2, '想要一把更好的镐子', tools && !has.stonePickaxe(inv));
  add('shears', 3, '先备好剪刀再找羊', !!needsBed && !inv['minecraft:shears']);
  yardNeeds(c, needs);
  // Iron goes to her own gear first, then to the hopper line.
  const gear = nextGear(inv), owed = gearIngots(inv);
  if (emptyBucket(inv)) add('gear', 3, '水桶还空着', true);
  else if (gear) add('gear', 3, `想要一件${gear.name}`, ingots(inv) >= gear.ingots);
  // One shift brings back at most a hopper line's worth, so the gap is counted per trip.
  const short = owed - ingots(inv), metal = ingots(inv) - owed + P.hopper * (inv['minecraft:hopper'] ?? 0);
  if (short > 0) add('iron', 3, '攒铁做装备', Math.min(P.iron, short), P.iron);
  else add('iron', 3, '给下矿和做漏斗备料', P.iron - metal, P.iron);
  const gems = !c.input.request && !c.input.ownerFresh && equipped(obs) && diamondGoal(inv);
  if (gems) {
    // Price the outstanding tools by trips, but turn back as soon as the next recipe is ready.
    if (gems.short) add('diamond', 3, `攒钻石做${gems.next.name}`, gems.short, P.diamonds, gems.debt);
    else add('diamond', 3, `材料够做${gems.next.name}了`, true);
  }
  add('station', 3, '看看做好的装置能不能用', !!production && (!!production.smelter && (!production.smelterRuns || !!inv['minecraft:raw_iron'])
    || !!production.collector && !production.collectorRuns));
  add('renovate', 3, '住得久了，收拾一下屋外', !!home.builtAt);
  add('visit', 3, '附近多了一个地方', places.some(place => !place.visited));
  const focus = memory.focus;
  if (focus && focus.day === obs.time.day && !c.input.ownerFresh && !c.input.request)
    for (const n of needs) if (lineOf(n, c) === focus.key) n.urgency = Math.min(P.focus, n.urgency * P.focus);
  return needs;
}
