import { distance } from '../../protocol';
import type { Intention } from '../common';
import { call } from '../common';
import { idleAtHut } from '../projects';
import type { Context } from '../context';
export function idle(context: Context): Intention {
  const { input, obs, home, isBlocked, night, bed } = context;
  // 9. Nothing needs doing: stroll near home, or wait out the night.
  if (night) return call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '待着休息', bed ? '睡不着，先待一会儿' : '没有床，等天亮', 5);
  // Strolling "near home" from far away (after dying, after a long search) means walking home first.
  if (home && obs.at && (distance(obs.at, home) > 13 || Math.abs(obs.at[1] - home[1]) > 6)) {
    if (isBlocked('go_home') || isBlocked('go_home:hut')) return call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '歇一会儿', '离家远，等回家的路通了再走', 5);
    return call('go_home', 'go_home', { skill: 'go_to', args: { x: home[0], y: home[1], z: home[2], reach: 4 } }, '回家', '离家有点远', 12);
  }
  const idle = idleAtHut(input);
  if (idle) return idle;
  if (isBlocked('wander') || obs.threats?.length)
    return call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '歇一会儿', '附近暂时不适合散步', 5);
  const around = home ?? obs.at ?? null;
  return call('wander', 'wander', { skill: 'wander', args: around ? { x: around[0], y: around[1], z: around[2], radius: 10 } : { radius: 10 } }, '在家附近走走', '没什么急事', 10);
}
