// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readMinecraftDiaryEvents, readMinecraftWorldEvents, readMinecraftWorldState } from './world-events';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const synthetic = { version: 1, id: '11111111-1111-4111-8111-111111111111', worldId: '22222222-2222-4222-8222-222222222222',
  at: '2026-12-08T12:00:00+08:00', gameDay: 9, gameTime: 100, dimension: 'minecraft:overworld',
  position: { x: 0, y: 64, z: 0 }, type: 'eat', actor: 'her', description: '吃了一块面包' };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-world-events-')); roots.push(root);
  const directory = join(root, 'deskpet', 'events'); await mkdir(directory, { recursive: true });
  return { root, directory, path: join(directory, '2026-12-08.jsonl') };
}

it('reads appended synthetic events without modifying the local file', async () => {
  const f = await fixture(), text = `${JSON.stringify(synthetic)}\n{in-progress`;
  await writeFile(f.path, text);
  expect(await readMinecraftWorldEvents(f.root, '2026-12-08')).toEqual({ events: [synthetic], skipped: 1, truncated: false });
  expect(await readFile(f.path, 'utf8')).toBe(text);
});

it('returns a gentle empty result before the first event or first server start', async () => {
  const f = await fixture();
  expect(await readMinecraftWorldEvents(f.root, '2026-12-07')).toEqual({ events: [], skipped: 0, truncated: false });
  expect(await readMinecraftWorldEvents(join(f.root, 'not-started'), '2026-12-08')).toEqual({ events: [], skipped: 0, truncated: false });
});

it('rejects dates that could address a different file', async () => {
  const f = await fixture();
  await expect(readMinecraftWorldEvents(f.root, '../../private')).rejects.toThrow('minecraft.events.invalidDate');
  await expect(readMinecraftWorldEvents(f.root, '2026-99-99')).rejects.toThrow('minecraft.events.invalidDate');
  await expect(readMinecraftWorldEvents(f.root, '2026-02-31')).rejects.toThrow('minecraft.events.invalidDate');
});

it('refuses a symlink that leads outside this world', async () => {
  const f = await fixture(), outside = await fixture();
  await writeFile(outside.path, JSON.stringify(synthetic)); await symlink(outside.path, f.path);
  await expect(readMinecraftWorldEvents(f.root, '2026-12-08')).rejects.toThrow('minecraft.events.outsideWorld');
});

it('never imports a different world just because the file is in the right directory', async () => {
  const f = await fixture(); await writeFile(f.path, JSON.stringify(synthetic));
  expect((await readMinecraftWorldEvents(f.root, '2026-12-08', { worldId: '33333333-3333-4333-8333-333333333333' })).events).toEqual([]);
});

it('joins neighboring local files when the diary calendar uses a different timezone', async () => {
  const f = await fixture();
  await writeFile(join(f.directory, '2026-12-07.jsonl'), JSON.stringify({ ...synthetic, at: '2026-12-07T16:30:00-08:00', gameDay: 8 }));
  await writeFile(f.path, JSON.stringify({ ...synthetic, id: '33333333-3333-4333-8333-333333333333', at: '2026-12-08T23:30:00-08:00' }));
  const result = await readMinecraftDiaryEvents(f.root, '2026-12-08', 'UTC');
  expect(result.events).toHaveLength(1); expect(result.events[0]!.gameDay).toBe(8);
  expect(result.highlights).toMatchObject({ date: '2026-12-08', firstGameDay: 8, lastGameDay: 8 });
});

it('handles a two-date difference between extreme timezones', async () => {
  const f = await fixture();
  await writeFile(join(f.directory, '2026-12-06.jsonl'), JSON.stringify({ ...synthetic, at: '2026-12-06T23:30:00-12:00' }));
  const result = await readMinecraftDiaryEvents(f.root, '2026-12-08', 'Pacific/Kiritimati');
  expect(result.events).toHaveLength(1);
});

it('reads a validated saved world identity while treating a missing state as unknown', async () => {
  const f = await fixture();
  expect(await readMinecraftWorldState(f.root)).toBeUndefined();
  const state = { worldId: synthetic.worldId, ownerOnline: false, herOnline: false, health: 20, food: 20,
    gameDay: 9, gameTime: 100, dimension: 'minecraft:overworld', position: synthetic.position };
  await writeFile(join(f.root, 'deskpet', 'world-state.json'), JSON.stringify(state));
  expect(await readMinecraftWorldState(f.root)).toEqual(state);
});

it('does not treat a damaged or oversized saved identity as a missing world', async () => {
  const f = await fixture(), path = join(f.root, 'deskpet', 'world-state.json');
  await writeFile(path, '{broken');
  await expect(readMinecraftWorldState(f.root)).rejects.toThrow('minecraft.events.invalidWorldState');
  await writeFile(path, 'x'.repeat(64 * 1024 + 1));
  await expect(readMinecraftWorldState(f.root)).rejects.toThrow('minecraft.events.worldStateTooLarge');
});

it('refuses a saved world identity symlink outside this world', async () => {
  const f = await fixture(), outside = await fixture();
  await writeFile(outside.path, '{}'); await symlink(outside.path, join(f.root, 'deskpet', 'world-state.json'));
  await expect(readMinecraftWorldState(f.root)).rejects.toThrow('minecraft.events.outsideWorld');
});
