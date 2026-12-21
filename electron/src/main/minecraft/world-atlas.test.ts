// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ATLAS_SIDE } from '../../shared/minecraft-world';
import { readAtlas } from './world-atlas';

const request = { action: 'atlas', worldId: '11111111-1111-4111-8111-111111111111', dimension: 'minecraft:overworld', scale: 1 } as const;

it('reopens an atlas at a negative coordinate and preserves trail bits when zooming out', async () => {
  const world = await mkdtemp(join(tmpdir(), 'atlas-'));
  try {
    const dir = join(world, 'deskpet', 'atlas-v1', request.worldId, 'overworld');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'last.txt'), '-1 -1');
    const bytes = Buffer.alloc(128 * 128 * 3);
    bytes.set([1, 0, 64, 128 | 27, 255, 246], bytes.length - 6);
    await writeFile(join(dir, '-1_-1.bin'), bytes);
    await writeFile(join(dir, '0_0.bin'), bytes.subarray(0, 3));
    for (const scale of [1, 2, 4] as const) {
      const page = await readAtlas(world, { ...request, scale });
      expect(page.explored).toBe(2);
      const mid = Math.floor(ATLAS_SIDE ** 2 / 2) * 3;
      expect([...Buffer.from(page.cells, 'base64').subarray(mid, mid + 3)]).toEqual([27, 54, 1]);
    }
    expect((await readAtlas(world, { ...request, dimension: 'minecraft:the_end' })).explored).toBe(0);
    expect((await readAtlas(world, { ...request, worldId: '22222222-2222-4222-8222-222222222222' })).explored).toBe(0);
    await expect(readAtlas(world, { ...request, worldId: '../' })).rejects.toThrow();
  } finally { await rm(world, { recursive: true, force: true }); }
});
