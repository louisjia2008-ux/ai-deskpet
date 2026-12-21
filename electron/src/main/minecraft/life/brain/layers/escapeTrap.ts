import { count } from '../../items';
import { distance } from '../../protocol';
import type { Intention } from '../common';
import { underHutFloor, call } from '../common';
import type { Context } from '../context';
export function escapeTrap(context: Context): Intention | null {
  const { input, food, obs, memory, now, inv, health, indoors, isBlocked, night, escape } = context;
  // Before her first hut, a nearby scouting departure point can be the only evidence that the
  // sunlit floor of a ravine is still far below open country. Never turn it into a permanent home.
  // In deep water she can neither rest nor work, and resting there drowns her: swim to the nearest shore.
  if (obs.afloat && !isBlocked('dig_out'))
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, '游上岸', '在水里', 87);
  // A failed path can leave a long-lived trapped flag. Heal while screened
  // instead of marching back toward the same blast at half a heart.
  const suffocating = input.recentHurt?.cause === 'inWall' && now - input.recentHurt.at < 5000;
  if (health < 8 && !suffocating && !obs.afloat && !obs.sleeping
      && !obs.threats?.some(t => !t.hidden || t.targeting)) {
    if (food < 18 && count.food(inv) && !isBlocked('eat'))
      return call('eat', 'eat', { skill: 'eat' }, '吃东西回血', '先把伤养好再赶路', 89);
    if (!indoors && obs.sky === false && food >= 18)
      return call('rest', 'recover:covered', { skill: 'rest', args: { ticks: 80 } }, '在掩护下养伤', '等恢复了体力再出去', 89);
  }
  // Close in plan view can still be directly underneath a broken floor (1553755893).
  if (underHutFloor(obs, memory) && !isBlocked('dig_out') && obs.task?.skill !== 'prospect_iron')
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: { ...escape, pathFailed: true } },
      '从地基旁边绕出去', '先走出屋底再补地板', 87);
  // Climb out of last night's pit before checking the way into the yard.
  if (!indoors && isBlocked('trapped') && !isBlocked('dig_out') && (suffocating || obs.sky === false))
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, '挖条路回到地面', '被困住了', 87);
  const entry = memory.home.door;
  if (entry && memory.home.facing && memory.home.builtAt && !memory.home.repair && obs.at && !indoors && !obs.afloat
      && !input.request && !obs.threats?.length && !obs.time.thundering && !night && obs.time.timeOfDay < 9500
      && health >= 14 && food >= 12 && isBlocked('home:no_path') && !isBlocked('reopen_path')
      && Math.abs(entry[1] - obs.at[1]) <= 6 && distance(entry, obs.at) < 72) {
    const [x, y, z] = entry;
    return call('go_home', 'reopen_path', { skill: 'reopen_path', args: { x, y, z, facing: memory.home.facing } },
      '查看门前小路', '回家的路被挡住了，看看是不是树叶长密了', 78);
  }
  // Trapped (a pit she cannot climb out of, a cave with no way up): dig her way out first, toward home.
  if (!indoors && isBlocked('trapped') && !isBlocked('dig_out'))
    return call('dig_out', 'dig_out', { skill: 'dig_out', args: escape }, obs.sky === false ? '挖条路回到地面' : '从坑里挖出去', '被困住了', 87);
  return null;
}
