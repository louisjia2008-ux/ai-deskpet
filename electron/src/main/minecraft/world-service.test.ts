// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { MinecraftWorldService } from './world-service';
import type { MinecraftDedicatedServer } from './dedicated-server';
import type { MinecraftWorldState } from '../../shared/minecraft-world';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-world-service-')); roots.push(root);
  const worldPath = join(root, 'world'); await mkdir(worldPath);
  let running = true;
  const state: MinecraftWorldState = { worldId: '11111111-1111-4111-8111-111111111111', ownerOnline: true, herOnline: true,
    health: 20, food: 20, gameDay: 31, gameTime: 0, dimension: 'minecraft:overworld', position: { x: 42, y: 64, z: -21 } };
  const server = {
    renderNearbyMap: vi.fn(),
    getState: () => ({ status: running ? 'running' : 'stopped', worldPath }),
    worldRequest: vi.fn(async () => ({ requestId: 'test', ok: true, state: structuredClone(state) })),
    setSettings: vi.fn(async ({ enabled }: { enabled: boolean }) => { running = enabled; }),
    start: vi.fn(async () => { running = true; }),
  };
  const capture = vi.fn(async () => 'data:image/png;base64,AAAA');
  const service = new MinecraftWorldService(server as unknown as MinecraftDedicatedServer, root, capture);
  return { root, worldPath, state, server, capture, service };
}
test('persists the last map locally and keeps it with its time when paused and reopened', async () => {
  const f = await fixture();
  const live = await f.service.getState();
  expect(f.capture).toHaveBeenCalledOnce(); expect(live.mapUrl).toContain('x=42');
  const paused = await f.service.setPaused(true);
  expect(f.server.setSettings).toHaveBeenLastCalledWith({ enabled: false });
  expect(paused.running).toBe(false); expect(paused.status?.herOnline).toBe(false); expect(paused.mapImage).toEqual(live.mapImage);
  const reopened = new MinecraftWorldService(f.server as unknown as MinecraftDedicatedServer, f.root, f.capture);
  expect((await reopened.getState()).mapImage).toEqual(live.mapImage);
  expect(f.capture).toHaveBeenCalledOnce();
  expect((await reopened.setPaused(false)).running).toBe(true); expect(f.server.start).toHaveBeenCalledOnce();
});
test('does not replace her last known position with the offline spawn or another world', async () => {
  const f = await fixture(); await f.service.getState();
  f.state.herOnline = false; f.state.position.x = 0;
  expect((await f.service.getState()).mapUrl).toContain('x=42'); expect(f.capture).toHaveBeenCalledOnce();
  f.state.worldId = '22222222-2222-4222-8222-222222222222';
  expect((await f.service.getState()).mapImage).toBeNull();
});
test('shares concurrent refreshes and retains the last screenshot when the map is unavailable', async () => {
  const f = await fixture();
  await Promise.all([f.service.getState(), f.service.getState()]);
  expect(f.server.worldRequest).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
  f.server.worldRequest.mockRejectedValueOnce(new Error('synthetic world offline'));
  const failure = await f.service.getState(); expect(failure.error).toBe('synthetic world offline'); expect(failure.mapImage).not.toBeNull();
  expect(failure.status?.herOnline).toBe(false); expect(failure.status?.ownerOnline).toBe(false);
  expect(f.capture).toHaveBeenCalledOnce();
});
test('clears a paused screenshot when the local world identity has changed', async () => {
  const f = await fixture(); await f.service.getState(); await f.service.setPaused(true);
  const directory = join(f.worldPath, 'deskpet'); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'world-state.json'), JSON.stringify({ ...f.state, worldId: '22222222-2222-4222-8222-222222222222' }));
  const reopened = new MinecraftWorldService(f.server as unknown as MinecraftDedicatedServer, f.root, f.capture);
  const value = await reopened.getState();
  expect(value.mapImage).toBeNull(); expect(value.status?.worldId).toBe('22222222-2222-4222-8222-222222222222');
  expect(value.status?.herOnline).toBe(false);
});
test('still permits reading and pausing the world when the optional preview cache cannot be saved', async () => {
  const f = await fixture(); await mkdir(join(f.root, 'minecraft-dedicated', 'world-last-view.json'), { recursive: true });
  const value = await f.service.getState();
  expect(value.running).toBe(true); expect(value.error).toContain('画面暂时没能保存');
  expect((await f.service.setPaused(true)).running).toBe(false);
});
test('shows a live plan only while the authoritative world and body are available', async () => {
  const f = await fixture();
  const plan = { planId: '22222222-2222-4222-8222-222222222222', revision: 1, template: 'starter_house',
    status: 'running' as const, completed: 4, total: 10, violations: 0, misplacements: 0, siteChanges: 0,
    lateAttempts: 0, started: true };
  const service = new MinecraftWorldService(f.server as unknown as MinecraftDedicatedServer, f.root, f.capture,
    () => '她在建造。', () => null, () => plan);
  expect((await service.getState()).plan).toEqual(plan);
  f.state.herOnline = false;
  expect((await service.getState()).plan).toBeNull();
  f.state.herOnline = true;
  expect((await service.setPaused(true)).plan).toBeNull();
});
test('native frames skip web capture, keep the last observed tile and position together, and never cross worlds', async () => {
  const f = await fixture();
  f.state.surface = { at: '2026-12-13T04:00:00Z', weather: 'rain',
    tiles: Buffer.from([...Array(25).fill([255, 1, 128]).flat(), 186, 2, 127]).toString('base64') };
  const live = await f.service.getState();
  expect(live.mapImage).toBeNull();
  expect(live.status?.surface).toEqual(f.state.surface);
  f.state.position.x = 52;
  f.state.surface.at = '2026-12-13T04:00:02Z';
  const frame = await f.service.request({ action: 'state' });
  expect(frame.state?.position.x).toBe(52);
  expect(frame.activity).toBeTruthy();
  f.state.position.x = 0;
  f.state.herOnline = false;
  delete f.state.surface;
  const left = await f.service.getState();
  expect(left.status?.herOnline).toBe(false);
  expect(left.status?.position.x).toBe(52);
  const paused = await f.service.setPaused(true);
  expect(paused.status?.surface).toEqual(frame.state?.surface);
  const reopened = new MinecraftWorldService(f.server as unknown as MinecraftDedicatedServer, f.root, f.capture);
  expect((await reopened.getState()).status?.position.x).toBe(52);
  f.state.worldId = '22222222-2222-4222-8222-222222222222';
  expect((await reopened.setPaused(false)).status?.surface).toBeUndefined();
  expect(f.capture).not.toHaveBeenCalled();
});

test('only seeds map rendering on demand using her server position', async () => {
  const f = await fixture();
  f.service.renderNearbyMap();
  await f.service.getState();
  expect(f.server.renderNearbyMap).not.toHaveBeenCalled();
  f.service.renderNearbyMap();
  expect(f.server.renderNearbyMap).toHaveBeenCalledWith(f.state);
});
