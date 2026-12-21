import { expect, test } from 'vitest';
import mechanics from './mechanics.json';

test('the GameTest export includes every monster and spawn pool with field provenance', () => {
  expect(mechanics.gameVersion).toBe('1.21.8');
  const allowed = new Set(['registry', 'attribute', 'goal', 'measured']);
  expect(new Set(mechanics.entities.map(m => m.id)).size).toBe(84);
  expect(mechanics.entities.filter(m => m.group === 'monster')).toHaveLength(40);
  expect(new Set(mechanics.biomes.map(b => b.id)).size).toBe(65);
  expect([...new Set(mechanics.items)].sort()).toEqual(mechanics.items);
  expect(mechanics.items).toEqual(expect.arrayContaining(['minecraft:oak_planks', 'minecraft:red_bed', 'minecraft:barrel']));
  for (const row of [mechanics, ...mechanics.entities, ...mechanics.biomes]) {
    for (const field of Object.keys(row).filter(k => k !== 'sources'))
      expect(allowed.has((row.sources as Record<string, string>)[field]!)).toBe(true);
  }
  for (const b of mechanics.biomes) {
    for (const pool of Object.values(b.spawns)) for (const entry of pool) {
      expect(entry.id).toMatch(/^minecraft:[a-z_]+$/u);
      expect(entry.weight).toBeGreaterThan(0);
      expect(entry.max).toBeGreaterThanOrEqual(entry.min);
      for (const name of Object.keys(entry)) expect(b.sources[name as keyof typeof b.sources]).toBe('registry');
    }
  }
  for (const m of mechanics.entities.filter(m => m.ranged)) {
    expect(m.range).toBeGreaterThan(0);
    expect(m.intervalTicks).toBeGreaterThan(0);
    if (m.maxIntervalTicks !== null) expect(m.maxIntervalTicks).toBeGreaterThanOrEqual(m.intervalTicks!);
  }
});

const entity = (id: string) => mechanics.entities.find(m => m.id === 'minecraft:' + id);

test('default attributes and dimensions match the live instances in exportMechanics', () => {
  expect(entity('skeleton')).toMatchObject({ maxHealth: 20, movementSpeed: 0.25, followRange: 16, attackDamage: 2,
    width: 0.6, height: 1.99, burnsInDaylight: true, range: 15, intervalTicks: 40, hardIntervalTicks: 20, chargeTicks: 20 });
  expect(entity('creeper')).toMatchObject({ maxHealth: 20, fuseTicks: 30, explosionRadius: 3, ranged: false });
  expect(entity('zombie')).toMatchObject({ maxHealth: 20, movementSpeed: 0.23, attackDamage: 3, followRange: 35, burnsInDaylight: true });
  expect(entity('spider')).toMatchObject({ width: 1.4, height: 0.9, maxHealth: 16, burnsInDaylight: false });
  expect(entity('enderman')).toMatchObject({ height: 2.9, maxHealth: 40, followRange: 64, attackDamage: 7 });
  expect(entity('ghast')).toMatchObject({ range: 64, intervalTicks: 60, sources: { intervalTicks: 'measured' } });
  expect(entity('blaze')).toMatchObject({ intervalTicks: 6, maxIntervalTicks: 166 });
  expect(entity('ender_dragon')).toMatchObject({ range: 64, intervalTicks: 5, maxIntervalTicks: null });
  expect(entity('pillager')).toMatchObject({ chargeTicks: 25, intervalTicks: 20, maxIntervalTicks: 39 });
  expect(entity('husk')?.burnsInDaylight).toBe(false);
  expect(entity('cow')?.attackDamage).toBeNull();
});
