import { count, isBed, isLog, isPlanks, isWoodenDoor, isWool, nextStep, woolColour } from './items';
import type { Inventory, PlanContext, Step, Want } from './items';

import type { Pos } from '../protocol';

interface SupplyContext extends PlanContext {
  charcoalFurnace?: Pos | undefined;
  furnace?: Pos | null;
  table?: Pos | null;
}

const mine = (blocks: string[], amount: number, label: string): Step => ({
  call: { skill: 'mine', args: { blocks, count: Math.min(16, amount), radius: 32 } }, label,
});
const craft = (item: string, label: string): Step => ({ call: { skill: 'craft', args: { item, count: 1 } }, label });

/** A bed of any colour can be dyed in the inventory with a single red dye. */
function redBed(inv: Inventory, context: PlanContext): Step | null {
  if (!count.beds(inv)) {
    if (woolColour(inv) || !context.blocked('hunt:sheep')) return nextStep('bed', 1, inv, context);
    return null;
  }
  if (inv['minecraft:red_dye']) return craft('minecraft:red_bed', '把床染成红色');
  if (count.any(inv, ['minecraft:poppy', 'minecraft:red_tulip', 'minecraft:beetroot', 'minecraft:rose_bush']))
    return craft('minecraft:red_dye', '制作红色染料');
  return mine(['minecraft:poppy', 'minecraft:red_tulip'], 1, '找红花给床染色');
}

function torch(inv: Inventory, context: SupplyContext): Step | null {
  if (!count.sticks(inv)) return nextStep('stick', 1, inv, context);
  if (inv['minecraft:charcoal'] || inv['minecraft:coal']) return craft('minecraft:torch', '制作火把');
  const furnace = context.charcoalFurnace ?? context.furnace;
  if (!context.charcoalFurnace && (!context.furnace || context.blocked('supply:busy'))) {
    if (!inv['minecraft:furnace']) return nextStep('furnace', 1, inv, context);
    return { call: { skill: 'place', args: { items: ['minecraft:furnace'], workshop: true } }, label: '另放一个熔炉烧炭' };
  }
  if (furnace && !context.blocked('supply:charcoal')) {
    // Smelt only one log. Keep planks for fuel so the input cannot consume its own fuel.
    if (!count.planks(inv)) return nextStep('planks', 1, inv, context);
    if (!count.logs(inv)) return nextStep('log', 1, inv, context);
    const [x, y, z] = furnace;
    return { call: { skill: 'smelt', args: { x, y, z, items: ['#minecraft:logs_that_burn'], count: 1 } }, label: '烧木炭做火把' };
  }
  if (!Object.keys(inv).some(key => key.endsWith('_pickaxe'))) return nextStep('wooden_pickaxe', 1, inv, context);
  return mine(['minecraft:coal_ore', 'minecraft:deepslate_coal_ore'], 1, '找煤炭做火把');
}

/** Reuse her material planner without mistaking a different wood or stone for the plan's exact block. */
export function nextPlanMaterial(id: string, shortage: number, inventory: Inventory, context: SupplyContext): Step | null {
  const step = supplyStep(id, shortage, inventory, { ...context, tableNearby: context.tableNearby || !!context.table });
  if (!step || !('call' in step)) return step;
  if (context.table && !context.tableNearby && step.call.skill === 'craft'
    && /_(door|bed|pickaxe|hoe)$|:(chest|furnace)$/u.test(String(step.call.args?.item))) {
    const [x, y, z] = context.table;
    return { call: { skill: 'go_to', args: { x, y, z, reach: 4 } }, label: '回工作台制作建材' };
  }
  return step;
}

function supplyStep(id: string, shortage: number, inventory: Inventory, context: SupplyContext): Step | null {
  if (shortage <= 0) return null;
  if (id === 'minecraft:dirt') return mine(['minecraft:dirt', 'minecraft:grass_block'], shortage, '采集填地和搭架用的泥土');
  if (id === 'minecraft:torch') return torch(inventory, context);
  if (id === 'minecraft:red_bed' && (inventory['minecraft:red_wool'] ?? 0) < 3) {
    const spare = { ...inventory };
    delete spare[id];
    return redBed(spare, context);
  }
  let requiredLog: string | undefined;
  const inv = { ...inventory };
  const amount = (inventory[id] ?? 0) + shortage;
  const keepWood = (wood: string): void => {
    for (const key of Object.keys(inv)) {
      if (isPlanks(key) && key !== `minecraft:${wood}_planks` || isLog(key) && key !== `minecraft:${wood}_log` && key !== `minecraft:${wood}_wood`
        && key !== `minecraft:stripped_${wood}_log` && key !== `minecraft:stripped_${wood}_wood`) delete inv[key];
    }
  };
  let want: Want;
  if (isPlanks(id)) {
    const wood = id.slice(10, -7);
    keepWood(wood);
    requiredLog = `minecraft:${wood}_log`;
    want = 'planks';
  } else if (isLog(id)) {
    for (const key of Object.keys(inv)) if (isLog(key) && key !== id) delete inv[key];
    requiredLog = id;
    want = 'log';
  } else if (isWoodenDoor(id)) {
    keepWood(id.slice(10, -5));
    for (const key of Object.keys(inv)) if (isWoodenDoor(key) && key !== id) delete inv[key];
    requiredLog = id.slice(0, -5) + '_log';
    want = 'door';
  } else if (isBed(id)) {
    const wool = `${id.slice(0, -4)}_wool`;
    for (const key of Object.keys(inv)) if (isBed(key) && key !== id || isWool(key) && key !== wool) delete inv[key];
    // Her existing wool planner cannot dye a specific colour. Use it only when the exact bed recipe is ready.
    if ((inv[wool] ?? 0) < 3 && wool !== 'minecraft:white_wool') return null;
    if (wool === 'minecraft:white_wool' && !(inv[wool] ?? 0) && Object.keys(inventory).some(isWool)) return null;
    want = 'bed';
  } else if (id === 'minecraft:cobblestone' || id === 'minecraft:cobbled_deepslate') {
    delete inv[id === 'minecraft:cobblestone' ? 'minecraft:cobbled_deepslate' : 'minecraft:cobblestone'];
    want = 'cobblestone';
  } else {
    const wants: Record<string, Want> = {
      'minecraft:stick': 'stick', 'minecraft:crafting_table': 'crafting_table', 'minecraft:chest': 'chest',
      'minecraft:furnace': 'furnace', 'minecraft:wooden_hoe': 'wooden_hoe', 'minecraft:wheat_seeds': 'seeds',
      'minecraft:wooden_pickaxe': 'wooden_pickaxe', 'minecraft:stone_pickaxe': 'stone_pickaxe',
    };
    const found = wants[id];
    if (!found) return null;
    want = found;
    if (want === 'seeds') {
      delete inv['minecraft:carrot']; delete inv['minecraft:potato']; delete inv['minecraft:beetroot_seeds'];
    }
  }
  const step = nextStep(want, amount, inv, context);
  if (requiredLog && step && 'call' in step && step.call.skill === 'chop_tree') {
    step.call.args = { radius: 48, log: requiredLog };
  }
  if (step && 'call' in step && step.call.skill === 'mine' && want === 'cobblestone') {
    step.call.args = { ...step.call.args, blocks: id === 'minecraft:cobblestone'
      ? ['minecraft:stone'] : ['minecraft:deepslate'] };
  }
  return step;
}
