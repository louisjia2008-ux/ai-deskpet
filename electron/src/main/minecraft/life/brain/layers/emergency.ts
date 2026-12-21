import { count } from '../../items';
import { dangerStep } from '../../safety';
import type { Intention } from '../common';
import { blocked, call } from '../common';
import { requestStep } from '../requests';
import type { Context } from '../context';
export function emergency(context: Context): Intention | null {
  const { input, food, obs, memory, now, inv } = context;
  // A failed trip to shore must not turn into two hundred ticks of resting underwater.
  if (obs.afloat && (obs.air ?? 300) <= 220)
    return call('dig_out', 'dig_out', { skill: 'dig_out' }, '先浮上去换气', '水下快没气了', 101);
  const hurt = input.recentHurt;
  if (obs.inLava || obs.onFire || (hurt && now - hurt.at < 3000 && /^(lava|onFire|inFire|fire)$/i.test(hurt.cause ?? '')))
    return call('flee', 'flee:heat', { skill: 'flee', args: {} }, '离开烫伤的地方', '先避开火和岩浆', 101);
  // Coordinates in the overworld must never be reused for sleep, construction or retreat in another dimension.
  if (obs.dimension && obs.dimension !== 'minecraft:overworld') {
    const danger = dangerStep({ obs, memory, now, isBlocked: blocked(memory, now), refuge: null, home: null,
      indoors: false, night: false, recentHurt: input.recentHurt ?? null });
    if (danger) return danger;
    if (food <= 14 && count.food(inv) > 0) return call('eat', 'eat', { skill: 'eat' }, '吃东西', '在外面也要吃饱', 88);
    if (input.request?.kind === 'scout') {
      const step = requestStep(input.request, obs, memory, now);
      if (step && !('blocked' in step)) return step;
    }
    return call('rest', 'survey_wait', { skill: 'rest', args: { ticks: 80 } }, '在附近等你', '这里不能用主世界的床，等你指路', 30);
  }
  return null;
}
