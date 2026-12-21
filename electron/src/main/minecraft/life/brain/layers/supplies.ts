import { gardenField, leafStep } from '../../field';
import { shelteredGrain } from '../../granary';
import type { Intention } from '../common';
import { call } from '../common';
import { fromStep } from '../search';
import type { Context } from '../context';
export function supplies(context: Context): Intention | null {
  const { input, obs, memory, now, indoors, ctx, isBlocked, needsFood } = context;
  if (needsFood && indoors && !input.request && !input.ownerFresh) {
    const supplies = shelteredGrain(memory, obs, isBlocked);
    if (supplies) return call('get_food', supplies.key, supplies.call, supplies.label, '先用手边的存粮', 81);
    if (!input.recentHurt || now - input.recentHurt.at > 20_000 || input.recentHurt.cause === 'starve') {
      const plot = gardenField(memory, obs, ctx);
      if (plot) return call('farm', plot.key, { skill: 'farm', args: plot.args }, plot.label, '没有存粮，沿高地短路往返', 87);
      const garden = fromStep('farm', leafStep(memory, obs, ctx), '麦种用完了，附近还有草地', 87);
      if (garden) return garden;
    }
  }
  return null;
}
