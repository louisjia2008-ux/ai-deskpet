import { count } from '../../items';
import { distance } from '../../protocol';
import { belowCover, dangerOf, RANGED, strengthOf, STRONG } from '../../safety';
import type { Intention } from '../common';
import { blocksExit, watchDoor, rearExit, NIGHT_END, DUSK, call } from '../common';
import type { Observation } from '../../protocol';
import { shelteredCraft } from '../projects';
import type { Context } from '../context';
export function departure(context: Context): Intention | null {
  const { input, food, obs, memory, inv, health, indoors, ctx, isBlocked, night, justHurt } = context;
  // The door can be quiet while the first stretch of a long food trip is
  // still dangerous at dawn (346148959). Give daylight time to clear it.
  // Keep the earlier start for a nearby crop and the live doorway check below.
  const dawn = health <= 6 && !memory.farm?.growing && count.food(inv) === 0 && !obs.threats?.length ? 1800 : 500;
  if (indoors && !obs.sleeping && (obs.time.timeOfDay >= NIGHT_END || obs.time.timeOfDay < dawn)) {
    if (food < 18 && health < 18 && count.food(inv) > 0 && !isBlocked('eat'))
      return call('eat', 'eat', { skill: 'eat' }, '吃点东西养伤', '天快亮了，先补体力', 83);
    return shelteredCraft(obs, memory, ctx, inv) ?? call('rest', 'wait_dawn', { skill: 'rest', args: { ticks: 100 } }, '等天亮透', '等外面安全些再出门', 82);
  }
  // In her hut with monsters about outside: wait for them to go (by day they burn or wander off) rather than walk out
  // into them (acceptance 3, 22-1 and 33-2: she fled into her hut, went straight back out to explore or wander, and
  // the creepers at the door killed her). A pursuer can lose its target while still
  // standing by the door. Hunger changes which supplies to use, never the exit check.
  // Screened, untargeted mobs can persist underground indefinitely. Only leave by
  // daylight with a known, clear door. Keep unknown positions and visible mobs unsafe.
  const door = memory.home.door;
  const guards = !indoors ? [] : (obs.threats ?? []).filter(mob => {
    if (night || obs.time.thundering || !door || !mob.at || !mob.hidden || mob.targeting) return true;
    // A height difference can be a perfectly walkable slope. At low
    // health the height alone must never clear the way to the field.
    if (health < 12 && !(mob.terrainScreen && mob.screenedDoor && distance(mob.screenedDoor, door) === 0)) return true;
    const fromDoor = distance(mob.at, door);
    if (mob.type === 'minecraft:creeper' && mob.confined && health >= 16 && !obs.time.raining && !justHurt)
      return belowCover(mob, door) ? fromDoor < 6 : mob.distance < 8 || blocksExit(memory, mob.at);
    return mob.distance < 10 || fromDoor < 9 || Math.abs(mob.at[1] - door[1]) < 5;
  });
  const doorGuarded = guards.length > 0;
  const watch = input.doorWatch;
  const clear = !justHurt && watch && !watch.pinned && watch.tick === obs.time.tick && watch.tick - watch.since >= 1200
    && watchDoor(watch, obs, memory)?.since === watch.since;
  if (doorGuarded && !obs.sleeping && !clear) {
    const breakOut = siege(context, guards);
    if (breakOut === 'go') return null;
    if (breakOut) return breakOut;
    const exit = !justHurt && watch?.pinned && !isBlocked('rear_exit') ? rearExit(input, watch, inv, ctx) : null;
    return shelteredCraft(obs, memory, ctx, inv) ?? exit
      ?? call('rest', 'wait_inside', { skill: 'rest', args: { ticks: 100 } }, '在屋里等怪物走开', '门外有怪物', 86);
  }
  const guarded = memory.farm?.guardedTick;
  if (indoors && health < 12 && guarded !== undefined && obs.time.tick >= guarded && obs.time.tick - guarded < 200)
    return shelteredCraft(obs, memory, ctx, inv)
      ?? call('rest', 'farm:guarded', { skill: 'rest', args: { ticks: 100 } }, '在屋里等一会儿', '田边还有怪物', 86);
  return null;
}

/** A guard still at the door by mid-morning is no passing night mob: in the open,
 * zombies and skeletons have burned by then. What stays (a pillager in her mine
 * stair, a mob in a cave under the hill) never despawns while she is near, so
 * waiting can last weeks (blind8 1273280646: an armed, healthy her sat inside
 * thirteen days over one pillager three blocks below the door). If she can beat
 * what is there, go out and clear it. If a sortie has already failed twice because
 * nothing could be reached, nothing can reach her either: go about the day armed. */
export const SIEGE_FROM = 3000;
const SIEGE_MARGIN = 1.5;
type Threat = NonNullable<Observation['threats']>[number];
export function siege(context: Context, guards: Threat[]): Intention | 'go' | null {
  const { obs, inv, health, memory, isBlocked, justHurt, night, now } = context;
  const { timeOfDay, thundering } = obs.time;
  if (night || thundering || justHurt || timeOfDay < SIEGE_FROM || timeOfDay > DUSK - 3000 || health < 16) return null;
  if (!guards.length || guards.length > 2) return null;
  // Everything she can sense counts, not only what holds the door: a creeper off to the side
  // still follows her once she is out (blind9 1191325721 day 13: one zombie at the door, two
  // creepers further off; she went out, was chased from home and blown up).
  const around = (obs.threats ?? []).filter(mob => mob.distance < 24);
  const foes = [...new Set([...guards, ...around])];
  if (foes.length > 2) return null;
  if (foes.some(mob => mob.type === 'minecraft:creeper' || STRONG.has(mob.type))) return null;
  const shielded = (inv['minecraft:shield'] ?? 0) > 0 && foes.every(mob => RANGED.has(mob.type));
  if (strengthOf(inv, health) * (shielded ? 1.5 : 1) < dangerOf(foes, memory) * SIEGE_MARGIN) return null;
  const tried = memory.blocked['fight:sortie'];
  if (tried && tried.count >= 2 && now - tried.until < 10 * 60_000) return 'go';
  if (isBlocked('fight:sortie')) return null;
  const farthest = Math.max(...guards.map(mob => mob.distance));
  return call('fight', 'fight:sortie', { skill: 'fight', args: { radius: Math.min(24, Math.ceil(farthest) + 4), giveUp: 10 } },
    '出门清掉门口的怪', '门外的怪一直不走，我打得过', 87);
}
