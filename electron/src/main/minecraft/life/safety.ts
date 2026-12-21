import { count, has } from './items';
import type { Inventory } from './items';
import type { LifeMemory } from './memory';
import { distance } from './protocol';
import type { Observation, Pos } from './protocol';
import type { Activity, Intention } from './brain';
import { shelterBed } from './pastures';

/**
 * Her safety in one place: what is around her, how strong she is against it, and what that means she should do.
 * One judgement (can she win this?) instead of a rule for each monster and each way she once died.
 *
 *   danger   = what the monsters close by add up to (a zombie 1, a skeleton 1.5, ... ; one she fears counts more)
 *   strength = her weapon (none 0, wood 1, stone 1.5, iron 2, ...) x her health (out of 20) x 2
 *   fight only when strength covers the danger; otherwise run; when running has just failed, fight or dig in.
 *
 * And after danger: badly hurt, lie low until healed; hurt by something she cannot see, get out of its sight.
 */

/** Monsters that shoot from a distance. */
export const RANGED = new Set(['minecraft:skeleton', 'minecraft:stray', 'minecraft:bogged', 'minecraft:pillager', 'minecraft:witch', 'minecraft:blaze']);
/** Too strong to fight with what she has: always get away. */
export const STRONG = new Set(['minecraft:creaking', 'minecraft:polar_bear', 'minecraft:iron_golem', 'minecraft:ravager', 'minecraft:warden',
  'minecraft:hoglin', 'minecraft:zoglin', 'minecraft:vindicator']);
/** How much of a fight each one is, a zombie being 1. Anything not listed counts as 1. */
const MENACE: Record<string, number> = {
  'minecraft:skeleton': 1.5, 'minecraft:stray': 1.5, 'minecraft:bogged': 1.5, 'minecraft:pillager': 1.5, 'minecraft:witch': 2,
  'minecraft:spider': 1.2, 'minecraft:cave_spider': 1.2, 'minecraft:enderman': 6, 'minecraft:piglin_brute': 4, 'minecraft:blaze': 2,
  'minecraft:slime': 0.5, 'minecraft:magma_cube': 0.8, 'minecraft:silverfish': 0.3, 'minecraft:endermite': 0.3, 'minecraft:bee': 0.3,
};
const WEAPON: Array<[RegExp, number]> = [
  [/netherite_sword$/u, 3], [/diamond_sword$/u, 2.5], [/iron_sword$/u, 2], [/stone_sword$/u, 1.5], [/(wooden|golden)_sword$/u, 1],
  [/netherite_axe$/u, 2.7], [/diamond_axe$/u, 2.2], [/iron_axe$/u, 1.8], [/stone_axe$/u, 1.3], [/(wooden|golden)_axe$/u, 0.9],
];
/** Under this she is badly hurt: no new fights, and lie low until healed. */
export const BADLY_HURT = 8;
/** Lying low lasts until her health is back to this. */
export const HEALED = 14;
/** Hurt this recently by something she cannot see (an arrow from the dark): it is still out there. */
const UNSEEN_HURT_MS = 20_000;

/** The server sees full terrain below her feet across a 5×5 patch. This expires
 * with this single observation. A wall, a hidden flag or height alone never suffice. */
export function belowCover(mob: NonNullable<Observation['threats']>[number], feet: Pos): boolean {
  if (!mob.terrainScreen || !mob.hidden || !mob.at) return false;
  const drop = feet[1] - mob.at[1];
  if (mob.type === 'minecraft:pillager')
    return (drop >= 6 && mob.distance >= 10) || (!!mob.rockLayers && drop >= 7 && mob.distance >= 7);
  return mob.type === 'minecraft:creeper' && !!mob.confined && !mob.targeting && drop >= 2 && mob.distance >= 6;
}

export interface RecentHurt {
  tick?: number;
  /** Wall-clock ms. */
  at: number;
  cause?: string;
}

