import { call } from '../common';
import { dangerStep } from '../../safety';
import { canRetreatOnTrail } from '../../mining';
import type { Intention } from '../common';
import type { Context } from '../context';
export function safety(context: Context): Intention | null {
  const { obs, memory, indoors, safety, back } = context;
  // 1. Safety first (see safety.ts): run from what she cannot beat, fight what she can, dig in when she can do neither.
  if (back && canRetreatOnTrail(memory, obs)) return back;
  let danger = dangerStep(safety);
  const hurt = safety.recentHurt;
  const reborn = hurt?.cause === 'respawn';
  const recent = hurt && (hurt.tick == null ? context.now - hurt.at < 3000 : obs.time.tick - hurt.tick < 100);
  const threatened = obs.threats?.some(t => !reborn || t.distance <= 10);
  if (recent && threatened && (reborn || /^(mob|arrow|trident|mobProjectile|indirectMagic|fireball)$/i.test(hurt.cause ?? ''))) {
    const shooter = obs.threats?.some(t => !t.hidden && /:(pillager|skeleton|stray|bogged)$/.test(t.type));
    if (indoors && shooter && memory.home.door && !context.isBlocked('fight') && context.health > 2)
      danger = call('fight', 'fight', { skill: 'fight', args: { radius: 20, giveUp: 2 } }, '避开射手', '先躲到墙后', 100);
    else if (context.isBlocked('flee:local') && context.isBlocked('flee') && !context.isBlocked('fight')
        && obs.task?.skill !== 'dig_in' && context.health > 2 && obs.threats?.some(t => !t.hidden && t.distance < 3 && t.type !== 'minecraft:creeper')
        && (!danger || ['rest', 'wander', 'sleep', 'dig_in'].includes(danger.call.skill)))
      danger = call('fight', 'fight', { skill: 'fight', args: { radius: 4, giveUp: 2 } }, '挡开怪物', '退路被堵住了，怪物就在身边', 100);
    else if ((reborn && !context.isBlocked('flee:local')) || !danger || ['rest', 'wander', 'sleep'].includes(danger.call.skill))
      danger = call('flee', 'flee:local', { skill: 'flee', args: {} }, '避开怪物', '附近还有危险', 100);
  }
  if (danger) {
    // A mob knocked back across her doorstep is no reason to open the
    // door or leave the house. Recheck from the room after each contact.
    if (indoors && danger.call.skill === 'fight' && memory.home.door) {
      const [x, y, z] = memory.home.door;
      danger.call.args = { ...danger.call.args, x, y, z, holdInside: true };
      danger.label = '守在屋里，关好门';
    }
    return danger;
  }
  return null;
}
