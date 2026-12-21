// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { parseBatch } from './mc-life-batch.mjs';
import { writeCurve } from './mc-life-knowledge.mjs';

test('serializes writers, preserves given order and allows concurrent read-only evaluation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-curve-'));
  const args = ['--out', dir, '--seeds', 'b,a', '--concurrency', '2'];
  const batch = parseBatch([...args, '--sequential']);
  expect(batch.concurrency).toBe(1);
  expect(batch.jobs.map(j => j.name)).toEqual(['b-1', 'a-1']);
  expect(batch.knowledge.file).toBe(join(dir, 'knowledge.json'));
  expect(() => parseBatch([...args, '--knowledge-frozen'])).toThrow();
  expect(() => parseBatch([...args, '--knowledge-file', batch.knowledge.file])).toThrow();
  expect(() => parseBatch([...args, '--sequential', '--knowledge-file', join(dir, 'a-1/memory/k.json')])).toThrow();
  writeFileSync(batch.knowledge.file, '{}');
  const frozen = parseBatch([...args, '--knowledge-frozen', '--knowledge-file', batch.knowledge.file]);
  expect(frozen.concurrency).toBe(2);
  expect(frozen.knowledge.digest).toHaveLength(64);
  for (const job of [...batch.jobs].reverse()) {
    mkdirSync(join(dir, job.name));
    writeFileSync(join(dir, job.name, 'knowledge-summary.json'), JSON.stringify({ hits: job.name === 'b-1' ? 2 : 1 }));
    writeCurve(frozen);
  }
  expect(JSON.parse(readFileSync(join(dir, 'learning-curve.json'), 'utf8'))).toEqual([{ index: 1, hits: 2 }, { index: 2, hits: 1 }]);
});
