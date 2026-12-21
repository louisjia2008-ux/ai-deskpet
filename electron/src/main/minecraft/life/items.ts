import type { SkillCall } from './protocol';

export type Inventory = Readonly<Record<string, number>>;

const sum = (inventory: Inventory, match: (id: string) => boolean): number =>
  Object.entries(inventory).reduce((total, [id, count]) => total + (match(id) ? count : 0), 0);

export const isLog = (id: string): boolean => /^minecraft:(?:stripped_)?[a-z_]+_(?:log|wood)$/u.test(id) && !id.includes('crimson') && !id.includes('warped');
export const isPlanks = (id: string): boolean => /^minecraft:[a-z_]+_planks$/u.test(id);
export const isWool = (id: string): boolean => /^minecraft:[a-z_]+_wool$/u.test(id);
export const isBed = (id: string): boolean => /^minecraft:[a-z_]+_bed$/u.test(id);
export const isWoodenDoor = (id: string): boolean => /^minecraft:[a-z_]+_door$/u.test(id) && id !== 'minecraft:iron_door' && id !== 'minecraft:copper_door' && !id.includes('copper');

/** Food she will eat, with how much it fills her. Raw chicken and rotten flesh are left out on purpose. */
export const FOOD: Readonly<Record<string, number>> = {
  'minecraft:bread': 5, 'minecraft:cooked_beef': 8, 'minecraft:cooked_porkchop': 8, 'minecraft:cooked_mutton': 6,
  'minecraft:cooked_chicken': 6, 'minecraft:cooked_rabbit': 5, 'minecraft:cooked_cod': 5, 'minecraft:cooked_salmon': 6,
  'minecraft:baked_potato': 5, 'minecraft:apple': 4, 'minecraft:carrot': 3, 'minecraft:beef': 3, 'minecraft:porkchop': 3,
  'minecraft:mutton': 2, 'minecraft:rabbit': 3, 'minecraft:cod': 2, 'minecraft:salmon': 2, 'minecraft:sweet_berries': 2, 'minecraft:melon_slice': 2, 'minecraft:potato': 1, 'minecraft:beetroot': 1,
  'minecraft:cookie': 2, 'minecraft:pumpkin_pie': 8, 'minecraft:mushroom_stew': 6, 'minecraft:rabbit_stew': 10, 'minecraft:beetroot_soup': 6,
};
export const RAW_MEAT: Readonly<Record<string, string>> = {
  'minecraft:beef': 'minecraft:cooked_beef', 'minecraft:porkchop': 'minecraft:cooked_porkchop', 'minecraft:mutton': 'minecraft:cooked_mutton',
  'minecraft:chicken': 'minecraft:cooked_chicken', 'minecraft:rabbit': 'minecraft:cooked_rabbit', 'minecraft:cod': 'minecraft:cooked_cod',
  'minecraft:salmon': 'minecraft:cooked_salmon', 'minecraft:potato': 'minecraft:baked_potato',
};

// Keep this aligned with BuildHut.BUILDING. Raw sand falls and cannot support a roof.
const masonry = new Set(['cobblestone', 'cobbled_deepslate', 'stone_bricks', 'bricks', 'mud_bricks', 'sandstone', 'red_sandstone']
  .map(block => 'minecraft:' + block));
export const terracotta = (id: string) => /^minecraft:(?:[a-z_]+_)?terracotta$/u.test(id) && !id.endsWith('_glazed_terracotta');
const hutBlock = (id: string) => isPlanks(id) || masonry.has(id) || terracotta(id);

