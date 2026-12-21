// @vitest-environment node
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { test, expect, vi } from 'vitest';
import { decide, type BrainInput } from './brain';
import { decide as legacy } from './__legacy__/brain';
import * as planner from './brain/plan/planner';
import * as shield from './brain/plan/shield';

const root = process.env.DESKPET_REPLAY_DIR;
const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
const rank = (map: Map<string, number>) => [...map].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 30);

function* recording(dir: string) {
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('decisions.jsonl')).sort();
  for (const file of files) {
    const lines = readFileSync(join(dir, file), 'utf8').trim().split('\n');
    for (const line of lines) yield { line, input: JSON.parse(line) as BrainInput };
  }
}

test.skipIf(!root)('replay recorded decisions', () => {
  const random = vi.spyOn(Math, 'random');
  const reset = () => {
    let state = 47;
    random.mockImplementation(() => ((state = Math.imul(state, 48271) >>> 0) / 2 ** 32));
  };
  function run(fn: typeof decide, input: BrainInput) {
    reset();
    return fn(structuredClone(input));
  }
  const choose = vi.spyOn(planner, 'plan');
  const check = vi.spyOn(shield, 'veto');
  const transitions = new Map<string, number>(), vetoes = new Map<string, number>();
  const digest = createHash('sha256');
  let total = 0, reached = 0, exact = 0, same = 0, vetoCount = 0, deferred = 0;
  try {
    for (const { line, input } of recording(root!)) {
      digest.update(line + '\n');
      vi.clearAllMocks();
      const before = run(legacy, input);
      const after = run(decide, input);
      total++;
      const equal = isDeepStrictEqual(before, after);
      if (equal) exact++;
      if (before.key === after.key) same++;
      else bump(transitions, `${before.key} → ${after.key}`);
      if (!choose.mock.calls.length) {
        if (!equal) expect(after).toStrictEqual(before);
        expect(check).not.toHaveBeenCalled();
        continue;
      }
      reached++;
      expect(choose).toHaveBeenCalledTimes(1);
      if (!choose.mock.results[0]!.value) deferred++;
      for (const [i, result] of check.mock.results.entries()) if (result.value) {
        vetoCount++;
        bump(vetoes, `${check.mock.calls[i]![1].key} · ${result.value}`);
      }
    }
    expect(total).toBeGreaterThan(0);
    const stats = { sha256: digest.digest('hex'), total, exact, same, protected: total - reached, reached, deferred,
      transitions: rank(transitions), vetoCount, vetoes: rank(vetoes) };
    if (process.env.DESKPET_REPLAY_STATS) writeFileSync(process.env.DESKPET_REPLAY_STATS, JSON.stringify(stats, null, 2) + '\n', { flag: 'wx' });
    process.stdout.write(JSON.stringify(stats) + '\n');
  } finally { vi.restoreAllMocks(); }
}, 120_000);
