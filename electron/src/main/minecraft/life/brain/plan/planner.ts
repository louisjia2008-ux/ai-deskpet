import { animals } from '../../map-memory';
import { count, HUT_BLOCKS, nextStep, woolColour } from '../../items';
import { distance } from '../../protocol';
import { call, type Intention } from '../common';
import type { Context } from '../context';
import { HUT_BY } from '../projects';
import { exploreFor, fromStep, withSearch } from '../search';
import { estimate, trip, type Method } from './estimate';
import { ledger, type Need } from './ledger';
import { methods } from './methods';
import { P } from './priors';
import { veto } from './shield';

function fallback(c: Context, n: Need): Intention | string {
  const { memory, inv, input, obs, isBlocked } = c;
  if (input.request || input.ownerFresh) return '先陪主人';
  if (!c.here || c.health < P.health || c.justHurt || obs.afloat || obs.threats?.length) return '先等周围安全';
  if (n.id === 'hut' && !memory.home.builtAt && memory.home.origin && !c.bed && c.rangeHome > P.site
      && (isBlocked('go_home:hut') || isBlocked('go_home')) && !isBlocked('build_hut')
      && count.building(inv) + count.logs(inv) * P.boards >= HUT_BLOCKS && count.doors(inv)) {
    const prep = nextStep('building', HUT_BLOCKS, inv, c.ctx);
    if (prep) return fromStep('home_project', prep, '旧工地走不通，备料在附近重新盖屋', 45) ?? '暂时备不齐建材';
    return call('home_project', 'build_hut', { skill: 'build_hut', args: {} }, '就近另选工地', '旧工地走不通，材料够重新盖屋', 45);
  }
  if (obs.time.timeOfDay >= HUT_BY) return '天色晚了，先不探路';
  if (n.id === 'bed' && !memory.home.builtAt) return '先找地方盖屋';
  if (n.id === 'food' && count.food(inv) >= P.daily) return '随身还有一天口粮，等收成';
  const timber = n.id === 'bed' && woolColour(inv);
  if (n.id === 'bed' && (c.bedInHand || timber && count.planks(inv) >= P.bedBoards)) return '等能回家再安床';
  if (isBlocked('explore')) return '刚探过路，稍后再试';
  const reason = n.id === 'food' ? 'no_food_animals' : n.id === 'bed' ? 'no_sheep' : n.id === 'sword' ? 'no_stone' : 'no_trees';
  if (memory.home.builtAt && !count.food(inv) && n.id !== 'food') return '先备好路上的口粮';
  if (memory.home.builtAt && !timber) return exploreFor(reason, n.why, 30, 'home_project') ?? '暂时不能再远行';
  // The service turns the saved bearing on failure. Sweep a new sector after a fruitless arrival too.
  const yaw = ((memory.explore?.yaw ?? 0) + P.turn) % 360;
  const seekTrees = !!timber || reason === 'no_trees';
  return call(timber ? 'home_project' : 'explore', 'explore', { skill: 'explore', args: { yaw, distance: P.local, seekTrees } },
    seekTrees ? '换个方向找树林' : '换个方向找草地', n.why, 30);
}

export function plan(c: Context, explain?: (why: string) => void): Intention | null {
  return withSearch(c.input, () => {
    let best: Intention | null = null, value = 0;
    const reasons = new Set<string>();
    const consider = (m: Method, retry = false) => {
      const stop = c.isBlocked(m.action.key) ? '刚试过，稍后再去' : veto(c, m.action, m.trip);
      const utility = stop ? 0 : estimate(c, m, retry).utility;
      if (retry && utility <= 0) reasons.add(stop ?? '路途消耗太大');
      if (utility > value) { best = m.action; value = utility; }
    };
    const needs = ledger(c);
    for (const n of needs) {
      if (n.tier !== 3) for (const m of methods(c, n)) consider(m);
    }
    if (!best) for (const n of needs) {
      if (n.tier !== 1 || n.id === 'return') continue;
      // A failed forest search can still leave several independent routes to visible land.
      if (n.id === 'hut' && !c.home && c.here && (c.memory.blocked.explore?.count ?? 0) > 1 && c.isBlocked('explore') && c.isBlocked('chop_tree')
          && !c.isBlocked('go_to') && !c.input.request && !c.input.ownerFresh && !c.justHurt
          && c.health >= P.health && !c.obs.threats?.length && !c.obs.afloat && c.obs.time.timeOfDay < HUT_BY) {
        for (const { at, tick, type } of animals(c.memory, c.obs.time.tick)) {
          const range = distance(at, c.here), age = c.obs.time.tick - tick;
          if (age < 0 || age > P.day || range <= P.approach || range > P.shore || at[1] < c.here[1]) continue;
          const [x, y, z] = at;
          const action = call('explore', 'goto:sighting:' + type, { skill: 'go_to', args: { x, y, z, reach: P.near } },
            '去见过动物的地方', '附近没有能砍的树，去那边找落脚点', 30);
          consider({ need: n, action, trip: trip(c, action), materials: { timber: 1 }, units: n.missing }, true);
        }
      }
      const action = fallback(c, n);
      if (typeof action === 'string') reasons.add(action);
      else {
        // A scouting leg locates a possible meal. It cannot refill a three-day pantry.
        const food = n.id === 'food';
        consider({ need: n, action, trip: trip(c, action), materials: food ? { food: P.daily } : {},
          units: food ? P.daily : n.missing }, true);
      }
    }
    if (!best) for (const n of needs) {
      if (n.tier === 3) for (const m of methods(c, n)) consider(m);
    }
    if (!best && reasons.size) explain?.('暂时没法换地方：' + [...reasons].join('、'));
    return best;
  });
}