export const wooden = '(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)';
const woodSlab = new RegExp('^minecraft:' + wooden + '_slab$', 'u');
export const count = {
  woodenSlabs: (inv: Inventory) => sum(inv, id => woodSlab.test(id)),
  logs: (inv: Inventory) => sum(inv, isLog),
  planks: (inv: Inventory) => sum(inv, isPlanks),
  sticks: (inv: Inventory) => inv['minecraft:stick'] ?? 0,
  cobblestone: (inv: Inventory) => (inv['minecraft:cobblestone'] ?? 0) + (inv['minecraft:cobbled_deepslate'] ?? 0),
  building: (inv: Inventory) => sum(inv, hutBlock),
  terracotta: (inv: Inventory) => sum(inv, terracotta),
  wool: (inv: Inventory) => sum(inv, isWool),
  food: (inv: Inventory) => sum(inv, id => (FOOD[id] ?? 0) > 0),
  ready: (inv: Inventory) => sum(inv, id => (FOOD[id] ?? 0) > 0 && (!(id in RAW_MEAT) || id === 'minecraft:potato')),
  meals: (inv: Inventory) => Object.entries(inv).reduce((total, [id, n]) => total + (FOOD[id] ?? 0) * n, 0),
  rawMeat: (inv: Inventory) => sum(inv, id => id in RAW_MEAT && id !== 'minecraft:potato'),
  seeds: (inv: Inventory) => (inv['minecraft:wheat_seeds'] ?? 0) + (inv['minecraft:carrot'] ?? 0) + (inv['minecraft:potato'] ?? 0) + (inv['minecraft:beetroot_seeds'] ?? 0),
  fuel: (inv: Inventory) => (inv['minecraft:coal'] ?? 0) * 8 + (inv['minecraft:charcoal'] ?? 0) * 8 + sum(inv, isPlanks) * 1.5 + sum(inv, isLog) * 1.5,
  beds: (inv: Inventory) => sum(inv, isBed),
  doors: (inv: Inventory) => sum(inv, isWoodenDoor),
  any: (inv: Inventory, ids: readonly string[]) => ids.reduce((total, id) => total + (inv[id] ?? 0), 0),
};

export const has = {
  pickaxe: (inv: Inventory) => Object.entries(inv).some(([id, n]) => n > 0 && id.endsWith('_pickaxe')),
  stonePickaxe: (inv: Inventory) => Object.entries(inv).some(([id, n]) => n > 0 && /(stone|iron|diamond|netherite)_pickaxe$/u.test(id)),
  axe: (inv: Inventory) => Object.keys(inv).some(id => id.endsWith('_axe')),
  sword: (inv: Inventory) => Object.keys(inv).some(id => id.endsWith('_sword')),
  weapon: (inv: Inventory) => Object.keys(inv).some(id => id.endsWith('_sword') || id.endsWith('_axe')),
  hoe: (inv: Inventory) => Object.entries(inv).some(([id, n]) => n > 0 && id.endsWith('_hoe')),
};

/** The wood she has most of, so planks, doors and the like match. */
export function mainWood(inv: Inventory): string {
  let best = 'oak', most = 0;
  for (const [id, n] of Object.entries(inv)) {
    const wood = /^minecraft:(?:stripped_)?([a-z_]+?)_(?:log|wood|planks)$/u.exec(id)?.[1];
    if (wood && n > most) { best = wood; most = n; }
  }
  return best;
}

/** Wool still to fetch for one bed: three of one colour (or what dye can make up), not three of any. */
export function woolShort(inv: Inventory, ctx: PlanContext): number {
  if (woolColour(inv) || dyeBedWool(inv, ctx)) return 0;
  let most = 0;
  for (const [id, n] of Object.entries(inv)) if (/^minecraft:[a-z_]+_wool$/u.test(id)) most = Math.max(most, n);
  return 3 - most;
}

export function woolColour(inv: Inventory, needed = 3): string | null {
  for (const [id, n] of Object.entries(inv)) {
    const colour = /^minecraft:([a-z_]+)_wool$/u.exec(id)?.[1];
    if (colour && n >= needed) return colour;
  }
  return null;
}

/** The wood of the logs she carries most of: planks must come from logs she actually has. */
export function logWood(inv: Inventory, topUp = false): string | null {
  let best: string | null = null, most = 0;
  for (const [id, n] of Object.entries(inv)) {
    const wood = /^minecraft:(?:stripped_)?([a-z_]+?)_(?:log|wood)$/u.exec(id)?.[1];
    if (!wood || topUp && !inv[`minecraft:${wood}_planks`]) continue;
    if (n > most) { best = wood; most = n; }
  }
  return best;
}

/** The planks she has at least {@code n} of, for recipes that need one wood (doors). */
export function planksWood(inv: Inventory, n: number): string | null {
  for (const [id, count] of Object.entries(inv)) {
    const wood = /^minecraft:([a-z_]+)_planks$/u.exec(id)?.[1];
    if (wood && count >= n) return wood;
  }
  return null;
}

/** What she needs crafted, and how much. */
export type Want = 'log' | 'planks' | 'stick' | 'crafting_table' | 'wooden_pickaxe' | 'stone_pickaxe' | 'stone_axe' | 'stone_sword' | 'wooden_hoe'
  | 'furnace' | 'chest' | 'door' | 'bed' | 'cobblestone' | 'wool' | 'building' | 'seeds' | 'food' | 'bread';

