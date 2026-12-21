import { nextStep } from '../../items';
import { distance } from '../../protocol';
import { canStopForWool, pastureReturn, returnHazards } from '../../pastures';
import type { Intention } from '../common';
import { NIGHT_START, DUSK, isDusk, fear, call } from '../common';
import { huntKind, fromStep } from '../search';
import { repairStep } from '../projects';
import type { Context } from '../context';
export function returnHome(context: Context): Intention | null {
  const { input, obs, memory, inv, ctx, isBlocked, night, rangeHome, outside, justHurt, evening } = context;
  // Evening: walk home before it gets dark (earlier if she is afraid of the night), unless it is too far to make it.
  const backtrack = !night && !input.request && pastureReturn(memory, obs, isBlocked);
  if (backtrack) {
    if (!justHurt && !input.ownerFresh && canStopForWool(obs, memory)) {
      const step = nextStep('wool', 3, inv, ctx);
      if (step && 'call' in step && step.call.skill === 'craft' && step.call.args?.item === 'minecraft:shears'
          && (obs.freeSlots ?? 0) >= 2) {
        const shears = fromStep('home_project', step, '趁羊还在眼前，剪下羊毛后回家', 61);
        if (shears) {
          shears.call.args = { ...shears.call.args, stationary: true };
          return shears;
        }
      }
      if (step && 'call' in step && (step.call.skill === 'shear' || step.call.skill === 'hunt'
          && huntKind(step.call.args?.animals) === 'sheep')) {
        if (step.call.skill === 'hunt') step.call.args = { ...step.call.args, radius: 22 };
        const collect = fromStep('home_project', step, '回家前取下眼前的羊毛', 61);
        if (collect) return collect;
      }
    }
    const { at: [x, y, z], key, reach } = backtrack;
    const avoid = returnHazards(obs, memory, backtrack.at);
    return call('go_home', key, { skill: 'go_to', args: { x, y, z, reach, ...(avoid.length && { avoid }) } },
      key.startsWith('pasture:back:') ? '沿来时的路回家' : '把找到的材料带回去', '留出回家的时间和食物', 60);
  }
  if (!input.request && !night && memory.pastures?.returning && outside && !obs.afloat
      && obs.time.timeOfDay >= DUSK - 500 && rangeHome > 48 && !isBlocked('dig_in'))
    return call('shelter', 'dig_in', { skill: 'dig_in' }, '在途中找地方过夜', '天快黑了，明早再赶路', 61);
  if (isDusk(obs, fear(memory, 'night'))) {
    const mend = repairStep(inv, memory, obs, ctx, 59);
    if (mend && mend.key === 'repair_hut') return mend;
  }
  if (evening && obs.at && !night && !isBlocked('go_home')) {
    const away = distance(obs.at, evening);
    // Beyond one navigation leg reserve extra daylight for a detour around water.
    const longWay = away > 96 && obs.time.timeOfDay < NIGHT_START && obs.time.timeOfDay >= DUSK - Math.min(3000, Math.round(away * 10));
    if (away > 12 && (longWay || away < 200 && isDusk(obs, fear(memory, 'night'))))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: evening[0], y: evening[1], z: evening[2], reach: 4 } }, '往家走', longWay ? '离家远，趁天亮赶路' : '天快黑了', 58);
  }
  return null;
}
