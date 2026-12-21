import { z } from 'zod';
import type { MinecraftWorldEvent } from './minecraft-world-events';
import type { MinecraftSurveyPlanStatus } from './minecraft-dedicated';

/** This single, managed loopback origin is also pinned in the console CSP. */
export const MINECRAFT_MAP_ORIGIN = 'http://127.0.0.1:38271';
const position = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() });
export const minecraftWorldStateSchema = z.object({
  worldId: z.uuid(), ownerOnline: z.boolean(), herOnline: z.boolean(),
  ownerMode: z.enum(['god', 'play', 'watch']).optional(),
  health: z.number().finite().nonnegative(), food: z.number().int().min(0).max(20),
  gameDay: z.number().int().positive(), gameTime: z.number().int().min(0).max(23999),
  dimension: z.string().max(128), position,
  ownerPosition: position.optional(),
  hut: z.object({ walls: z.number().int().min(0).max(30), roof: z.number().int().min(0).max(25), door: z.boolean() }).optional(),
  surface: z.object({
    section: z.string().max(26_244).regex(/^[A-Za-z0-9+/]+$/u).optional().catch(undefined),
    tiles: z.string().min(4).max(26_244).regex(/^[A-Za-z0-9+/]+$/u),
    weather: z.enum(['clear', 'rain', 'thunder']), at: z.iso.datetime(),
  }).optional().catch(undefined),
  home: z.object({ dimension: z.string().max(128), position }).optional(),
});
export type MinecraftWorldState = z.infer<typeof minecraftWorldStateSchema>;
export const atlasDimensions = ['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end'] as const;
export type AtlasDimension = typeof atlasDimensions[number];
export const ATLAS_SIDE = 161;
export interface AtlasPage {
  left: number; top: number; scale: number; cells: string; explored: number;
}
const coordinate = z.number().int().min(-30_000_000).max(30_000_000);
export const minecraftWorldRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('atlas'), worldId: z.uuid(), dimension: z.enum(atlasDimensions),
    centre: z.object({ x: coordinate, z: coordinate }).strict().optional(), scale: z.union([z.literal(1), z.literal(2), z.literal(4)]) }).strict(),
  z.object({ action: z.enum(['state', 'watch', 'back', 'god', 'play']) }).strict(),
  z.object({ action: z.literal('prepare'),
    operation: z.enum(['structure', 'summon', 'lightning', 'give', 'teleport_owner', 'teleport_home', 'heal', 'feed']),
    target: z.enum(['near_her', 'crosshair', 'her']),
    kind: z.string().regex(/^[a-z0-9_:]+$/u).max(100).optional(),
    item: z.string().regex(/^[a-z0-9_:]+$/u).max(100).optional(),
    count: z.number().int().min(1).max(2304).optional(),
    delivery: z.enum(['direct', 'chest', 'drop']).optional(),
  }).strict(),
  z.object({ action: z.literal('confirm'), token: z.string().min(1).max(100), secondConfirmation: z.boolean().optional() }).strict(),
]);
export type MinecraftWorldRequest = z.infer<typeof minecraftWorldRequestSchema>;
export const minecraftWorldReplySchema = z.object({
  requestId: z.string().max(100), ok: z.boolean(), error: z.string().max(1000).optional(),
  state: minecraftWorldStateSchema.optional(),
  preview: z.object({ token: z.string().min(1).max(100), description: z.string().max(2000),
    bounds: z.unknown().optional(), requiresSecondConfirmation: z.boolean() }).optional(),
});
export type MinecraftWorldReply = z.infer<typeof minecraftWorldReplySchema>;
/** Ground heights in walked order, with no positions of unseen blocks. */
export interface MinecraftMineSummary {
  elevations: number[];
  step: number | null;
  status: 'outbound' | 'working' | 'returning' | 'home' | 'away';
  torches: number;
  pickUses: number | null;
  trips: number;
  found: number;
}

/** How she is doing in her own life, from DeskPet's brain for her (0 = fine, 1 = pressing, except mood). */
export interface MinecraftWorkshop {
  kind: 'smelter' | 'collector';
  position: { x: number; y: number; z: number };
  runs: number;
  ingots: number;
  pending: boolean;
  blocked: boolean;
}

/** Relative to the hut, with the front door centred at (2, 1, 0). */
export type MinecraftHouseBlock = [x: number, y: number, z: number, stage: number, material: string];

export interface MinecraftHomeSummary {
  stage: number;
  style: 'gable' | 'hip' | 'terrace' | null;
  width: number;
  depth: number;
  wing: 'left' | 'right' | 'back' | null;
  target: number;
  progress: number | null;
  blocks?: MinecraftHouseBlock[];
  next: string;
  position: { x: number; y: number; z: number };
}

export interface MinecraftLifeSummary {
  needs: { hunger: number; rest: number; safety: number; mood: number; missOwner: number } | null;
  home: boolean;
  supplies?: {
    focus?: { name: string; why: string };
    food: number; bread: number; rawIron: number; ingots: number; hoppers: number;
    provisions?: { ready: number; raw: number; wheat: number; bales: number; growing: number | null };
    bedding?: { matchingWool: number; string: number };
    /** Her iron line: pieces made (worn ones included) and the next one with the ingots it takes. */
    gear?: { owned: string[]; next: { name: string; ingots: number } | null };
    mine?: MinecraftMineSummary | undefined;
    workshops?: MinecraftWorkshop[] | undefined;
    storedBread: number | null; harvests: number; nights: number; deaths: number;
    home?: MinecraftHomeSummary;
  } | undefined;
  logs?: { current: number; target: number } | undefined;
}

export interface MinecraftWorldSnapshot {
  running: boolean;
  plan?: MinecraftSurveyPlanStatus | null;
  life?: MinecraftLifeSummary | null;
  status: MinecraftWorldState | null;
  activity: string;
  events: MinecraftWorldEvent[];
  mapUrl: string;
  mapImage: { dataUrl: string; at: string } | null;
  error: string | null;
}
export function isMinecraftMapUrl(source: string): boolean {
  try {
    const url = new URL(source);
    return url.protocol === 'http:' && url.origin === MINECRAFT_MAP_ORIGIN && url.pathname === '/' && !url.username && !url.password;
  } catch { return false; }
}

export interface MinecraftWorldAPI {
  mapReady?(): Promise<boolean>;
  getState(): Promise<MinecraftWorldSnapshot>;
  request(input: MinecraftWorldRequest): Promise<MinecraftWorldReply & { activity?: string; life?: MinecraftLifeSummary | null; atlas?: AtlasPage }>;
  setPaused(paused: boolean): Promise<MinecraftWorldSnapshot>;
}

export function minecraftMapUrl(state: MinecraftWorldState | null): string {
  if (!state) return MINECRAFT_MAP_ORIGIN + '/';
  const params = new globalThis.URLSearchParams({ world: state.dimension.replace(':', '_'), x: String(Math.floor(state.position.x)),
    z: String(Math.floor(state.position.z)), zoom: '4' });
  return `${MINECRAFT_MAP_ORIGIN}/?${params}`;
}
