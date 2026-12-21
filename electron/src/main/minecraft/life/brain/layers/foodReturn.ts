import { distance } from '../../protocol';
import { HEALED } from '../../safety';
import { nearbyFood } from '../../field';
import type { Intention } from '../common';
import { isDusk, fear, call } from '../common';
import { shortOnDaylight } from '../search';
import { shelteredCraft } from '../projects';
import type { Context } from '../context';
export function foodReturn(context: Context): Intention | null {
  const { food, obs, memory, inv, health, indoors, ctx, isBlocked, night, needsFood, outside } = context;
  // Count the walk back before starting another search. A single 64-block leg
  // can carry her past the usual 160-block boundary and out of daylight.
  if (needsFood && !night && memory.home.builtAt && !memory.home.repair && memory.home.inside && obs.at) {
    const inside = memory.home.inside, away = distance(inside, obs.at);
    const fragile = health < HEALED || food <= 5;
    const late = isDusk(obs, fear(memory, 'night')) || shortOnDaylight(obs, away);
    const turn = fragile && away >= 96 && !nearbyFood(obs);
    if (late || turn) {
      if (indoors) return shelteredCraft(obs, memory, ctx, inv)
        ?? call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '留在家里，明早再找吃的', 81);
      const [x, y, z] = inside;
      if (!isBlocked('shelter:hut'))
        return call('go_home', 'shelter:hut', { skill: 'go_to', args: { x, y, z, reach: 0 } },
          late ? '赶在天黑前回家' : '回小屋歇脚', '给返程留出时间和体力', 82);
      if (late && outside && away > 32 && !obs.afloat && !isBlocked('dig_in'))
        return call('shelter', 'dig_in', { skill: 'dig_in' }, '在途中找地方过夜', '回家的路不通，先找掩护', 82);
      if (late) return call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 80 } }, '暂时歇脚', '等一会儿再试着回家', 81);
    }
  }
  return null;
}
