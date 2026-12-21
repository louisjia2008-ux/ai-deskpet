import { distance } from '../../protocol';
import type { Intention } from '../common';
import { call } from '../common';
import { requestStep } from '../requests';
import type { Context } from '../context';
export function requests(context: Context): Intention | null {
  const { input, obs, memory, now, ctx, isBlocked, needsFood, batch, ticket } = context;
  // A real receipt survives a flight or a server shutdown. It is never inferred
  // from a furnace containing something. Avoid preempting her own cooking.
  if (batch && obs.at && distance(obs.at, batch) <= 40 && !isBlocked('furnace:collect')
    && obs.task?.skill !== 'smelt' && (obs.freeSlots ?? 1) > 0) {
    const [x, y, z] = batch;
    return call('cook', 'furnace:collect', { skill: 'smelt_collect', args: { x, y, z } }, '取回上次留在炉里的东西', '上次还没拿到成品', 76);
  }
  if (ticket && obs.at && distance(ticket.chest, obs.at) <= 32 && !isBlocked('station:resume')
    && (obs.freeSlots ?? 1) > 0 && obs.task?.skill !== 'station_run') {
    const [x, y, z] = ticket.chest;
    return call('tools', 'station:resume', { skill: 'station_run', args: { x, y, z, smelter: ticket.smelter, resume: true } },
      '回装置旁取货', '上次还有材料在里面', 76);
  }
  // Postpone non-urgent work while she has neither reserves nor enough
  // hunger for natural healing. Keep a user's explicit food request usable.
  // 4. What the owner asked for.
  if (input.request && (!needsFood || input.request.kind === 'farm')) {
    const step = requestStep(input.request, obs, memory, now, ctx);
    if (step && !('blocked' in step)) return step;
  }
  return null;
}