export interface PlanContext {
  /** A crafting table is close enough to walk to (the mod looks within 24 blocks). */
  tableNearby: boolean;
  /** Pick a free spot near her to put a crafting table down. */
  canPlaceTable: boolean;
  /** Recent dead ends, so she tries something else rather than the same thing again. */
  blocked: (skill: string) => boolean;
}

export type Step = { call: SkillCall; label: string } | { blocked: string };

const craft = (item: string, howMany: number, label: string): Step => ({ call: { skill: 'craft', args: { item, count: howMany } }, label });

// Only one-to-one recipes. Never spend a different food item (e.g. beetroot) to get dye.
const BED_COLOURS: [colour: string, name: string, flowers: string[], carriedSource?: string][] = [
  ['white', '白', ['lily_of_the_valley'], 'bone_meal'], ['yellow', '黄', ['dandelion']],
  ['red', '红', ['poppy', 'red_tulip']], ['blue', '蓝', ['cornflower']],
  ['light_gray', '淡灰', ['oxeye_daisy', 'azure_bluet', 'white_tulip']],
  ['pink', '粉', ['pink_tulip']], ['light_blue', '淡蓝', ['blue_orchid']],
  ['orange', '橙', ['orange_tulip']], ['magenta', '品红', ['allium']],
  ['black', '黑', [], 'ink_sac'], ['gray', '灰', []], ['brown', '棕', [], 'cocoa_beans'], ['purple', '紫', []],
  ['green', '绿', []], ['lime', '黄绿', []], ['cyan', '青', []],
];

export const dyeFlowers = BED_COLOURS.flatMap(([, , flowers]) => flowers.map(id => 'minecraft:' + id));

/** Dye only a complete mixed set. A local flower search is optional and never displaces a first roof. */
export function dyeBedWool(inv: Inventory, ctx: PlanContext, gather = false): Step | null {
  if (sum(inv, isWool) < 3 || woolColour(inv)) return null;
  const choices = BED_COLOURS.map(([colour, name, flowers, carriedSource]) => {
    const wool = 'minecraft:' + colour + '_wool', dye = 'minecraft:' + colour + '_dye';
    const pieces = 3 - (inv[wool] ?? 0);
    const missing = pieces - (inv[dye] ?? 0);
    const blocks = flowers.map(id => 'minecraft:' + id);
    const extra = carriedSource ? inv['minecraft:' + carriedSource] : 0;
    return { colour, name, wool, dye, pieces, missing, blocks,
      need: missing - (extra ?? 0) - blocks.reduce((n, id) => n + (inv[id] ?? 0), 0) };
  }).filter(c => !ctx.blocked('craft:' + c.wool) && (c.missing <= 0 || !ctx.blocked('craft:' + c.dye)))
    .sort((a, b) => a.pieces - b.pieces);
  const ready = choices.find(c => c.missing <= 0);
  if (ready) return craft(ready.wool, ready.pieces, '把羊毛染成' + ready.name + '色');
  const source = choices.find(c => c.need <= 0);
  if (source) return craft(source.dye, source.missing, '做' + source.name + '色染料');
  if (choices.some(c => c.colour === 'white') && (inv['minecraft:bone'] ?? 0) > 0 && !ctx.blocked('craft:minecraft:bone_meal'))
    return craft('minecraft:bone_meal', 3, '用骨头做骨粉');
  if (gather && !ctx.blocked('mine:dye')) {
    const dyeFlowers = choices.filter(c => c.blocks.length).map(c => ({ blocks: c.blocks, count: c.need }))
      .sort((a, b) => a.count - b.count);
    if (dyeFlowers.length)
      return { call: { skill: 'mine', args: { ...dyeFlowers[0], radius: 16, dyeFlowers } }, label: '找够染一张床的同色野花' };
  }
  return null;
}

/** Farm work accepts any hoe. A plan asking for a particular material still uses nextStep directly. */
export function farmHoeStep(inv: Inventory, ctx: PlanContext): Step | null {
  if (has.hoe(inv)) return null;
  // Seed 101: the last nearby tree went into the house, leaving enough stone and sticks for a hoe.
  if (count.planks(inv) < 2 && !count.logs(inv) && count.cobblestone(inv) >= 2 && count.sticks(inv) >= 2
    && !ctx.blocked('craft:minecraft:stone_hoe')) {
    if (ctx.tableNearby) return craft('minecraft:stone_hoe', 1, '用手头的圆石做石锄');
    if (ctx.canPlaceTable && inv['minecraft:crafting_table'])
      return { call: { skill: 'place', args: { items: ['minecraft:crafting_table'] } }, label: '放下工作台' };
  }
  return nextStep('wooden_hoe', 1, inv, ctx);
}