export interface SafetyInput {
  obs: Observation;
  memory: LifeMemory;
  now: number;
  isBlocked: (key: string) => boolean;
  /** Where to run to (inside her hut once there is one), and home itself. */
  refuge: Pos | null;
  home: Pos | null;
  /** Shut in her hut. */
  indoors: boolean;
  night: boolean;
  recentHurt?: RecentHurt | null;
}

const call = (activity: Activity, key: string, skill: Intention['call'], label: string, why: string, priority: number): Intention =>
  ({ activity, key, call: skill, label, why, priority });

const fear = (memory: LifeMemory, cause: string): number => Math.max(0, Math.min(1, memory.fears[cause] ?? 0));

export function weaponPower(inv: Inventory): number {
  let best = 0;
  for (const [id, n] of Object.entries(inv)) {
    if (!n) continue;
    for (const [pattern, power] of WEAPON) if (pattern.test(id)) best = Math.max(best, power);
  }
  return best;
}

/** What the monsters close by add up to; a monster she has died to before counts for more. */
export function dangerOf(threats: Array<{ type: string; distance?: number }>, memory: LifeMemory): number {
  return threats.reduce((sum, item) => {
    if (STRONG.has(item.type)) return Infinity;
    const feared = fear(memory, item.type.replace('minecraft:', ''));
    return sum + (MENACE[item.type] ?? 1) * (feared > 0.5 ? 1 + 2 * feared : 1);
  }, 0);
}

/** Vanilla armour points per piece, by material and slot (helmet, chestplate, leggings, boots). */
const ARMOUR: Record<string, readonly [number, number, number, number]> = {
  leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], iron: [2, 6, 5, 2],
  diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0],
};
const SLOTS = ['helmet', 'chestplate', 'leggings', 'boots'] as const;

/** Best armour points she carries per slot; she puts the best piece on herself within two seconds. */
export function armourPoints(inv: Inventory): number {
  return SLOTS.reduce((sum, slot, i) => sum + Math.max(0, ...Object.entries(ARMOUR)
    .filter(([material]) => (inv[`minecraft:${material}_${slot}`] ?? 0) > 0).map(([, points]) => points[i] ?? 0)), 0);
}

/** Share of a typical hit her armour takes (each point 4%, capped at 80% like the game). */
export const armourShare = (inv: Inventory) => Math.min(0.8, armourPoints(inv) * 0.04);

export function strengthOf(inv: Inventory, health: number): number {
  // Armour makes the same health last longer: count it as the health it is worth.
  return weaponPower(inv) * Math.max(0, health) / (1 - armourShare(inv)) / 20 * 2;
}

/** During a climb, check the live directions again each time. A hidden mob
 * on the lip, a new target or an injury ends this exception immediately. */
export function screenedBelow(obs: Observation, now: number, hurt?: RecentHurt | null): boolean {
  const here = obs.at;
  return !!here && !obs.afloat && !obs.sleeping && (obs.air ?? 300) > 100
    && (!hurt || now - hurt.at > UNSEEN_HURT_MS) && (!obs.dimension || obs.dimension === 'minecraft:overworld')
    && !!obs.threats?.some(t => t.at && t.at[1] < here[1]) && obs.threats.every(t => t.hidden && !t.targeting && t.at && t.distance >= 4
      && (t.at[1] < here[1] || t.distance >= 10));
}

/**
 * Danger first: a creeper, monsters close by, something shooting from further off. Null when nothing threatens her
 * right now (recoveryStep then looks at how she is).
 */
export function dangerStep(input: SafetyInput): Intention | null {
  if (input.obs.enclosedPit && !input.indoors && input.obs.sky === false && !input.night && !input.obs.time.thundering
      && (input.obs.health ?? 20) >= BADLY_HURT && !input.isBlocked('dig_out') && screenedBelow(input.obs, input.now, input.recentHurt))
    return call('dig_out', 'dig_out', { skill: 'dig_out' }, '挖台阶回地面', '怪物在下方，往上走', 96);
  const facts = threatContext(input);
  return homeDanger(facts) ?? escapeDanger(facts) ?? combat(facts);
}

