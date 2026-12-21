import { count } from '../../items';
import { recoveryStep } from '../../safety';
import type { Intention } from '../common';
import { call } from '../common';
import type { Context } from '../context';
export function recovery(context: Context): Intention | null {
  const { food, memory, inv, health, isBlocked, night, safety, back } = context;
  // Badly hurt, or hurt by something out of sight: eat and lie low until healed.
  const recovery = recoveryStep(safety);
  if (recovery) return recovery;
  // 2. Eat when hungry, find food when there is none.
  if (food <= 6 && count.food(inv) > 0) return call('eat', 'eat', { skill: 'eat' }, '吃东西', '饿得厉害', 88);
  // Hurt: health only comes back on a nearly full stomach.
  if (health < 14 && food < 18 && count.food(inv) > 0 && !isBlocked('eat')) return call('eat', 'eat', { skill: 'eat' }, '吃东西回血', '受伤了，吃饱才能慢慢好起来', 62);
  if (memory.home.builtAt && health < 18 && food < 18 && count.meals(inv) >= 12 && !isBlocked('eat') && !night)
    return call('eat', 'eat', { skill: 'eat' }, '吃点东西养伤', '把体力恢复好再出门', 62);
  if (food <= 14 && count.food(inv) > 0 && !night) return call('eat', 'eat', { skill: 'eat' }, '吃东西', '有点饿了', 60);
  if (back) return back;
  return null;
}