/**
 * The next single step toward having {@code amount} of {@code want}, from what she carries now.
 * She re-plans after every step, so this never needs to look further than one move ahead.
 */
export function nextStep(want: Want, amount: number, inv: Inventory, ctx: PlanContext, depth = 0): Step | null {
  if (depth > 6) return { blocked: 'too_deep' };
  const needTable = (): Step | null => {
    if (ctx.tableNearby) return null;
    if ((inv['minecraft:crafting_table'] ?? 0) > 0) return ctx.canPlaceTable ? { call: { skill: 'place', args: { items: ['minecraft:crafting_table'] } }, label: '放下工作台' } : { blocked: 'no_place_for_table' };
    return nextStep('crafting_table', 1, inv, ctx, depth + 1);
  };
  const ingredients = (needs: ReadonlyArray<[Want, number]>): Step | null => {
    for (const [item, n] of needs) {
      const step = nextStep(item, n, inv, ctx, depth + 1);
      if (step) return step;
    }
    return null;
  };
  switch (want) {
    case 'log':
      if (count.logs(inv) >= amount) return null;
      return ctx.blocked('chop_tree') ? { blocked: 'no_trees' } : { call: { skill: 'chop_tree', args: { radius: 40 } }, label: '去砍树' };
    case 'planks': {
      if (count.planks(inv) >= amount) return null;
      const logsNeeded = Math.ceil((amount - count.planks(inv)) / 4);
      const logs = logWood(inv);
      if (count.logs(inv) === 0 || !logs) return nextStep('log', Math.min(logsNeeded, 16), inv, ctx, depth + 1);
      return craft(`minecraft:${logs}_planks`, Math.min(64, Math.min(logsNeeded, count.logs(inv)) * 4), '把原木做成木板');
    }
    case 'stick':
      if (count.sticks(inv) >= amount) return null;
      if (count.planks(inv) < 2) return nextStep('planks', 2, inv, ctx, depth + 1);
      return craft('minecraft:stick', Math.max(4, amount - count.sticks(inv)), '做木棍');
    case 'crafting_table':
      if ((inv['minecraft:crafting_table'] ?? 0) >= amount) return null;
      if (count.planks(inv) < 4) return nextStep('planks', 4, inv, ctx, depth + 1);
      return craft('minecraft:crafting_table', 1, '做一个工作台');
    case 'wooden_pickaxe': case 'wooden_hoe': {
      if ((inv[`minecraft:${want}`] ?? 0) >= amount) return null;
      const before = ingredients([['planks', want === 'wooden_hoe' ? 2 : 3], ['stick', 2]]);
      return before ?? needTable() ?? craft(`minecraft:${want}`, 1, want === 'wooden_hoe' ? '做一把木锄' : '做一把木镐');
    }
    case 'stone_pickaxe': case 'stone_axe': case 'stone_sword': {
      if ((inv[`minecraft:${want}`] ?? 0) >= amount) return null;
      const stones = want === 'stone_sword' ? 2 : 3, sticks = want === 'stone_sword' ? 1 : 2;
      const before = ingredients([['cobblestone', stones], ['stick', sticks]]);
      const names: Record<string, string> = { stone_pickaxe: '做一把石镐', stone_axe: '做一把石斧', stone_sword: '做一把石剑' };
      return before ?? needTable() ?? craft(`minecraft:${want}`, 1, names[want]!);
    }
    case 'cobblestone':
      if (count.cobblestone(inv) >= amount) return null;
      if (!has.pickaxe(inv)) return nextStep('wooden_pickaxe', 1, inv, ctx, depth + 1);
      return ctx.blocked('mine') ? { blocked: 'no_stone' }
        : { call: { skill: 'mine', args: { blocks: ['minecraft:stone', 'minecraft:cobblestone', 'minecraft:deepslate'], count: Math.min(24, amount - count.cobblestone(inv) + 2), radius: 24, shallow: true } }, label: '去浅层找石料' };
    case 'furnace':
      if ((inv['minecraft:furnace'] ?? 0) >= amount) return null;
      return ingredients([['cobblestone', 8]]) ?? needTable() ?? craft('minecraft:furnace', 1, '做一个熔炉');
    case 'chest':
      if ((inv['minecraft:chest'] ?? 0) >= amount) return null;
      return ingredients([['planks', 8]]) ?? needTable() ?? craft('minecraft:chest', 1, '做一个箱子');
    case 'door': {
      if (count.doors(inv) >= amount) return null;
      const doorWood = planksWood(inv, 6);
      if (!doorWood) {
        const logs = logWood(inv);
        if (logs) return craft(`minecraft:${logs}_planks`, Math.min(8, count.logs(inv) * 4), '把原木做成木板');
        return nextStep('log', 2, inv, ctx, depth + 1);
      }
      return needTable() ?? craft(`minecraft:${doorWood}_door`, 3, '做一扇门');
    }
    default: return supplies(want, amount, inv, ctx, depth, ingredients, needTable);
  }
}

