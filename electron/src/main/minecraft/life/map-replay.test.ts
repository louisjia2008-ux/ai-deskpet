// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { decide, type BrainInput } from './brain';
import { mapSchema, mark, migrate, observeMap } from './map-memory';
import { freshMemory } from './memory';

const file = process.env.DESKPET_MAP_RECORDING;
test.skipIf(!file)('checks every frame and follows an older flock or changes a repeatedly empty bearing', () => {
  const m = freshMemory('replay');
  let checked = false;
  for (const line of readFileSync(file!, 'utf8').trim().split('\n')) {
    const input = JSON.parse(line) as BrainInput;
    const { obs, memory } = input;
    observeMap(m, obs);
    mapSchema.parse(m.map ?? []);
    if (checked || !obs.at || !memory.home.builtAt || memory.home.bed || obs.fibres?.sheep
        || obs.sightings?.some(s => s.type === 'minecraft:sheep') || obs.time.tick < 48_000) continue;
    migrate(memory);
    if (obs.at[0] !== 180 || obs.at[2] !== -218) continue;
    memory.map = memory.map?.filter(p => p.type !== 'empty' && p.type !== 'blocked');
    memory.explore = { yaw: 0, trips: 1 };
    const action = decide(structuredClone(input));
    if (!action.call.args?.seekPasture || action.call.args.yaw !== 0) continue;
    const [x, y, z] = obs.at;
    mark(memory, 'empty', [x, y, z + 64], obs.time.tick - 2000);
    mark(memory, 'empty', [x, y, z + 64], obs.time.tick - 1000);
    const next = decide(structuredClone(input));
    expect(next.call.skill).toBe('explore');
    expect(next.call.args?.yaw).not.toBe(0);
    mark(memory, 'minecraft:sheep', [x - 56, y, z], obs.time.tick - 48_000);
    expect(decide(input).call).toMatchObject({ skill: 'go_to', args: { x: x - 56, y, z } });
    checked = true;
  }
  expect(checked).toBe(true);
}, 30_000);
