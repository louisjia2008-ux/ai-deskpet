import { z } from 'zod';
import type { Intention } from '../brain/common';
import type { Need } from '../brain/plan/ledger';
import type { Observation, SkillName } from '../protocol';
import mechanics from './mechanics.json';

export const entities = new Map(mechanics.entities.map(row => [row.id, row]));
const biomes = new Set(mechanics.biomes.map(row => row.id));
const registryId = (registry: { has(id: string): boolean }) => z.string().refine(s => registry.has(s));
const skills = [
  'repair_picks', 'station_run', 'station_survey', 'prospect_iron', 'portal_scout', 'collection_station', 'auto_smelter',
  'go_to', 'collect', 'chop_tree', 'mine', 'craft', 'place', 'eat', 'sleep', 'chest_store', 'chest_take', 'compost',
  'farm', 'forage', 'grow_grass', 'gather_seeds', 'fight', 'flee', 'follow', 'give', 'wander', 'rest', 'smelt',
  'smelt_collect', 'hunt', 'shear', 'build_hut', 'renovate', 'lay_rug', 'light_hut', 'reopen_path', 'rear_exit',
  'build_plan', 'explore', 'dig_in', 'dig_out', 'fill_bucket', 'build_pen', 'lure', 'breed',
] as const satisfies readonly SkillName[];
const needs = [
  'hut', 'bed', 'pick', 'sword', 'food', 'field', 'bake', 'cook', 'furnish', 'wood', 'store', 'stone',
  'shears', 'iron', 'gear', 'diamond', 'station', 'renovate', 'visit', 'return',
  'pen', 'lure', 'breed', 'bedding', 'meat', 'expand',
] as const satisfies readonly Need['id'][];
const craft = mechanics.items.map(id => 'craft:' + id);
const methods = new Set<string>([
  ...skills, ...craft, 'compost:leaves', 'farm:new', 'farm:terrace', 'flee:heat', 'flee:local', 'furnish:chest',
  'furnish:furnace', 'granary:store:seeds', 'granary:store:wheat', 'pasture:home', 'repair_hut', 'store',
  'go_home', 'go_home:hut', 'go_home:repair', 'granary:take:seeds', 'granary:take:wheat', 'home:furniture', 'home:stroll',
  'hunt:food', 'hunt:sheep', 'hunt:spider', 'iron:mine', 'iron:return', 'iron:shift', 'diamond:shift', 'iron:smelt', 'mine:dye',
  'mine:grass', 'mine:kindling', 'pantry:store', 'pantry:take', 'pasture:wood', 'place:bed', 'seeds:revisit',
  'shelter:hut', 'station:pass', 'station:smelt', 'stock:wood', 'stone:quarry', 'stone:scout', 'store:clay',
  'store:rock', 'store:surplus', 'supply:charcoal', 'wool:collect', 'wool:web', 'visit', 'fight:last', 'fight:sortie', 'fill_bucket:here',
  ...['cow', 'pig', 'rabbit', 'sheep', 'chicken'].map(name => 'goto:sighting:minecraft:' + name),
  'herd:scout', 'pen:shear', 'pen:meat',
  ...['cow', 'pig', 'sheep', 'chicken'].flatMap(name => ['breed:minecraft:' + name, 'lure:minecraft:' + name]),
]);

export function methodKey(action: Intention): string | null {
  // A visit index refers to this map. Unknown methods cannot supply evidence for some other recipe.
  if (/^visit:\d+$/u.test(action.key)) return 'visit';
  return methods.has(action.key) ? action.key : null;
}

const range = z.enum(['touch', 'near', 'middle', 'far', 'beyond']);
export const lowerBound = { touch: 0, near: 3, middle: 6, far: 10, beyond: 16 };
function bucket(d: number) {
  return d < 3 ? 'touch' : d < 6 ? 'near' : d < 10 ? 'middle' : d < 16 ? 'far' : 'beyond';
}

export const conditionSchema = z.strictObject({
  skill: z.enum(skills).nullable(), method: registryId(methods).nullable(), need: z.enum(needs).nullable(),
  terrain: z.enum(['open', 'covered', 'water', 'unknown']),
  mob: registryId(entities).nullable(), distance: range.nullable(),
});
export type Condition = z.infer<typeof conditionSchema>;

export const featureSchema = conditionSchema.extend({
  biome: registryId(biomes).nullable(),
  time: z.enum(['morning', 'day', 'dusk', 'night']),
  light: z.enum(['dark', 'dim', 'bright']).nullable(),
  health: z.enum(['critical', 'hurt', 'fit']).nullable(),
  weapon: z.enum(['none', 'wood', 'stone', 'iron', 'diamond', 'netherite']).nullable(),
  armor: z.enum(['none', 'light', 'heavy']).nullable(),
  shield: z.boolean().nullable(),
});
export type Features = z.infer<typeof featureSchema>;
export const incidentSchema = z.strictObject({
  kind: z.enum(['death', 'burst', 'flee', 'failure']), features: featureSchema,
});
export type Incident = z.infer<typeof incidentSchema>;

export function condition({ skill, method, need, terrain, mob, distance }: Features): Condition {
  return { skill, method, need, terrain, mob, distance };
}

function weapon(inv: Observation['inventory']): Features['weapon'] {
  if (!inv) return null;
  for (const tier of ['netherite', 'diamond', 'iron', 'stone', 'wooden', 'golden'] as const) {
    if (inv['minecraft:' + tier + '_sword'] || inv['minecraft:' + tier + '_axe'])
      return tier === 'wooden' || tier === 'golden' ? 'wood' : tier;
  }
  return 'none';
}

type Context = Pick<Observation, 'threats' | 'health'> & { attacker?: string | undefined };

export function features(obs: Observation, action: Intention | null, need: Condition['need'], event?: Context): Features {
  const { biome, light, armor, inventory, sky } = obs, time = obs.time.timeOfDay;
  const health = event?.health ?? obs.health;
  const attacker = event?.attacker;
  const closest = (event?.threats ?? obs.threats ?? [])
    .filter(t => entities.has(t.type) && (!attacker || t.type === attacker))
    .sort((a, b) => a.distance - b.distance)[0];
  return {
    skill: action?.call.skill ?? null, method: action ? methodKey(action) : null, need,
    biome: biome && biomes.has(biome) ? biome : null,
    mob: attacker ? (entities.has(attacker) ? attacker : null) : closest?.type ?? null,
    distance: closest ? bucket(closest.distance) : null,
    terrain: obs.inWater || obs.afloat ? 'water' : sky === undefined ? 'unknown' : sky ? 'open' : 'covered',
    time: time >= 23_460 || time < 3000 ? 'morning' : time < 9000 ? 'day' : time < 12_542 ? 'dusk' : 'night',
    light: light === undefined ? null : light === 0 ? 'dark' : light <= 7 ? 'dim' : 'bright',
    health: health === undefined ? null : health <= 6 ? 'critical' : health < 14 ? 'hurt' : 'fit',
    weapon: weapon(inventory), shield: inventory ? !!inventory['minecraft:shield'] : null,
    armor: armor === undefined ? null : armor === 0 ? 'none' : armor < 12 ? 'light' : 'heavy',
  };
}
