// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AFTER_TICKS, BlackBox, KEEP } from './blackbox';
import { decodeSurface } from './blackbox-render';
import type { Observation } from './protocol';

const home = { door: [3, 64, 0] as [number, number, number], inside: [3, 64, 2] as [number, number, number], bed: null };
const obs = (tick: number, over: Partial<Observation> = {}): Observation => ({
  present: true, alive: true, time: { tick, day: 4, timeOfDay: tick % 24000, raining: false, thundering: false },
  at: [3, 64, 2], dimension: 'minecraft:overworld', health: 20, food: 20, inventory: {}, threats: [], ...over,
});
// One row of 81 plains cells, 81 times: [run, material, height].
const plains = Buffer.from(Array.from({ length: 81 }, () => [81, 1, 64]).flat()).toString('base64');
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe('flight recorder', () => {
  it('saves the window and the half minute after a long wait indoors, with a picture', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'box-'));
    const box = new BlackBox(dir, async () => ({ tiles: plains, centre: [3, 64, 2] }));
    const pillager = { type: 'minecraft:pillager', distance: 13, at: [9, 61, -8] as [number, number, number], hidden: true, targeting: true };
    let tick = 1000;
    for (; tick <= 7200; tick += 100) box.frame(obs(tick, { threats: [pillager] }), { key: 'wait_inside', label: '在屋里等怪物走开', why: '门外有怪物' }, home);
    expect(readdirSync(dir)).toEqual([]);
    for (const end = tick + AFTER_TICKS; tick <= end; tick += 100) box.frame(obs(tick), { key: 'wait_inside', label: '在屋里等怪物走开', why: '门外有怪物' }, home);
    await settle();
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(2);
    const incident = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8'));
    expect(incident).toMatchObject({ kind: 'pinned', day: 4 });
    expect(incident.frames.length).toBeGreaterThan(30);
    const svg = readFileSync(join(dir, files[1]!), 'utf8');
    expect(svg).toContain('困在屋里');
    expect(svg).toContain('#abd67c');
  });

  it('keeps only the newest incidents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'box-'));
    const box = new BlackBox(dir);
    for (let i = 0; i < KEEP + 5; i++) {
      const tick = 10_000 * (i + 1);
      box.frame(obs(tick), { key: 'explore', label: '探路', why: '' }, home);
      box.event({ tick, type: 'died', cause: 'creeper' });
      box.frame(obs(tick + AFTER_TICKS), { key: 'explore', label: '探路', why: '' }, home);
      await settle();
    }
    expect(readdirSync(dir).filter(n => n.endsWith('.json'))).toHaveLength(KEEP);
  });

  it('decodes the live map surface', () => {
    expect(decodeSurface(plains)?.[0]).toBe(1 * 256 + 64);
    expect(decodeSurface('AAAA')).toBeNull();
  });
});
