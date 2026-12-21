import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ATLAS_SIDE, minecraftWorldRequestSchema } from '../../shared/minecraft-world';
import type { AtlasPage, MinecraftWorldRequest } from '../../shared/minecraft-world';

const SIZE = 128;
type AtlasRequest = Extract<MinecraftWorldRequest, { action: 'atlas' }>;

// Keep storage paths behind the main process. Even at 4:1 a viewport touches at most 49 regions.
export async function readAtlas(world: string, input: AtlasRequest): Promise<AtlasPage> {
  const req = minecraftWorldRequestSchema.parse(input);
  if (req.action !== 'atlas') throw new Error('请选择探索地图。');
  const folder = join(world, 'deskpet', 'atlas-v1', req.worldId, req.dimension.slice(10));
  let centre = req.centre;
  if (!centre) {
    try {
      const file = join(folder, 'last.txt');
      if ((await stat(file)).size <= 32) {
        const match = /^(-?\d{1,8}) (-?\d{1,8})$/u.exec(await readFile(file, 'utf8'));
        if (match) centre = { x: Number(match[1]), z: Number(match[2]) };
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  const scale = req.scale, width = ATLAS_SIDE * scale;
  const left = (centre?.x ?? 0) - Math.floor(width / 2), top = (centre?.z ?? 0) - Math.floor(width / 2);
  const page = Buffer.alloc(ATLAS_SIDE * ATLAS_SIDE * 3);
  let explored = 0;
  for (let rz = Math.floor(top / SIZE); rz * SIZE < top + width; rz++) {
    for (let rx = Math.floor(left / SIZE); rx * SIZE < left + width; rx++) {
      const file = join(folder, rx + '_' + rz + '.bin');
      let data;
      try {
        if ((await stat(file)).size !== SIZE * SIZE * 3) continue;
        data = await readFile(file);
      } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
      if (data.length !== SIZE * SIZE * 3) continue;
      for (let z = Math.max(top, rz * SIZE); z < Math.min(top + width, (rz + 1) * SIZE); z++) {
        for (let x = Math.max(left, rx * SIZE); x < Math.min(left + width, (rx + 1) * SIZE); x++) {
          const i = ((z & 127) * SIZE + (x & 127)) * 3;
          const material = data[i]! & 127;
          if (!material || material > 32) continue;
          explored++;
          const j = (Math.floor((z - top) / scale) * ATLAS_SIDE + Math.floor((x - left) / scale)) * 3;
          // Preserve a footprint even if a later sample in the same reduced cell is unvisited.
          if (data[i]! & 128) page[j + 2] = 1;
          if (page[j] && material !== 27 && material !== 28) continue;
          page[j] = material;
          page[j + 1] = Math.max(0, Math.min(255, data.readInt16BE(i + 1) + 64));
        }
      }
    }
  }
  return { left, top, scale, cells: page.toString('base64'), explored };
}