function threatContext(input: SafetyInput) {
  const { obs, memory, isBlocked, refuge, indoors } = input;
  const inv: Inventory = obs.inventory ?? {};
  const health = obs.health ?? 20;
  // Shut in her hut, a monster outside the walls is no danger; running out into the night would be.
  const leaving = !input.night && !obs.time.thundering && !obs.time.raining && !obs.afloat && health >= 16
    && (!input.recentHurt || input.now - input.recentHurt.at > UNSEEN_HURT_MS)
    && obs.dimension === 'minecraft:overworld' && memory.home.builtAt && !memory.home.repair
    && memory.home.door && obs.at && distance(memory.home.door, obs.at) < 20;
  const ground = obs.at;
  const onSurface = !indoors && !obs.afloat && (obs.sky || obs.surface);
  const quietDay = onSurface && !input.night && !obs.time.thundering && !obs.time.raining && health >= 14
    && (!input.recentHurt || input.now - input.recentHurt.at > UNSEEN_HURT_MS);
  // A return through the back can land a fraction closer to a skeleton
  // standing in the front door. Only a new collision check at this exact
  // door allows her to work indoors. The front stays guarded in brain.ts.
  const { door, inside } = memory.home;
  const behindFront = indoors && obs.at && inside && door && distance(obs.at, inside) === 0
    && distance(door, inside) === 2 && (!input.recentHurt || input.now - input.recentHurt.at > 20_000);
  const threats = (obs.threats ?? []).filter(item => !(indoors && item.hidden && item.distance > 2)
    && !(behindFront && door && item.closedDoor && item.hidden && !item.targeting && item.type === 'minecraft:skeleton'
      && item.at && distance(item.at, door) === 0)
    && !(leaving && obs.at && belowCover(item, obs.at))
    && !(quietDay && obs.at && item.at && item.hidden && !item.targeting && item.terrainScreen && item.distance >= 4
      && obs.at[1] - item.at[1] >= 3 && item.type !== 'minecraft:creeper' && item.type !== 'minecraft:pillager'));
  // A closed wall can hide a monster on the *other* side, in the room
  // we are walking to. Check the floor, not the whole foundation or cave.
  const intruder = inside && memory.home.builtAt && threats.find(t => {
    if (!t.at || t.at[1] < inside[1] || t.at[1] > inside[1] + 1) return false;
    const margin = t.type === 'minecraft:creeper' ? 2 : 1;
    return Math.max(Math.abs(t.at[0] - inside[0]), Math.abs(t.at[2] - inside[2])) <= margin;
  });
  const toRefuge = refuge && !intruder ? { x: refuge[0], y: refuge[1], z: refuge[2], ...(refuge === inside ? { inside: true } : {}) } : {};
  const close = threats.filter(item => item.distance < 8 && item.type !== 'minecraft:creeper');
  const fleeArgs = refuge && obs.at && distance(obs.at, refuge) < 64 ? toRefuge : {};
  return { input, obs, memory, isBlocked, refuge, indoors, inv, health, leaving, ground, onSurface, quietDay, door, inside, behindFront, threats, intruder, toRefuge, close, fleeArgs };
}

