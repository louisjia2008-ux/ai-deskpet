import { distance } from '../../protocol';
import type { Intention } from '../common';
import { MINUTE, call } from '../common';
import type { Context } from '../context';
export function company(context: Context): Intention | null {
  const { input, obs, memory, now, isBlocked, night, bed } = context;
  // 5. The owner: go and say hello when they arrive, keep them company for a while.
  const owner = obs.owner;
  const sameWorld = owner && obs.dimension && owner.dimension === obs.dimension && owner.distance !== undefined;
  if (sameWorld && owner.mode !== 'spectator' && (owner.distance ?? 999) < 96) {
    const greetedLongAgo = !memory.lastGreeted || now - Date.parse(memory.lastGreeted) > 30 * MINUTE;
    if ((input.ownerFresh || greetedLongAgo) && !isBlocked('greet'))
      return call('greet', 'greet', { skill: 'follow', args: { distance: 3, ticks: 20 * 20 } }, '去找你', '你来了', 55);
    if ((owner.distance ?? 999) < 24 && !night && !isBlocked('company') && memory.mood > 0.3)
      return call('company', 'company', { skill: 'follow', args: { distance: 4, ticks: 20 * 60 } }, '陪着你', '你在附近', 30);
  }
  if (bed && memory.home.builtAt && obs.at && distance(bed, obs.at) <= 32 && (obs.wornPicks ?? 0) >= 2
    && !isBlocked('repair:picks') && obs.task?.skill !== 'prospect_iron')
    return call('tools', 'repair:picks', { skill: 'repair_picks' }, '把同材质的旧镐合起来', '修一修还能用，也能空出背包', 51);
  return null;
}