function supplies(want: Want, amount: number, inv: Inventory, ctx: PlanContext, depth: number,
  ingredients: (needs: ReadonlyArray<[Want, number]>) => Step | null, needTable: () => Step | null): Step | null {
  switch (want) {
    case 'wool':
      if (woolColour(inv, amount)) return null;
      // Four string make a white wool: spiders are a second source where sheep are few (seed 20261209: two sheep in
      // the whole land around, each a different colour).
      if ((inv['minecraft:string'] ?? 0) >= 4) return craft('minecraft:white_wool', 1, '用线做羊毛');
      if (!ctx.blocked('hunt:sheep') && !ctx.blocked('shear')) {
        if (inv['minecraft:shears']) return { call: { skill: 'shear' }, label: '剪羊毛做床' };
        if ((inv['minecraft:iron_ingot'] ?? 0) >= 2 && !ctx.blocked('craft:minecraft:shears'))
          return craft('minecraft:shears', 1, '做一把剪羊毛的剪刀');
      }
      if (!ctx.blocked('hunt:sheep')) return { call: { skill: 'hunt', args: { animals: ['minecraft:sheep'], count: 1, radius: 40 } }, label: '找羊取羊毛' };
      // No sheep near: spiders, by day when they leave her be, and only with a sword to take them on.
      if (has.sword(inv) && !ctx.blocked('hunt:spider'))
        return { call: { skill: 'hunt', args: { animals: ['minecraft:spider'], count: 2, radius: 32 } }, label: '打蜘蛛取线' };
      return { blocked: 'no_sheep' };
    case 'bed': {
      if (count.beds(inv) >= amount) return null;
      const colour = woolColour(inv);
      if (!colour) return dyeBedWool(inv, ctx) ?? nextStep('wool', 3, inv, ctx, depth + 1);
      return ingredients([['planks', 3]]) ?? needTable() ?? craft(`minecraft:${colour}_bed`, 1, '做一张床');
    }
    case 'building': {
      const missing = amount - count.building(inv);
      if (missing <= 0) return null;
      const wood = logWood(inv);
      if ((!wood || ctx.blocked('craft:minecraft:' + wood + '_planks')) && has.pickaxe(inv) && !ctx.blocked('mine'))
        return nextStep('cobblestone', count.cobblestone(inv) + Math.min(24, missing), inv, ctx, depth + 1);
      return nextStep('planks', count.planks(inv) + Math.min(32, missing), inv, ctx, depth + 1);
    }
    case 'seeds':
      if (count.seeds(inv) >= amount) return null;
      return ctx.blocked('mine:grass') ? { blocked: 'no_grass' }
        : { call: { skill: 'mine', args: {
          blocks: ['minecraft:short_grass', 'minecraft:tall_grass', 'minecraft:fern', 'minecraft:large_fern'], count: 16, radius: 24,
        } }, label: '拔草找种子' };
    case 'bread':
      if ((inv['minecraft:bread'] ?? 0) >= amount) return null;
      if ((inv['minecraft:wheat'] ?? 0) < 3) return { blocked: 'no_wheat' };
      return needTable() ?? craft('minecraft:bread', Math.min(amount - (inv['minecraft:bread'] ?? 0), Math.floor((inv['minecraft:wheat'] ?? 0) / 3)), '烤面包');
    case 'food':
      if (count.food(inv) >= amount) return null;
      if ((inv['minecraft:wheat'] ?? 0) >= 3) return nextStep('bread', (inv['minecraft:bread'] ?? 0) + 1, inv, ctx, depth + 1);
      return ctx.blocked('hunt:food') ? { blocked: 'no_food_animals' }
        : { call: { skill: 'hunt', args: { animals: ['minecraft:cow', 'minecraft:pig', 'minecraft:sheep', 'minecraft:chicken', 'minecraft:rabbit'], count: 2, radius: 40 } }, label: '去找吃的' };
    default: return null;
  }
}

/** Blocks a 5x5 hut takes (walls, flat roof, the pillar she roofs it from), with a margin for filling uneven ground. */
export const HUT_BLOCKS = 64;