function homeDanger(facts: ReturnType<typeof threatContext>): Intention | null {
  const { input, obs, memory, isBlocked, refuge, indoors, inv, health, ground, onSurface, quietDay, inside, threats, intruder, toRefuge } = facts;
  if (intruder && !indoors && !obs.afloat && !obs.sleeping && ground && inside) {
    if (intruder.distance < 10 && !isBlocked('flee:local'))
      return call('flee', 'flee:local', { skill: 'flee', args: {} }, '避开被占的小屋', '屋里有怪物，先拉开距离', 100);
    if (threats.every(t => t.hidden && !t.targeting && t.distance >= 10)) {
      if ((obs.food ?? 20) <= 14 && count.food(inv) && !isBlocked('eat'))
        return call('eat', 'eat', { skill: 'eat' }, '在外面吃口东西', '小屋暂时不安全', 88);
      if ((input.night || obs.time.thundering) && onSurface && !obs.plan && !isBlocked('dig_in'))
        return call('shelter', 'dig_in', { skill: 'dig_in' }, '在别处过夜', '小屋里有怪物', 85);
      if (quietDay && (obs.food ?? 20) >= 12 && obs.time.timeOfDay < 9500 && !obs.plan && !isBlocked('explore')) {
        const yaw = Math.round(Math.atan2(inside[0] - ground[0], ground[2] - inside[2]) * 180 / Math.PI + 360) % 360;
        return call('explore', 'explore', { skill: 'explore', args: { yaw, distance: 40 } },
          '绕开小屋探路', '等屋里的怪物离开再回家', 42);
      }
      return call('rest', 'take_cover', { skill: 'rest', args: { ticks: 80 } }, '等小屋恢复安全', '屋里的怪物还没走', 84);
    }
  }

  // A creeper: get away from it; hit it only when it is right here and running has failed (the knock-back stops its fuse).
  // One in sight and coming for her, keep well clear: she may be walking toward it, or down a hole she is slow to climb
  // out of (acceptance 1: twice one closed from 9-10 blocks while she carried on, and running at 7 or 2 was too late).
  const creeperGap = (item: { hidden?: boolean | undefined; targeting?: boolean | undefined }) =>
    (item.hidden ? 8 : item.targeting ? 12 : 10) + fear(memory, 'creeper') * 4;
  const creeper = threats.find(item => item.type === 'minecraft:creeper' && item.distance < creeperGap(item));
  if (creeper) {
    if (!isBlocked('flee')) return call('flee', 'flee', { skill: 'flee', args: toRefuge }, '躲开苦力怕', '苦力怕靠得太近了', 100);
    // A failed trip to a blocked house is not evidence that she is cornered.
    // Break off an unfinished shelter while there is still room to retreat.
    if (!creeper.hidden && !indoors && !obs.afloat && creeper.distance >= 4 && !isBlocked('flee:local')
        && (input.night || obs.task?.skill === 'dig_in' || health < HEALED || (obs.food ?? 20) <= 10 || threats.length > 1))
      return call('flee', 'flee:local', { skill: 'flee', args: {} }, '先绕开苦力怕', '回家的路不通，先找附近的安全地方', 100);
    // Close enough that it will be on her before anything else works: hit it first (acceptance 3, 33-3: at 4 it
    // was already too late).
    if (!creeper.hidden && creeper.distance < 6 && !isBlocked('fight:creeper'))
      return call('fight', 'fight:creeper', { skill: 'fight', args: { radius: 6, giveUp: 4, creepers: true } }, '把苦力怕打开', '跑不掉，只能把它打退', 99);
    if (creeper.hidden && !indoors && !obs.afloat) {
      const here = obs.at, threat = creeper.at;
      if (!intruder && here && threat && refuge && refuge === memory.home.inside && distance(here, refuge) <= 16
          && distance(threat, refuge) > distance(threat, here) + 2 && !isBlocked('door:retreat')
          && !threats.some(t => !t.hidden && t.distance < 8)) {
        const [x, y, z] = refuge;
        return call('go_home', 'door:retreat', { skill: 'go_to', args: { x, y, z, reach: 0 } },
          '退回屋里', '门外还有苦力怕', 98);
      }
      if (!isBlocked('flee:local'))
        return call('flee', 'flee:local', { skill: 'flee', args: {} }, '绕开险处', '隔着地形看不清，先拉开距离', 97);
    }
  }
  return null;
}

