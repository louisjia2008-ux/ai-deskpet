import { count, farmHoeStep, has, nextStep, RAW_MEAT } from '../../items';
import { distance } from '../../protocol';
import { canPlantNow, canRelyOnField, fieldArgs, nearbyFood, recentGrowth, wildFoodStep } from '../../field';
import type { Intention } from '../common';
import { call } from '../common';
import { shortOnDaylight, fromStep, returnForTable } from '../search';
import { shelteredCraft, furnishStep, HUT_BY, plantField } from '../projects';
import type { Context } from '../context';
export function food(context: Context): Intention | null {
  const { input, food, obs, memory, inv, health, indoors, ctx, isBlocked, night, farmPaused, movePlot, needsFood, bread } = context;
  // Hurt with nothing to eat: food first, since health only comes back on a nearly full stomach.
  if (needsFood) {
    const furnace = memory.home.furnace;
    if (count.rawMeat(inv) > 0 && furnace && count.fuel(inv) >= 1 && !isBlocked('smelt'))
      return call('cook', 'smelt', { skill: 'smelt', args: { x: furnace[0], y: furnace[1], z: furnace[2], items: Object.keys(RAW_MEAT).filter(id => (inv[id] ?? 0) > 0), count: Math.min(8, count.rawMeat(inv)) } }, '烤肉', '有生肉，烤熟了再吃', 72);
    if ((inv['minecraft:wheat'] ?? 0) >= 3 && !isBlocked('craft:minecraft:bread')) {
      const back = !night && returnForTable(obs, memory, ctx, '带小麦回去做面包', 72);
      if (back) return back;
    }
    if ((inv['minecraft:wheat'] ?? 0) >= 3 && ctx.tableNearby) {
      const bake = fromStep('get_food', nextStep('bread', bread + 1, inv, ctx), '先吃自己种的粮食', 72);
      if (bake) return bake;
    }
    if (indoors && !furnace && count.rawMeat(inv) > 0 && count.fuel(inv) >= 1
        && ((inv['minecraft:furnace'] ?? 0) > 0 || count.cobblestone(inv) >= 8 && ctx.tableNearby)) {
      const kitchen = furnishStep(inv, memory, ctx, true);
      if (kitchen) return { ...kitchen, priority: 72, why: '先把生肉烤熟' };
    }
    // Seed 575133519: repeated empty trips over the ridge unloaded the only wheat
    // and consumed the last hunger points. Keep a recently inspected field ticking
    // while resting under cover. A failed, stale or empty survey is no food reserve.
    const field = memory.farm;
    const inside = memory.home.inside;
    const age = field?.checkedTick === undefined ? Infinity : obs.time.tick - field.checkedTick;
    const safeBase = !night && memory.home.builtAt && !memory.home.repair && inside && obs.at && distance(inside, obs.at) <= 40;
    if (safeBase && !field && !isBlocked('farm:new') && canPlantNow(inv, obs) && !nearbyFood(obs))
      return plantField(inside, 70);
    if (safeBase && field?.growing === 0 && field.tendedDay < obs.time.day && !isBlocked('farm')
        && food >= 10 && health >= 16 && !nearbyFood(obs) && obs.time.timeOfDay < HUT_BY) {
      const prep = !has.hoe(inv) ? farmHoeStep(inv, ctx) : !count.seeds(inv) ? nextStep('seeds', 4, inv, ctx) : null;
      if (prep && 'call' in prep) {
        const restore = fromStep('get_food', prep, '地里空了，先恢复生产', 71);
        if (restore) return restore;
      }
    }
    const conserve = field && !farmPaused && memory.home.builtAt && !memory.home.repair && inside && !isBlocked('farm') && !night
      && canRelyOnField(field, obs, inside);
    const fertilize = field?.compostTick !== undefined && field.compostTick >= (field.checkedTick ?? 0)
      && field.compostDay === obs.time.day && inv['minecraft:bone_meal'] && !obs.threats?.length && obs.time.timeOfDay < HUT_BY;
    if (field && !night && !farmPaused && !movePlot && (field.tendedDay < obs.time.day || conserve && age >= 4000 || fertilize) && !isBlocked('farm')) {
      if (field.growing && !inv['minecraft:bone_meal'] && inv['minecraft:bone'] && !isBlocked('craft:minecraft:bone_meal'))
        return call('get_food', 'craft:minecraft:bone_meal', { skill: 'craft', args: { item: 'minecraft:bone_meal', count: 3 } },
          '做骨粉给田施肥', '缺粮了，让小麦早点成熟', 71);
      return call('get_food', 'farm', { skill: 'farm', args: fieldArgs(field.centre, inv, true) }, '去田里收庄稼', '没吃的了', 70);
    }
    if (conserve && !nearbyFood(obs) && (isBlocked('hunt:food') || recentGrowth(field, obs.time.tick))) {
      if (indoors) return call('rest', 'farm:wait', { skill: 'rest', args: { ticks: 200 } }, '在家等庄稼成熟', '附近找不到吃的，省点体力', 69);
      // Zero selects the walkable cell. A radius of one measures from her eyes to
      // the block centre, 1.12 blocks apart even when standing exactly on target.
      if (!isBlocked('go_home')) return call('go_home', 'go_home', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } },
        '回家守着田地', '附近找不到吃的，省点体力', 69);
      // The hut may be a few metres higher than the field. A failed trip from
      // the last row must not start a 64-block expedition before the retry.
      return call('rest', 'farm:wait', { skill: 'rest', args: { ticks: 100 } }, '在田边歇一会儿', '刚才没找到回家的路，稍后再试', 69);
    }
    const fruit = !night && !input.request && fromStep('get_food', wildFoodStep(memory, obs, ctx), '先把附近的食物和种子带回去', 70);
    if (fruit) return fruit;
    const hunt = fromStep('get_food', nextStep('food', 1, inv, ctx), '没吃的了', 70);
    if (hunt) return hunt;
    // An empty, late hunting trip must not turn into another trip for wood or stone.
    if (!night && memory.home.builtAt && !memory.home.repair && inside && obs.at && !nearbyFood(obs)
        && shortOnDaylight(obs, distance(obs.at, inside), true)) {
      if (!indoors && !isBlocked('shelter:hut')) return call('go_home', 'shelter:hut',
        { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } }, '趁天亮先回家', '来不及再走一趟了', 70);
      if (indoors) return shelteredCraft(obs, memory, ctx, inv)
        ?? call('rest', 'home:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '留点体力明早再找吃的', 69);
    }
    // Any safe raw food was already counted by count.food. Raw chicken is
    // deliberately refused by the hands, so it must not send her back to eat.
    if (indoors && health < 10 && food > 6)
      return call('rest', 'recover:wait', { skill: 'rest', args: { ticks: 200 } }, '在家里养伤', '等一会儿再找吃的', 64);
  }
  return null;
}
