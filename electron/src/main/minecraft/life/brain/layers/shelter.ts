import { count } from '../../items';
import { distance } from '../../protocol';
import type { Intention } from '../common';
import { NIGHT_START, DUSK, call } from '../common';
import { shelteredCraft, repairStep } from '../projects';
import type { Context } from '../context';
export function shelter(context: Context): Intention | null {
  const { input, obs, memory, inv, ctx, isBlocked, night, deep, rangeHome, verifyPath, escape, bed, outside } = context;
  // In a deep cave the floor can extend for hundreds of cells with no path up to the hut.
  if (deep && (rangeHome <= 120 || verifyPath)
      && obs.task?.skill !== 'prospect_iron' && !isBlocked('dig_out') && (memory.blocked.go_home?.count ?? 0) >= 1)
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, '找回到地面的路', '地面上的家还在很高的地方', 81);
  // A thunderstorm: lightning and monsters by day. In to bed if home is close (beds work in a storm), else dig in.
  if (obs.time.thundering && !obs.sleeping && obs.sky !== false) {
    if (bed && obs.at && distance(obs.at, bed) <= 48 && !isBlocked('sleep'))
      return call('sleep', 'sleep', { skill: 'sleep', args: { x: bed[0], y: bed[1], z: bed[2] } }, '回家躲雷', '打雷了', 85);
    if (!isBlocked('dig_in')) return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲雷', '打雷了，外面危险', 84);
  }
  // 3. Night: home to bed. Dusk: head home.
  // Leaves can shade a perfectly usable forest floor. Do not mistake this
  // for standing inside a cave or under a building.
  // The first shelter takes walking, digging, crafting and covering. Start before dark when stranded.
  if (!bed && !memory.home.builtAt && (!memory.home.origin || memory.home.facing && !input.ownerFresh) && !count.beds(inv)
    && !input.request
    && obs.time.timeOfDay >= DUSK && obs.time.timeOfDay < NIGHT_START && !obs.sleeping && outside
    && !isBlocked('dig_in') && !obs.plan)
    return call('shelter', 'dig_in', { skill: 'dig_in' }, '趁天亮找地方过夜', '还没有住处，先准备过夜', 84);
  if (night && !obs.sleeping) {
    const homeDistance = bed && obs.at ? distance(obs.at, bed) : 0;
    // At her hut: mend it first if something broke it, or the night inside is no safer than outside.
    const mend = repairStep(inv, memory, obs, ctx, 85);
    if (mend && mend.key === 'repair_hut') return mend;
    // Home is close enough to reach safely in the dark: go to bed there.
    if (bed && homeDistance <= 48 && !isBlocked('sleep'))
      return call('sleep', 'sleep', { skill: 'sleep', args: { x: bed[0], y: bed[1], z: bed[2] } }, '回家睡觉', '天黑了', 85);
    // A hut but no bed yet: wait the night out inside with the door shut.
    const inside = memory.home.builtAt ? memory.home.inside : undefined;
    if (!bed && !memory.home.repair && inside && obs.at && distance(obs.at, inside) < 64) {
      // A body reported in the floor directly below the target has arrived.
      // Keep the walk for adjacent horizontal cells, especially the doorway.
      const onFloor = obs.at[0] === inside[0] && obs.at[2] === inside[2] && inside[1] - obs.at[1] === 1;
      if (!onFloor && distance(obs.at, inside) > 0 && !isBlocked('shelter:hut'))
        return call('shelter', 'shelter:hut', { skill: 'go_to', args: { x: inside[0], y: inside[1], z: inside[2], reach: 0 } }, '回小屋过夜', '还没有床，先在屋里躲着', 84);
      if (distance(obs.at, inside) <= 1.5) return shelteredCraft(obs, memory, ctx, inv) ?? call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '在小屋里待着', '没有床，等天亮', 84);
    }
    // Too far to walk home through the night: shelter here, as on a first night.
    if (count.beds(inv) > 0 && !isBlocked('place:bed'))
      return call('shelter', 'place:bed', { skill: 'place', args: { items: ['#minecraft:beds'] } }, '把床放下', bed ? '离家太远了，先在这里睡' : '天黑了，先在这里睡', 84);
    if (!isBlocked('dig_in') && outside)
      return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲一晚', bed ? '离家太远了，天黑不赶路' : '天黑了，没有家，外面有怪物', 84);
    if (bed && homeDistance > 48 && homeDistance < 160 && !isBlocked('go_home'))
      return call('go_home', 'go_home', { skill: 'go_to', args: { x: bed[0], y: bed[1], z: bed[2], reach: 3 } }, '往家走', '天黑了，要回家睡觉', 83);
  }
  return null;
}