function escapeDanger(facts: ReturnType<typeof threatContext>): Intention | null {
  const { obs, memory, isBlocked, refuge, indoors, health, ground, onSurface, threats, close, fleeArgs } = facts;
  // Water and a group on the edge of a ravine both make closing the last
  // few blocks unsafe. Seek the nearby bank before resuming a longer trip.
  if (obs.afloat && threats.some(t => t.type === 'minecraft:drowned' && (t.targeting || !t.hidden && t.distance < 10))) {
    if (!isBlocked('flee:local'))
      return call('flee', 'flee:local', { skill: 'flee', args: {} }, '先游到岸边', '水里有溺尸，先离开这里', 99);
    if (!isBlocked('dig_out')) return call('dig_out', 'dig_out', { skill: 'dig_out' }, '先上岸', '换个地方离开水面', 98);
  }
  if (!indoors && threats.some(t => !t.hidden && t.targeting && RANGED.has(t.type))
      && threats.filter(t => t.targeting && RANGED.has(t.type)).length >= 2) {
    if (!isBlocked('flee')) return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '离开险处', '有好几只怪物在追我', 98);
    if (!isBlocked('flee:local')) return call('flee', 'flee:local', { skill: 'flee', args: {} }, '先退到旁边', '避开追来的怪物', 97);
  }
  // On a dark descent, closing the last few blocks can draw her into a
  // ravine she cannot climb back out of. A pursuer below can wait. Do
  // not run toward home when the house is on the far side of the drop.
  if (!indoors && !obs.afloat && !onSurface && ground && close.length
      && close.every(t => t.at && t.at[1] <= ground[1] - 5 && !RANGED.has(t.type))
      && close.some(t => t.targeting || !t.hidden)
      && !threats.some(t => RANGED.has(t.type) && t.targeting || t.type === 'minecraft:creeper' && t.distance < 8)) {
    if (!isBlocked('flee:local'))
      return call('flee', 'flee:local', { skill: 'flee', args: {} }, '绕开陡坡', '坡下有怪物，先留在高处', 96);
    return call('rest', 'take_cover', { skill: 'rest', args: { ticks: 20 } }, '观察退路', '等坡下的动静过去', 85);
  }
  // A hidden mob far below can be the only close one even while a more
  // distant pursuer is in sight. Do not descend into the cave to find it.
  if (!indoors && !obs.afloat && ground && close.length
      && close.every(t => t.hidden && !t.targeting && t.at && t.at[1] <= ground[1] - 3)
      && (onSurface && threats.every(t => t.hidden && !t.targeting) || close.every(t => t.at && t.at[1] <= ground[1] - 5))) {
    if (!isBlocked('flee')) return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '退回安全处', '脚下有动静，离洞口远一些', 96);
    if (!isBlocked('flee:local')) return call('flee', 'flee:local', { skill: 'flee', args: {} }, '绕开洞口', '留在地面上', 95);
    return call('rest', 'take_cover', { skill: 'rest', args: { ticks: 20 } }, '观察退路', '先看清附近的路', 85);
  }
  // Don't follow a hidden archer down a slope while wounded. Re-evaluate
  // from a safer position even after the original walk has been cancelled.
  if (!indoors && !obs.afloat && health < HEALED && close.some(t => RANGED.has(t.type) && t.hidden && !t.targeting)) {
    if (!isBlocked('flee')) return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '避开山坡下的怪物', '先找安全的路回去', 96);
    if (!isBlocked('flee:local')) return call('flee', 'flee:local', { skill: 'flee', args: {} }, '绕开险处', '先拉开距离', 95);
  }
  // Near her own door she can take shelter before she is too hurt to make the trip back.
  if (!indoors && refuge && refuge === memory.home.inside && obs.at && distance(obs.at, refuge) <= 32
    && !isBlocked('flee') && threats.some(item => RANGED.has(item.type) && !item.hidden && (item.targeting || item.distance < 10)))
    return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '躲回屋里', '附近有危险，先回家', 96);
  return null;
}

