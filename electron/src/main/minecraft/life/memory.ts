import { mapSchema, migrate } from './map-memory';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicWriteFile } from '../../persistence/atomic-file';
import { mineReportSchema, posSchema, sightingSchema } from './protocol';
import type { Pos } from './protocol';

export const MAX_REMEMBERED_SIGHTINGS = 24;

const partCount = z.number().int().min(0).max(128).optional();
const grainSchema = z.object({ at: posSchema, wheat: z.number().int().min(0).max(1728), seeds: z.number().int().min(0).max(1728),
  checkedTick: z.number().int().nonnegative() }).refine(s => s.wheat + s.seeds <= 1728);
export const houseBlocksSchema = z.array(z.tuple([
  z.number().int().min(-4).max(8), z.number().int().min(-2).max(5), z.number().int().min(-2).max(8),
  z.number().int().min(1).max(5), z.string().max(64).regex(/^[a-z0-9_]+$/u),
])).max(160);
export const renovationReportSchema = z.object({
  site: posSchema, style: z.enum(['gable', 'hip', 'terrace']), wing: z.enum(['', 'left', 'right', 'back']), span: z.number().int().min(0).max(4),
  stage: z.number().int().min(0).max(5), target: z.number().int().min(2).max(5),
  needs: z.object({ plank: partCount, log: partCount, stone: partCount, slab: partCount, table: partCount, clay: partCount,
    light: partCount, barrel: partCount, window: partCount }).strict(),
  total: z.number().int().min(1).max(160), placed: z.number().int().min(0).max(160),
  obstacle: posSchema.optional(),
});

export const focusKeys = ['animals', 'renovate', 'expand', 'gear'] as const;
export type FocusKey = typeof focusKeys[number];
export const focusChoice = z.object({
  key: z.enum(focusKeys),
  why: z.string().trim().min(1).max(64).regex(/^[^。！？.!?\r\n]+[。！？.!?]?$/u),
}).strict();

