import { count } from '../../items';
import { canPlantNow, compostStep, nearbyFood, regrowStep } from '../../field';
import { lightStep } from '../../renovation';
import { baleStep } from '../../granary';
import type { Intention } from '../common';
import { call } from '../common';
import { fromStep } from '../search';
import { shelteredCraft, putAway, replaceBench, firstField } from '../projects';
import type { Context } from '../context';
export function housekeeping(context: Context): Intention | null {
  const { input, obs, memory, inv, indoors, ctx, isBlocked, night, farmPaused, movePlot, needsFood, justHurt, pantry, reserve, nearPantry, grain } = context;
  if (obs.freeSlots === 0 && !input.request && !input.ownerFresh && !justHurt) {
    const space = putAway(obs, memory, isBlocked, true);
    if (space) return space;
  }
  if (pantry && nearPantry && reserve > 0 && count.food(inv) === 0 && !isBlocked('pantry:take'))
    return call('get_food', 'pantry:take', { skill: 'chest_take', args: { x: pantry[0], y: pantry[1], z: pantry[2], items: ['minecraft:bread'], count: Math.min(3, reserve) } },
      '回家拿面包', '身上没有吃的了', 72);
  if (grain?.take) return call('get_food', grain.key, grain.call, grain.label, '先用家里存下的粮食和麦种', 71);
  if (indoors && !night && !input.request && !input.ownerFresh && !justHurt && !needsFood) {
    const light = fromStep('home_project', lightStep(memory, obs, ctx), '出门前把小屋照亮', 61);
    if (light) return light;
    const bench = replaceBench(obs, memory, inv, ctx);
    if (bench) return bench;
  }
  if (movePlot && !farmPaused && indoors && memory.home.inside && memory.farm?.terraceDay !== obs.time.day
      && !input.request && !input.ownerFresh && !obs.owner && !obs.plan && !justHurt && !obs.afloat && !obs.sleeping
      && !night && obs.time.timeOfDay >= 500 && !obs.time.thundering && !obs.time.raining && obs.threats?.length === 0
      && !isBlocked('farm:terrace') && !isBlocked('farm') && canPlantNow(inv, obs) && !nearbyFood(obs)
      && !count.rawMeat(inv) && (inv['minecraft:wheat'] ?? 0) < 3 && !inv['minecraft:hay_block']) {
    const [x, y, z] = memory.home.inside;
    return call('farm', 'farm:terrace', { skill: 'farm', args: { x, y: y - 1, z, localPlot: true, till: 8 } },
      '在家附近重新播种', '坡下的田已经空了，找一块能安全往返的地', 71);
  }
  if (!input.request && !night && !input.ownerFresh && !justHurt) {
    // Once a bale has been opened, bake before trying to put unrelated
    // items away. The chest may be full and she may have just one free slot.
    if (!count.food(inv) && (inv['minecraft:wheat'] ?? 0) >= 3 && (obs.freeSlots ?? 36) <= 6 && !obs.threats?.length) {
      const bake = shelteredCraft(obs, memory, ctx, inv);
      if (bake) return bake;
    }
    const bale = baleStep(memory, obs);
    if (bale && 'call' in bale && (!grain || bale.call.args?.item === 'minecraft:wheat')) {
      const open = bale.call.args?.item === 'minecraft:wheat';
      const step = fromStep(open ? 'get_food' : 'store', bale, open ? '用储备的小麦做口粮' : '腾出背包，留足做面包的小麦', open ? 70 : 51);
      if (step) return step;
    }
  }
  if (!input.request && !night && !input.ownerFresh && !justHurt && !nearbyFood(obs)
      && (count.food(inv) > 0 || !count.rawMeat(inv) && (inv['minecraft:wheat'] ?? 0) < 3)) {
    const compost = fromStep('farm', compostStep(memory, obs, ctx), '留足播种的麦种，再做骨粉', needsFood ? 70 : 32);
    if (compost) return compost;
  }
  if (!input.request && !night && !memory.farm) {
    if (!input.ownerFresh && !justHurt && (!needsFood || !count.rawMeat(inv))) {
      const regrow = fromStep('farm', regrowStep(memory, obs, ctx), '附近的草没掉种子，先试试让草再长出来', needsFood ? 70 : 38);
      if (regrow) return regrow;
    }
    const start = firstField(obs, memory, ctx, needsFood);
    if (start) return start;
  }
  return null;
}
