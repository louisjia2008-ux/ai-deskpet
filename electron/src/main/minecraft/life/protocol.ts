import { z } from 'zod';
import { minecraftSurveyPlanStatusSchema } from '../../../shared/minecraft-dedicated';

/** Block position as the mod reports it: [x, y, z]. */
export const posSchema = z.tuple([z.number().int(), z.number().int(), z.number().int()]);
export type Pos = z.infer<typeof posSchema>;

export const mineReportSchema = z.object({
  home: posSchema, trail: z.array(posSchema).max(160),
  steps: z.number().int().min(0).max(32), dug: z.number().int().nonnegative(),
  lamps: z.number().int().nonnegative(), raw: z.number().int().nonnegative(),
  deep: z.boolean().optional(), diamonds: z.number().int().nonnegative().optional(),
  why: z.string().max(32), returned: z.boolean(), branch: z.boolean().optional(), junction: posSchema.optional(),
}).refine(({ home, trail, steps }) => {
  const seen = new Set<string>();
  return steps <= Math.max(0, trail.length - 1) && trail.every((p, i) => {
    if (seen.has(p.join(','))) return false;
    seen.add(p.join(','));
    if (!i) return distance(home, p) <= 32;
    const prev = trail[i - 1]!;
    return Math.abs(p[0] - home[0]) <= 52 && Math.abs(p[2] - home[2]) <= 52
      && Math.abs(p[0] - prev[0]) + Math.abs(p[2] - prev[2]) === 1 && (p[1] === prev[1] || p[1] === prev[1] - 1);
  });
}, 'invalid mine route');
export type MineReport = z.infer<typeof mineReportSchema>;

export const outcomeSchema = z.object({
  ok: z.boolean().optional(),
  running: z.boolean().optional(),
  progress: z.boolean().optional(),
  wait: z.object({ reason: z.string().max(200), untilTick: z.number() }).optional(),
  kind: z.enum(['target', 'start', 'material', 'interrupted', 'environment']).optional(),
  reason: z.string().max(200).optional(),
  facts: z.record(z.string(), z.unknown()).optional(),
});
export type Outcome = z.infer<typeof outcomeSchema>;

const threatSchema = z.object({ type: z.string().max(100), distance: z.number(), at: posSchema.optional(),
  targeting: z.boolean().optional(), hidden: z.boolean().optional(), confined: z.boolean().optional(),
  terrainScreen: z.boolean().optional(), rockLayers: z.boolean().optional(), ledgeBelow: z.boolean().optional(),
  screenedDoor: posSchema.optional(), closedDoor: z.boolean().optional() });

export const sightingSchema = z.object({
  type: z.enum(['minecraft:sheep', 'minecraft:cow', 'minecraft:pig', 'minecraft:chicken', 'minecraft:rabbit']),
  at: posSchema,
  count: z.number().int().positive(),
});

export const livestock = ['minecraft:sheep', 'minecraft:cow', 'minecraft:pig', 'minecraft:chicken'] as const;
export type Livestock = typeof livestock[number];
const animals = z.number().int().nonnegative();
const penSchema = z.object({
  gate: posSchema, inward: z.enum(['north', 'east', 'south', 'west']),
  // An unloaded site has a location but no new evidence about the fence or its occupants.
  missing: animals.max(17).optional(), gateMissing: z.boolean().optional(), closed: z.boolean().optional(),
  herds: z.array(z.object({
    type: z.enum(livestock), adults: animals, young: animals, ready: animals, wool: z.boolean(),
  })).max(livestock.length).optional(),
});