/** What she remembers about her world. One file per world; nothing here leaves the Mac. */
export const lifeMemorySchema = z.object({
  version: z.literal(1),
  worldId: z.string().max(64),
  focus: focusChoice.extend({ day: z.number().int().nonnegative() }).optional().catch(undefined),
  focusCheckedDay: z.number().int().nonnegative().optional().catch(undefined),
  home: z.object({
    bed: posSchema.nullable(),
    /** A bed she put down for the night before she had a roof. */
    campBed: z.boolean().optional(),
    chest: posSchema.nullable(),
    craftingTable: posSchema.nullable(),
    /** Receipt for her own placement. A table discovered by scanning is not a receipt. */
    temporaryTable: posSchema.optional(),
    /** The last workbench she put down away from an established home. */
    fieldTable: posSchema.optional(),
    charcoalFurnace: posSchema.optional(),
    furnace: posSchema.nullable(),
    door: posSchema.nullable(),
    origin: posSchema.nullable(),
    builtAt: z.string().nullable(),
    /** Where in her hut the furniture she did not have yet belongs. */
    spots: z.object({ chest: posSchema.optional(), furnace: posSchema.optional(), craftingTable: posSchema.optional() }).optional(),
    /** Which way her hut's door faces, so an unfinished hut is finished the same way round. */
    facing: z.enum(['north', 'south', 'east', 'west']).optional(),
    /** The middle of the floor inside her hut: where she waits out a night with no bed. */
    inside: posSchema.optional(),
    scoutTick: z.number().int().nonnegative().optional(),
    /** Tries at an unfinished hut that got nowhere in a row: two and she gives the spot up for a new one. */
    remaining: z.number().int().positive().optional(),
    stalls: z.number().int().optional(),
    /** Local bill for an unfinished or proposed hut. Never establishes ownership. */
    estimate: z.object({ site: posSchema, blocks: z.number().int().min(1).max(81),
      day: z.number().int().nonnegative(), tick: z.number().int().nonnegative() }).optional().catch(undefined),
    /** Game tick she last looked her finished hut over for damage. */
    checkedTick: z.number().int().optional(),
    /** Nights observed in this hut before the bed was ready. Never sleep credit. */
    residence: z.object({ site: posSchema, day: z.number().int().nonnegative(),
      nights: z.number().int().nonnegative().max(12) }).optional().catch(undefined),
    timberDay: z.number().int().nonnegative().optional(),
    localTimberDay: z.number().int().nonnegative().optional(),
    rearTripDay: z.number().int().nonnegative().optional(),
    strollDay: z.number().int().nonnegative().optional(),
    survey: z.object({ site: posSchema, base: houseBlocksSchema, additions: houseBlocksSchema,
      rugStage: z.number().int().min(1).max(5).optional(),
      floorHoles: z.number().int().min(1).max(25).optional() }).optional(),
    renovation: renovationReportSchema.extend({
      deck: z.object({ wing: z.enum(['left', 'right', 'back']), span: z.number().int().min(1).max(4) }).optional(),
      inspected: z.number().int().nonnegative(), advanced: z.number().int().nonnegative(),
      state: z.enum(['complete', 'supplies', 'obstructed', 'paused']),
    }).optional(),
    /** What mending it takes, all told (a creeper blew a wall in, the door is gone). */
    repair: z.object({ need: z.string().max(80), count: z.number().int() }).optional(),
  }),
  /** Only bread she actually deposited in this specific chest. Older worlds have no credit. */
  pantry: z.object({ at: posSchema, bread: z.number().int().min(0).max(12) }).optional(),
  /** Last server inventory of the barrel in this home's covered workshop. */
  granary: grainSchema.optional(),
  /** Grain kept in the indoor bread chest, separate from the workshop. */
  grainChest: grainSchema.optional(),
  production: z.object({
    collector: posSchema.optional(),
    collectorRuns: z.number().int().nonnegative().optional(),
    smelterRuns: z.number().int().nonnegative().optional(),
    smelterIron: z.number().int().nonnegative().optional(),
    smelter: z.object({ chest: posSchema, input: posSchema, fuel: posSchema }).optional(),
  }).optional(),
  ironSearchDay: z.number().int().optional(),
  stoneSearchDay: z.number().int().optional(),
  quarryDay: z.number().int().optional(),
  quarryMisses: z.number().int().nonnegative().optional(),
  /** A checkpoint may describe an unfinished trip. Totals only include completed trips. */
  mine: z.object({
    last: mineReportSchema, day: z.number().int(), trips: z.number().int().nonnegative(),
    /** Finished shifts on `day`. Older saves have none: count that day as already worked. */
    today: z.number().int().min(0).max(4).optional(),
    /** Of those, shifts that turned back early with nothing. Each counts as half a shift. */
    barren: z.number().int().min(0).max(4).optional(),
    found: z.number().int().nonnegative(), dug: z.number().int().nonnegative(), lamps: z.number().int().nonnegative(),
    rotation: z.number().int().min(0).max(4),
    mouths: z.array(posSchema).max(24).optional(),
    /** The last report for the other seam. The active trip always lives in last. */
    other: mineReportSchema.optional(), diamonds: z.number().int().nonnegative().optional(),
    deepJunctions: z.array(posSchema).max(16).optional(),
    links: z.array(z.tuple([posSchema, posSchema])).max(32).optional(),
    branches: z.number().int().min(0).max(12).optional(),
    junctions: z.array(posSchema).max(12).optional(),
  }).optional().catch(undefined),
  farm: z.object({
    centre: posSchema, tendedDay: z.number().int(), lastHarvest: z.number().int(),
    /** Her own placement receipt, never a composter discovered by a scan. */
    bin: posSchema.optional(), compostDay: z.number().int().optional(),
    guardedTick: z.number().int().nonnegative().optional(),
    terraceDay: z.number().int().nonnegative().optional(),
    expandDay: z.number().int().nonnegative().optional(),
    retreat: z.object({
      day: z.number().int().nonnegative(), tick: z.number().int().nonnegative(), count: z.number().int().min(1).max(3),
    }).optional().catch(undefined),
    compostTick: z.number().int().nonnegative().optional(),
    checkedTick: z.number().int().nonnegative().optional(), growing: z.number().int().min(0).max(128).optional(),
    /** Checking an unchanged crop is not evidence of growth. World ticks exclude skipped nights. */
    growth: z.object({ age: z.number().int().min(0).max(896), advancedAt: z.number().int().nonnegative() }).optional().catch(undefined),
  }).nullable(),
  /** How she died, so she can be careful and talk about it. */
  deaths: z.array(z.object({ realAt: z.string(), day: z.number().int(), cause: z.string().max(100),
    attacker: z.string().max(100).nullable(), at: posSchema, dimension: z.string().max(128).optional() })).max(50),
  /** Fear of each cause, 0..1, fading over in-game days. */
  fears: z.record(z.string(), z.number()),
  /** Gifts from the owner or the god, remembered by what and when. */
  gifts: z.array(z.object({ realAt: z.string(), what: z.string().max(200), from: z.enum(['owner', 'god']) })).max(50),
  /** Places the god made that she has not been to yet, and ones she has. */
  places: z.array(z.object({ kind: z.string().max(100), at: posSchema, madeAt: z.string(), visited: z.boolean() })).max(50),
  map: mapSchema.optional(),
  patrolGuard: z.array(z.object({ at: posSchema, tick: z.number().int().nonnegative() })).max(12).optional(),
  /** Wild animals she noticed, with the world tick of her last sighting. */
  sightings: z.array(sightingSchema.extend({ tick: z.number().int() })).max(MAX_REMEMBERED_SIGHTINGS).optional(),
  seedPatch: z.object({ at: posSchema, tick: z.number().int().nonnegative(), triedDay: z.number().int().optional() }).optional(),
  grassDay: z.number().int().nonnegative().optional(),
  /** A bounded record of empty searches. Day and legs limit a trip even across a restart. */
  pastures: z.object({
    day: z.number().int(), legs: z.number().int().min(0).max(12),
    trail: z.array(posSchema).max(12).optional(), returning: z.boolean().optional(),
    furthest: posSchema.optional().catch(undefined),
    left: z.number().int().nonnegative().optional(), hurt: z.boolean().optional(),
    departureFibre: z.number().int().nonnegative().optional().catch(undefined),
    hazards: z.array(z.object({ at: posSchema, tick: z.number().int().nonnegative() })).max(12).optional().catch(undefined),
    turn: z.object({ tick: z.number().int().nonnegative(), distance: z.number().positive() }).optional(),
    outings: z.array(z.object({ at: posSchema, day: z.number().int(), tick: z.number().int().nonnegative(),
      safe: z.boolean(), gainedFibre: z.boolean().optional().catch(undefined),
      travel: z.object({ outward: z.number().int().positive(), homeward: z.number().int().positive(),
        distance: z.number().positive() }).optional().catch(undefined) })).max(16).optional().catch(undefined),
    empty: z.array(z.object({ at: posSchema, tick: z.number().int().nonnegative() })).max(64).optional(),
  }).optional().catch(undefined),
  mood: z.number().min(0).max(1),
  lastOwnerSeen: z.string().nullable(),
  lastGreeted: z.string().nullable(),
  /** Dead ends by what she tried, so she does not repeat them in a loop. */
  blocked: z.record(z.string(), z.object({ count: z.number().int(), until: z.number(),
    revisit: posSchema.optional().catch(undefined),
    plotDay: z.number().int().nonnegative().optional().catch(undefined),
    dig: z.object({ at: posSchema, reason: z.string() }).optional(),
    disturbedBed: z.object({ at: posSchema, retryTick: z.number().int().nonnegative() }).optional().catch(undefined),
    escape: z.object({ at: posSchema, retryTick: z.number().int() }).optional() })),
  /** Which way she last set off to look for things, so she keeps going rather than pacing back and forth. */
  explore: z.object({ yaw: z.number(), trips: z.number().int(), at: posSchema.optional(), base: posSchema.optional() }).optional(),
  /** Daytime game ticks since she last got anything done, and how many times that has made her change course. */
  stall: z.object({ level: z.number().int(), quiet: z.number() }).optional(),
  stats: z.object({ trees: z.number().int(), meals: z.number().int(), nights: z.number().int(), deaths: z.number().int(), built: z.number().int(), harvests: z.number().int() }),
  /** Her stats when she last greeted the owner, so next time she can tell them what happened since. */
  greetedStats: z.object({ trees: z.number().int(), meals: z.number().int(), nights: z.number().int(), deaths: z.number().int(), built: z.number().int(), harvests: z.number().int() }).optional(),
});
export type LifeMemory = z.infer<typeof lifeMemorySchema>;

