import { distance } from '../../protocol';
import type { Intention } from '../common';
import { restingAtHome, call } from '../common';
import { shortOnDaylight } from '../search';
import type { Context } from '../context';
export function stalled(context: Context): Intention | null {
  const { obs, memory, isBlocked, night, escape, bed, evening } = context;
  // Stuck: a long while by day with nothing done (the service keeps count). Change course, harder each time:
  // set off somewhere new, then dig her way out (off a spire, out of a hollow), then somewhere new again.
  const stall = memory.stall?.level ?? 0;
  if (stall > 0 && !night && !isBlocked('unstick') && !restingAtHome(obs, memory)
      && !obs.time.thundering && !obs.threats?.length
      && !shortOnDaylight(obs, 96 + (evening && obs.at ? distance(evening, obs.at) : 0), !!memory.home.builtAt)) {
    if (stall % 2 === 1 || isBlocked('dig_out'))
      return call('explore', 'unstick', { skill: 'explore', args: { yaw: Math.round(((memory.explore?.yaw ?? 0) + 90 * stall) % 360), distance: 96,
        ...(!bed && !memory.home.origin && !memory.home.builtAt ? { seekTrees: true } : {}) } },
        '换个地方看看', '在这里好久没做成事了', 48);
    return call('dig_out', 'unstick', { skill: 'dig_out', args: escape }, '想办法离开这里', '在这里好久没做成事了', 48);
  }
  return null;
}