function combat(facts: ReturnType<typeof threatContext>): Intention | null {
  const { input, obs, memory, isBlocked, refuge, indoors, inv, health, threats, close, fleeArgs } = facts;
  // A diving phantom comes back faster than she can start a new shelter.
  // Stick with the same dig, including just below the lip, unless a ground
  // threat, water or a nearby refuge changes the decision.
  const digging = obs.task?.skill === 'dig_in';
  if (input.night && !indoors && !obs.sleeping && !obs.afloat && !isBlocked('dig_in')
      && (digging || (obs.sky !== false && !(refuge && obs.at && distance(obs.at, refuge) <= 48)))
      && threats.some(t => t.type === 'minecraft:phantom' && (t.targeting || t.distance < 10))
      && threats.every(t => t.type === 'minecraft:phantom' || (t.hidden && !t.targeting && t.distance >= 8)))
    return call('shelter', 'dig_in', { skill: 'dig_in' }, '找掩护躲过夜', '幻翼在头顶盘旋，先躲起来', 89);

  // Fight stops at six health. Withdrawing or taking cover can both have
  // failed at the old position. Allow one short local retreat before waiting
  // for a retry, without falling through to a hunt or a long scouting trip.
  if (health <= 6 && !indoors && !obs.afloat && !obs.sleeping
      && threats.some(t => t.targeting || !t.hidden && t.distance <= 16)) {
    if (!isBlocked('flee'))
      return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '先躲起来', '伤得很重，附近有怪物', 96);
    if ((!obs.dimension || obs.dimension === 'minecraft:overworld') && obs.sky !== false && !isBlocked('dig_in'))
      return call('shelter', 'dig_in', { skill: 'dig_in', args: { untilHealth: HEALED } }, '就地躲起来', '伤得太重，先找掩护', 89);
    if (!isBlocked('flee:local'))
      return call('flee', 'flee:local', { skill: 'flee', args: {} }, '先离开险处', '伤得很重，先躲到附近', 95);
    if ((obs.food ?? 20) < 18 && count.food(inv) > 0 && !isBlocked('eat'))
      return call('eat', 'eat', { skill: 'eat' }, '吃东西回血', '暂时跑不掉，先吃饱', 89);
    // Cornered with nowhere to go: standing still under fire is the worst choice. Strike back, shield up between
    // swings, unless a creeper is about (a swing does not stop its fuse).
    if (has.weapon(inv) && !isBlocked('fight:last') && !threats.some(t => t.type === 'minecraft:creeper')
        && threats.some(t => !t.hidden && (t.targeting || t.distance <= 8)))
      return call('fight', 'fight:last', { skill: 'fight', args: { radius: 8, giveUp: 0 } }, '背水一战', '跑不掉也躲不了，举盾还击', 86);
    return call('rest', 'take_cover', { skill: 'rest', args: { ticks: 10 } }, '观察退路', '附近还有危险', 85);
  }
  if (close.length > 0) {
    // Turning her back on an archer only gives it a clear shot; behind a shield she closes in safely.
    const shielded = (inv['minecraft:shield'] ?? 0) > 0 && close.every(item => RANGED.has(item.type));
    const danger = dangerOf(close, memory), strength = strengthOf(inv, health) * (shielded ? 1.5 : 1);
    const canWin = health >= BADLY_HURT && close.length < 3 && strength >= danger;
    // An enderman after her outruns and teleports: running is no use. It cannot follow her down a hole two high.
    if (!canWin && close.some(item => item.type === 'minecraft:enderman') && !isBlocked('dig_in') && obs.sky !== false)
      return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲末影人', '末影人追上来了，跑不过它', 96);
    if (!canWin && !isBlocked('flee')) {
      const why = health < BADLY_HURT ? '受伤了，先躲开' : weaponPower(inv) === 0 ? '手里没有武器，打不过' : '打不过，先躲开';
      return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '逃开怪物', why, 95);
    }
    // Can win, or running has just failed: fight.
    if (!isBlocked('fight'))
      return call('fight', 'fight', { skill: 'fight', args: { radius: 10, giveUp: 6 } }, '和怪物战斗', canWin ? '怪物靠近了' : '跑不掉了，只能打', 90);
    // Can neither run nor fight: dig in and wall herself off.
    if (!isBlocked('dig_in') && obs.sky !== false) return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲起来', '跑不掉也打不过', 89);
  }

  // Shot at from further off: get out of its sight, into shelter at night.
  const shooter = threats.find(item => item.targeting && item.distance >= 8 && RANGED.has(item.type));
  if (shooter && obs.sky !== false) {
    const bed = shelterBed(obs, memory);
    const bedNear = bed && obs.at && distance(obs.at, bed) < 48;
    if (input.night && !obs.sleeping && bed && bedNear && !isBlocked('sleep'))
      return call('sleep', 'sleep', { skill: 'sleep', args: { x: bed[0], y: bed[1], z: bed[2] } }, '躲回家睡觉', '有怪物在远处射我', 86);
    if (input.night && !obs.sleeping && !(input.home && obs.at && distance(obs.at, input.home) < 48) && !isBlocked('dig_in'))
      return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲起来', '有怪物在远处射我', 86);
    if (!isBlocked('flee')) return call('flee', 'flee', { skill: 'flee', args: fleeArgs }, '躲开远处的怪物', '有怪物在远处射我', 86);
    // Running did not work a moment ago: go at it if it is close and she can take it, else wall herself in.
    if (shooter.distance < 12 && health >= BADLY_HURT && !isBlocked('fight'))
      return call('fight', 'fight', { skill: 'fight', args: { radius: 14, giveUp: 6 } }, '和怪物战斗', '跑不掉，有怪物在远处射我', 86);
    if (!isBlocked('dig_in')) return call('shelter', 'dig_in', { skill: 'dig_in' }, '挖个坑躲起来', '跑不掉，有怪物在远处射我', 85);
  }
  return null;
}

