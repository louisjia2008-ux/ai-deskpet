import { count, nextStep, type Inventory, type PlanContext, type Step } from '../../items';

/** The iron line, in the order a careful player makes it: defend, block, dig, then cover the body.
 * Ingots and sticks are the vanilla recipes. Worn armour still counts as owned. */
export const IRON_GEAR = [
  { id: 'minecraft:iron_sword', ingots: 2, sticks: 1, planks: 0, name: '铁剑' },
  // One ingot against the archers that cause most of her deaths.
  { id: 'minecraft:shield', ingots: 1, sticks: 0, planks: 6, name: '盾牌' },
  { id: 'minecraft:iron_pickaxe', ingots: 3, sticks: 2, planks: 0, name: '铁镐' },
  // Puts out a fire where no water is near, and later stops lava below y 0.
  { id: 'minecraft:bucket', ingots: 3, sticks: 0, planks: 0, name: '水桶' },
  { id: 'minecraft:iron_chestplate', ingots: 8, sticks: 0, planks: 0, name: '铁胸甲' },
  { id: 'minecraft:iron_helmet', ingots: 5, sticks: 0, planks: 0, name: '铁头盔' },
  { id: 'minecraft:iron_leggings', ingots: 7, sticks: 0, planks: 0, name: '铁护腿' },
  { id: 'minecraft:iron_boots', ingots: 4, sticks: 0, planks: 0, name: '铁靴子' },
] as const;
export type Gear = typeof IRON_GEAR[number];

const owned = (inv: Inventory, id: string) => (inv[id] ?? 0) > 0
  || id === 'minecraft:bucket' && (inv['minecraft:water_bucket'] ?? 0) > 0
  // A better piece in the same slot makes the iron one pointless.
  || (inv[id.replace('iron_', 'diamond_')] ?? 0) > 0 || (inv[id.replace('iron_', 'netherite_')] ?? 0) > 0;

export const nextGear = (inv: Inventory): Gear | undefined => IRON_GEAR.find(g => !owned(inv, g.id));

/** What the owner sees: the pieces she has and what comes next. */
export function gearSummary(inv: Inventory): { owned: string[]; next: { name: string; ingots: number } | null } {
  const next = nextGear(inv);
  return { owned: IRON_GEAR.filter(g => owned(inv, g.id)).map(g => g.name), next: next ? { name: next.name, ingots: next.ingots } : null };
}

/** Ingots still needed for every piece she does not own yet. */
export const gearIngots = (inv: Inventory) => IRON_GEAR.reduce((sum, g) => sum + (owned(inv, g.id) ? 0 : g.ingots), 0);

export const ingots = (inv: Inventory) => inv['minecraft:iron_ingot'] ?? 0;

/** An empty bucket is only half the piece: it is filled at the nearest water she can reach from the bank. */
export const emptyBucket = (inv: Inventory) => (inv['minecraft:bucket'] ?? 0) > 0 && !inv['minecraft:water_bucket'];

/** The next crafting step for the next piece, or null when she has to fetch iron or a table first. */
export function gearStep(inv: Inventory, ctx: PlanContext): Step | null {
  const gear = nextGear(inv);
  if (!gear || ingots(inv) < gear.ingots || !ctx.tableNearby) return null;
  if (gear.planks && count.planks(inv) < gear.planks) return nextStep('planks', gear.planks, inv, ctx);
  if (gear.sticks && count.sticks(inv) < gear.sticks) return nextStep('stick', gear.sticks, inv, ctx);
  return { call: { skill: 'craft', args: { item: gear.id, count: 1 } }, label: `做${gear.name}` };
}

const DIAMOND_TOOLS = [
  { id: 'minecraft:diamond_pickaxe', gems: 3, sticks: 2, name: '钻石镐' },
  { id: 'minecraft:diamond_sword', gems: 2, sticks: 1, name: '钻石剑' },
] as const;

export function diamondGoal(inv: Inventory) {
  const tools = DIAMOND_TOOLS.filter(g => !inv[g.id] && !inv[g.id.replace('diamond_', 'netherite_')]);
  const next = tools[0], held = inv['minecraft:diamond'] ?? 0;
  return next && { next, short: Math.max(0, next.gems - held), debt: tools.reduce((n, g) => n + g.gems, 0) - held };
}

export function diamondStep(inv: Inventory, ctx: PlanContext): Step | null {
  const goal = diamondGoal(inv);
  if (!goal || goal.short || !ctx.tableNearby) return null;
  const { next } = goal;
  if (count.sticks(inv) < next.sticks) return nextStep('stick', next.sticks, inv, ctx);
  return { call: { skill: 'craft', args: { item: next.id, count: 1 } }, label: `做${next.name}` };
}