export const freshMemory = (worldId: string): LifeMemory => ({
  version: 1, worldId,
  home: { bed: null, chest: null, craftingTable: null, furnace: null, door: null, origin: null, builtAt: null },
  farm: null, deaths: [], fears: {}, gifts: [], places: [], mood: 0.6, lastOwnerSeen: null, lastGreeted: null, blocked: {},
  stats: { trees: 0, meals: 0, nights: 0, deaths: 0, built: 0, harvests: 0 },
});

/** The old network helper's record of her house in this world, if it built one. */
const coreHomeSchema = z.record(z.string(), z.object({ anchor: z.object({ x: z.number(), y: z.number(), z: z.number() }), established: z.boolean().optional() }));

export class LifeMemoryStore {
  #memory: LifeMemory | null = null;
  #saving: Promise<void> = Promise.resolve();
  #dirty = false;
  constructor(private readonly directory: string, private readonly coreHomes: string | null = null) {}

  get current(): LifeMemory | null { return this.#memory; }

  async open(worldId: string): Promise<LifeMemory> {
    if (this.#memory?.worldId === worldId) return this.#memory;
    const path = this.#path(worldId);
    try {
      this.#memory = lifeMemorySchema.parse(JSON.parse(await readFile(path, 'utf8')));
      if (migrate(this.#memory)) {
        this.#dirty = true;
        await this.save();
      }
    } catch {
      this.#memory = freshMemory(worldId);
      const origin = await this.#importCoreHome();
      if (origin) this.#memory.home.origin = origin;
      this.#dirty = true;
      await this.save();
    }
    return this.#memory;
  }

  async #importCoreHome(): Promise<Pos | null> {
    if (!this.coreHomes) return null;
    try {
      const homes = coreHomeSchema.parse(JSON.parse(await readFile(this.coreHomes, 'utf8')));
      const home = Object.values(homes).find(item => item.established !== false);
      return home ? [Math.round(home.anchor.x), Math.round(home.anchor.y), Math.round(home.anchor.z)] : null;
    } catch { return null; }
  }

  #path(worldId: string): string {
    return join(this.directory, `${worldId.replace(/[^a-zA-Z0-9-]/gu, '')}.json`);
  }

  change(update: (memory: LifeMemory) => void): void {
    if (!this.#memory) return;
    update(this.#memory);
    this.#dirty = true;
  }

  save(): Promise<void> {
    if (!this.#memory || !this.#dirty) return this.#saving;
    this.#dirty = false;
    const snapshot = JSON.stringify(this.#memory) + '\n', path = this.#path(this.#memory.worldId);
    this.#saving = this.#saving.then(() => atomicWriteFile(path, snapshot)).catch(() => { this.#dirty = true; });
    return this.#saving;
  }
}