export const observationSchema = z.object({
  present: z.boolean(),
  wanted: z.boolean().optional(),
  nameTaken: z.boolean().optional(),
  time: z.object({ tick: z.number(), day: z.number().int(), timeOfDay: z.number().int(), raining: z.boolean(), thundering: z.boolean() }),
  owner: z.object({ name: z.string().max(32), mode: z.string().max(32), at: posSchema, dimension: z.string().max(128), distance: z.number().optional() }).optional(),
  alive: z.boolean().optional(),
  at: posSchema.optional(),
  dimension: z.string().max(128).optional(),
  health: z.number().optional(),
  food: z.number().optional(),
  saturation: z.number().optional(),
  air: z.number().optional(),
  sleeping: z.boolean().optional(),
  inLava: z.boolean().optional(),
  onFire: z.boolean().optional(),
  inWater: z.boolean().optional(),
  /** In water with nothing under her feet: swimming, or sinking. */
  afloat: z.boolean().optional(),
  light: z.number().optional(),
  biome: z.string().max(128).optional(),
  armor: z.number().int().nonnegative().optional(),
  sky: z.boolean().optional(),
  surface: z.boolean().optional(),
  enclosedPit: z.boolean().optional(),
  bed: posSchema.optional(),
  inventory: z.record(z.string(), z.number().int()).optional(),
  freeSlots: z.number().int().optional(),
  pickUses: z.number().int().nonnegative().optional(),
  workPickUses: z.number().int().nonnegative().optional(),
  ironChestplate: z.boolean().optional(),
  stoneUses: z.number().int().nonnegative().optional(),
  /** Already included in inventory. Mining keeps the last durability point. */
  spentPicks: z.record(z.string().max(128), z.number().int().min(1).max(41)).optional().catch(undefined),
  wornPicks: z.number().int().min(0).max(36).optional(),
  furnaceWork: posSchema.optional(),
  stationWork: z.object({ chest: posSchema, smelter: z.boolean() }).optional(),
  threats: z.array(threatSchema).max(64).optional(),
  hutDoors: z.array(z.object({ at: posSchema, open: z.boolean(), powered: z.boolean() })).max(4).optional(),
  /** Still observed, but currently separated on all sides by solid terrain. */
  sealedBelow: z.array(threatSchema).max(64).optional(),
  sightings: z.array(sightingSchema).max(12).optional(),
  penCapacity: z.number().int().positive().optional(), pen: penSchema.optional(),
  forage: z.object({ seeds: z.boolean(), berries: posSchema.optional(), grass: posSchema.optional(),
    turf: posSchema.optional(), reusableBin: z.boolean().optional() }).optional(),
  /** A local survey with the same reach/eligibility as the actual skill. Missing on older bodies. */
  fibres: z.object({ sheep: z.boolean(), spider: z.boolean(), loose: z.boolean(), web: z.boolean().optional() }).optional(),
  trailTree: posSchema.optional(),
  task: z.object({ taskId: z.string(), skill: z.string(), mine: mineReportSchema.optional(), covered: z.boolean().optional(),
    exiting: z.boolean().optional(), changes: z.number().int().nonnegative().optional() }).optional(),
  /** Server truth for the owner's wand preview and the plan she is building. */
  plan: minecraftSurveyPlanStatusSchema.nullable().optional(),
  /** Exact item shortages, refreshed against her current inventory by the server. */
  planMissing: z.record(z.string(), z.number().int().nonnegative()).optional(),
});
export type Observation = z.infer<typeof observationSchema>;

export const lifeResponseSchema = z.object({
  requestId: z.string().max(100),
  ok: z.boolean(),
  error: z.string().max(1000).optional(),
  accepted: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  state: observationSchema.optional(),
  departed: observationSchema.optional(),
  found: z.array(z.object({ block: z.string().max(100), at: posSchema })).max(32).optional(),
});
export type LifeResponse = z.infer<typeof lifeResponseSchema>;

export const lifeEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('done'), taskId: z.string().max(100), skill: z.string().max(50), outcome: outcomeSchema,
    elapsedTicks: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal('danger'), tick: z.number().optional(), health: z.number(), hurt: z.boolean(), cause: z.string().max(100).optional(),
    lowAir: z.boolean().optional(),
    loss: z.number().positive().optional(), attacker: z.string().max(100).optional(),
    threats: z.array(threatSchema).max(64), during: z.string().max(50).optional() }),
  z.object({ type: z.literal('died'), cause: z.string().max(100), attacker: z.string().max(100).optional(), message: z.string().max(500),
    at: posSchema, dimension: z.string().max(128) }),
  z.object({ type: z.literal('left_lava'), at: posSchema }),
  z.object({ type: z.literal('respawned'), tick: z.number().optional(), at: posSchema }),
  z.object({ type: z.literal('chat'), from: z.string().max(32), text: z.string().max(256) }),
  z.object({ type: z.literal('world'), event: z.record(z.string(), z.unknown()) }),
]);
export type LifeEvent = z.infer<typeof lifeEventSchema>;

export type SkillName = 'repair_picks' | 'station_run' | 'station_survey' | 'prospect_iron' | 'portal_scout' | 'collection_station' | 'auto_smelter' | 'go_to' | 'collect' | 'chop_tree' | 'mine' | 'craft' | 'place' | 'eat' | 'sleep' | 'chest_store' | 'chest_take'
  | 'compost'
  | 'build_pen' | 'lure' | 'breed'
  | 'farm' | 'forage' | 'grow_grass' | 'gather_seeds' | 'fight' | 'flee' | 'follow' | 'give' | 'wander' | 'rest' | 'smelt' | 'smelt_collect' | 'hunt' | 'shear' | 'fill_bucket' | 'build_hut' | 'renovate' | 'lay_rug' | 'light_hut' | 'reopen_path' | 'rear_exit' | 'build_plan' | 'explore' | 'dig_in' | 'dig_out';

export interface SkillCall { skill: SkillName; args?: Record<string, unknown> }

export type LifeRequest =
  | { op: 'spawn' | 'remove' | 'observe' | 'cancel' }
  | { op: 'do'; taskId: string; skill: SkillName; args?: Record<string, unknown> }
  | { op: 'say'; text: string }
  | { op: 'note'; kind: string; text: string }
  | { op: 'scan'; x?: number; y?: number; z?: number; radius?: number; blocks: string[] };

export const toPos = (value: Pos): { x: number; y: number; z: number } => ({ x: value[0], y: value[1], z: value[2] });
export const distance = (a: Pos, b: Pos): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