/**
 * No monster in sight, but she is not all right: badly hurt, or just hurt by something she cannot see. Lie low
 * until healed rather than go back to work in the open (seed 33, r24: twice at under a heart she went back to
 * mining or building, and the skeleton that had hurt her finished her).
 */
export function recoveryStep(input: SafetyInput): Intention | null {
  const { obs, isBlocked, indoors } = input;
  if (obs.sleeping) return null;
  const health = obs.health ?? 20, food = obs.food ?? 20;
  const inv: Inventory = obs.inventory ?? {};
  const unseen = !!input.recentHurt && input.now - input.recentHurt.at < UNSEEN_HURT_MS && input.recentHurt.cause !== 'fall'
    && input.recentHurt.cause !== 'starve' && input.recentHurt.cause !== 'drown';
  // A recent injury is a poor time to start a mining trip. Keep food and escape paths available.
  const refuge = !input.memory.home.repair && input.memory.home.builtAt && input.memory.home.inside;
  if (unseen && health < 18 && refuge && obs.at && distance(obs.at, refuge) <= 32) {
    if (!indoors && !isBlocked('recover:home'))
      return call('go_home', 'recover:home', { skill: 'go_to', args: { x: refuge[0], y: refuge[1], z: refuge[2], reach: 0 } }, '回家养伤', '刚受了伤，先回屋', 85);
    if (indoors && food >= 18)
      return call('rest', 'rest', { skill: 'rest', args: { ticks: 100 } }, '在家里养伤', '等伤好些再出门', 80);
  }
  const lieLow = health < BADLY_HURT || unseen && health < 12;
  if (!lieLow) return null;
  // Health only comes back on a nearly full stomach: eat first.
  if (food < 18 && count.food(inv) > 0 && !isBlocked('eat'))
    return call('eat', 'eat', { skill: 'eat' }, '吃东西回血', '伤得很重，吃饱才能回血', 82);
  if (food < 18) return null; // nothing to eat: finding food comes first (the brain's food rules)
  if (indoors) return call('rest', 'rest', { skill: 'rest', args: { ticks: 200 } }, '在家里养伤', '伤得很重，先歇着回血', 80);
  if (!isBlocked('dig_in') && obs.sky !== false)
    return call('shelter', 'dig_in', { skill: 'dig_in', args: { untilHealth: HEALED } }, '挖个坑躲着养伤',
      unseen ? '被看不见的怪物打伤了，先躲起来回血' : '伤得很重，先躲起来回血', 80);
  return null;
}
