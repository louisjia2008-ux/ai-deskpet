import { distance } from '../../protocol';
import { woolOutingOver } from '../../pastures';
import type { Intention } from '../common';
import { NIGHT_START, DUSK, isDusk, fear, call } from '../common';
import { shelteredCraft, putAway } from '../projects';
import type { Context } from '../context';
export function storage(context: Context): Intention | null {
  const { input, obs, memory, inv, indoors, ctx, isBlocked, night, bed, grain, evening } = context;
  // 6. Store things when her pockets are full.
  if (grain && (obs.freeSlots ?? 36) <= 6)
    return call('store', grain.key, grain.call, grain.label, '腾出背包，留够吃饭和播种用的', 51);
  if (!input.request && (obs.freeSlots ?? 36) <= 6) {
    const space = putAway(obs, memory, isBlocked, false);
    if (space) return space;
  }
  // Once back at dusk, don't set off in search of sheep or timber again before nightfall.
  // Even the last local tree may require a detour down a cliff and back up.
  if (!input.request && !input.ownerFresh && !night && memory.home.builtAt && !memory.home.repair
      && memory.home.inside && obs.at && obs.time.timeOfDay >= DUSK - 1500 && obs.time.timeOfDay < NIGHT_START
      && distance(obs.at, memory.home.inside) <= 96) {
    if (indoors) return shelteredCraft(obs, memory, ctx, inv)
      ?? call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '天色晚了，明天再出门', 58);
    if (!isBlocked('go_home')) {
      const [x, y, z] = memory.home.inside;
      return call('go_home', 'go_home', { skill: 'go_to', args: { x, y, z, reach: 0 } }, '趁天亮回屋', '留出绕路回家的时间', 58);
    }
  }
  if (evening && obs.at && isDusk(obs, fear(memory, 'night')) && distance(obs.at, evening) <= 12) {
    if (distance(obs.at, evening) > 2.5 && !isBlocked('go_home'))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 2 } }, '进屋', '天快黑了', 58);
    return call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '天快黑了，明天再出门', 58);
  }
  // A distant old save can lack a return trail. Near home the spent daily allowance only
  // rules out another wool expedition. pastureReturn above handles an actual trip.
  if (!input.request && !bed && evening && obs.at && !night && woolOutingOver(obs, memory)
      && distance(obs.at, evening) > 96 && !isBlocked('go_home'))
    return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 2 } },
      '把找到的材料带回去', '留出回家的时间和食物', 56);
  return null;
}
