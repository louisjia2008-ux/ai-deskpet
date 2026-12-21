import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';
import { lifeMemorySchema } from '../../src/main/minecraft/life/memory';
import { readMinecraftDiaryEvents, readMinecraftWorldState } from '../../src/main/minecraft/world-events';

interface NbtReader {
  parse(bytes: Buffer): Promise<{ parsed: unknown }>;
  simplify(parsed: unknown): unknown;
}

const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : null;

function offlineUuid(name: string): string {
  const bytes = createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x30;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function contained(root: string, path: string): Promise<string> {
  const resolved = await realpath(path);
  const child = relative(root, resolved);
  if (child === '..' || child.startsWith('..' + sep) || child.startsWith(sep)) throw new Error('Evidence path left the isolated profile.');
  return resolved;
}

/** Read saved facts only. A running player's latest state may not yet have been flushed to disk. */
export async function readHerLifePersistence(profile: string, worldPath: string, botName: string) {
  if (!/^[A-Za-z0-9_]{1,16}$/u.test(botName)) throw new Error('Invalid isolated bot name.');
  const root = await realpath(profile);
  const marker = JSON.parse(await readFile(join(dirname(root), 'isolated-candidate.json'), 'utf8')) as { purpose?: string };
  if (marker.purpose !== 'deskpet-isolated-candidate') throw new Error('Expected an explicitly isolated candidate profile.');
  const world = await contained(root, worldPath);
  const state = await readMinecraftWorldState(world);
  if (!state) throw new Error('The isolated world has no identity snapshot.');
  const botUuid = offlineUuid(botName);
  const lifePath = join(root, 'minecraft-dedicated', 'life', state.worldId + '.json');
  const playerPath = join(world, 'playerdata', botUuid + '.dat');
  const lifeBytes = await readFile(await contained(root, lifePath));
  const life = lifeMemorySchema.parse(JSON.parse(lifeBytes.toString('utf8')));
  if (life.worldId !== state.worldId) throw new Error('Life memory belongs to another world.');
  const playerBytes = await readFile(await contained(root, playerPath));
  const load = createRequire(join(__dirname, '../../minecraft-companion-runtime/package.json'));
  const nbt = load('prismarine-nbt') as NbtReader;
  const { parsed } = await nbt.parse(playerBytes);
  const player = object(nbt.simplify(parsed));
  if (!player) throw new Error('Saved player data is not an NBT compound.');
  const inventory = player.Inventory ?? player.inventory;
  const items = Array.isArray(inventory) ? inventory.map(item => {
    const value = object(item);
    if (!value || typeof value.id !== 'string') throw new Error('Unrecognized saved inventory item.');
    return { slot: value.Slot ?? value.slot ?? null, id: value.id,
      count: value.count ?? value.Count ?? null, components: value.components ?? null };
  }) : null;
  const bed = object(player.respawn) ?? (typeof player.SpawnX === 'number'
    ? { x: player.SpawnX, y: player.SpawnY, z: player.SpawnZ, dimension: player.SpawnDimension ?? null, forced: player.SpawnForced ?? null }
    : null);
  return {
    capturedAt: new Date().toISOString(), worldId: state.worldId, botName, botUuid,
    note: 'Saved state from disk; capture after pause or orderly shutdown for a flushed comparison.',
    life: { path: lifePath, sha256: hash(lifeBytes), modifiedAt: (await stat(lifePath)).mtime.toISOString(), memory: life },
    player: { path: playerPath, sha256: hash(playerBytes), modifiedAt: (await stat(playerPath)).mtime.toISOString(),
      position: player.Pos ?? player.pos ?? null, dimension: player.Dimension ?? player.dimension ?? null,
      bed, inventory: items, health: player.Health ?? player.health ?? null, food: player.foodLevel ?? player.food_level ?? null },
  };
}

/** The same local fact selector consumed by the diary scheduler. This makes no model request. */
export async function readHerLifeDiaryFacts(worldPath: string, date: string, timezone: string) {
  const state = await readMinecraftWorldState(worldPath);
  if (!state) throw new Error('The isolated world has no identity snapshot.');
  const result = await readMinecraftDiaryEvents(worldPath, date, timezone, { worldId: state.worldId });
  return { ...result, lifeNotes: result.events.filter(event => event.type === 'life'),
    selectedLifeNotes: result.highlights?.highlights.filter(event => event.type === 'life') ?? [] };
}

/** Access only an isolated, stopped server's flushed region files. */
async function savedChunk(profile: string, worldPath: string, at: readonly [number, number, number]) {
  if (at.length !== 3 || !at.every(Number.isSafeInteger) || Math.abs(at[0]) > 30_000_000
      || Math.abs(at[2]) > 30_000_000 || Math.abs(at[1]) > 4096) throw new Error('Invalid saved block coordinates.');
  const root = await realpath(profile);
  const marker = JSON.parse(await readFile(join(dirname(root), 'isolated-candidate.json'), 'utf8')) as { version?: number; purpose?: string };
  if (marker.version !== 1 || marker.purpose !== 'deskpet-isolated-candidate') throw new Error('Expected an explicitly isolated candidate profile.');
  const serverPid = await stat(join(root, 'minecraft-dedicated', 'server-pid.json')).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (serverPid !== null) throw new Error('Stop the isolated server before reading its saved blocks.');
  const world = await contained(root, worldPath);
  const chunkX = Math.floor(at[0] / 16), chunkZ = Math.floor(at[2] / 16);
  const regionX = Math.floor(chunkX / 32), regionZ = Math.floor(chunkZ / 32);
  const regionPath = await contained(root, join(world, 'region', `r.${regionX}.${regionZ}.mca`));
  const bytes = await readFile(regionPath);
  if (bytes.length < 8192) throw new Error('Saved region has an incomplete Anvil header.');
  const floorMod = (value: number, modulus: number): number => ((value % modulus) + modulus) % modulus;
  const header = 4 * (floorMod(chunkX, 32) + 32 * floorMod(chunkZ, 32));
  const sectorOffset = bytes.readUIntBE(header, 3), sectorCount = bytes[header + 3]!;
  if (sectorOffset < 2 || sectorCount === 0) throw new Error('Saved chunk is absent from the region.');
  const offset = sectorOffset * 4096;
  if (offset + 5 > bytes.length) throw new Error('Saved chunk location exceeds the region file.');
  const length = bytes.readUInt32BE(offset), compression = bytes[offset + 4]!;
  if (length < 2 || length > sectorCount * 4096 - 4 || offset + 4 + length > bytes.length) {
    throw new Error('Saved chunk length is invalid.');
  }
  if (compression & 0x80) throw new Error('External Anvil chunk streams are not supported by this evidence reader.');
  const compressed = bytes.subarray(offset + 5, offset + 4 + length);
  const limit = { maxOutputLength: 64 * 1024 * 1024 };
  const payload = compression === 1 ? gunzipSync(compressed, limit)
    : compression === 2 ? inflateSync(compressed, limit) : compression === 3 ? compressed : null;
  if (payload === null) throw new Error('Unsupported Anvil chunk compression: ' + compression);
  const load = createRequire(join(__dirname, '../../minecraft-companion-runtime/package.json'));
  const nbt = load('prismarine-nbt') as NbtReader;
  const { parsed } = await nbt.parse(payload);
  const parsedChunk = object(nbt.simplify(parsed));
  if (!parsedChunk) throw new Error('Saved chunk is not an NBT compound.');
  const chunk = object(parsedChunk.Level) ?? parsedChunk;
  if (chunk.xPos !== chunkX || chunk.zPos !== chunkZ) throw new Error('Region returned another chunk.');
  return { chunk, regionPath, regionSHA256: hash(bytes),
    location: { x: chunkX, z: chunkZ, sectorOffset, sectorCount, compression, sha256: hash(payload) } };
}

/** Read physical chest contents from a flushed, stopped isolated server's Anvil save. */
export async function readSavedHerLifeChest(profile: string, worldPath: string, at: readonly [number, number, number]) {
  const { chunk, regionPath, regionSHA256, location } = await savedChunk(profile, worldPath, at);
  const entities = chunk.block_entities ?? chunk.TileEntities;
  if (!Array.isArray(entities)) throw new Error('Saved chunk has no block-entity list.');
  const chest = entities.map(object).find(entity => entity?.x === at[0] && entity.y === at[1] && entity.z === at[2]);
  if (!chest || !['minecraft:chest', 'minecraft:trapped_chest', 'Chest'].includes(String(chest.id))) {
    throw new Error('The saved block entity at the requested coordinates is not a chest.');
  }
  const rawItems = chest.Items ?? chest.items ?? [];
  if (!Array.isArray(rawItems)) throw new Error('Saved chest inventory is not an NBT list.');
  const items = rawItems.map(item => {
    const value = object(item), count = value?.count ?? value?.Count, slot = value?.Slot ?? value?.slot;
    if (!value || typeof value.id !== 'string' || typeof count !== 'number' || typeof slot !== 'number') {
      throw new Error('Unrecognized saved chest item.');
    }
    return { id: value.id, count, slot };
  }).sort((a, b) => a.slot - b.slot);
  return { capturedAt: new Date().toISOString(), note: 'Physical block-entity contents from the stopped isolated server save.',
    at: [...at], blockEntityId: chest.id, items, regionPath, regionSHA256, chunk: location };
}

/** Older worlds end at the last box. An optional trailer contains only
 * the count and packed positions of her own garden composters. */
export function savedHutCount(data: Buffer): number {
  const count = data.length >= 4 ? data.readInt32BE() : 0;
  const end = 4 + count * 24;
  if (count < 1 || count > 8 || data.length < end) throw new Error('Expected saved hut bounds.');
  if (data.length !== end) {
    const bins = data.length >= end + 4 ? data.readInt32BE(end) : -1;
    if (bins < 0 || bins > 8 || data.length !== end + 4 + bins * 8) throw new Error('Invalid garden bin positions.');
  }
  return count;
}

/** The new house's plan cannot detect holes in the old one. Sample every cell of each protected hut. */
export async function readSavedHuts(profile: string, worldPath: string) {
  const root = await realpath(profile);
  const file = await contained(root, join(worldPath, 'deskpet/her-homes.bin'));
  const data = await readFile(file);
  const count = savedHutCount(data);
  const chunks = new Map<string, Record<string, unknown>>();
  const names: Record<string, string> = {};
  for (let i = 0; i < count; ++i) {
    const at = (n: number) => data.readInt32BE(4 + i * 24 + n * 4);
    for (let d = 0; d < 3; ++d) if (at(d + 3) < at(d) || at(d + 3) - at(d) > 16) throw new Error('Invalid hut bounds.');
    for (let x = at(0); x <= at(3); ++x) for (let z = at(2); z <= at(5); ++z) {
      const key = [x >> 4, z >> 4].join(',');
      if (!chunks.has(key)) chunks.set(key, (await savedChunk(profile, worldPath, [x, at(1), z])).chunk);
      const sections = chunks.get(key)!.sections;
      if (!Array.isArray(sections)) throw new Error('No saved sections.');
      for (let y = at(1); y <= at(4); ++y) {
        const section = sections.map(object).find(entry => entry?.Y === (y >> 4));
        const states = object(section?.block_states);
        const palette = states?.palette;
        if (!Array.isArray(palette) || !palette.length) throw new Error('Missing block palette.');
        let index = 0;
        if (palette.length > 1) {
          // Anvil stores a whole number of palette indices in each 64-bit word, low bits first.
          const bits = Math.max(4, Math.ceil(Math.log2(palette.length))), perWord = Math.floor(64 / bits);
          const local = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15);
          const words = states?.data;
          const word = Array.isArray(words) ? words[Math.floor(local / perWord)] : null;
          if (!Array.isArray(word) || word.length !== 2 || !word.every(Number.isInteger)) throw new Error('Invalid block data.');
          const packed = (BigInt(word[0] >>> 0) << 32n) | BigInt(word[1] >>> 0);
          index = Number((packed >> BigInt((local % perWord) * bits)) & ((1n << BigInt(bits)) - 1n));
        }
        const name = object(palette[index])?.Name;
        if (typeof name !== 'string') throw new Error('Invalid block index.');
        names[[x, y, z].join(',')] = name;
      }
    }
  }
  return names;
}
