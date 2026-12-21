// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { combineAfterRestart, parseBatch, runHarness } from './mc-life-batch.mjs';

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('batch planning', () => {
  it('assigns one port pair per run and caps parallel worlds at four', () => {
    const batch = parseBatch(['--out', '.', '--seeds', '22,7', '--repeats', '2', '--concurrency', '6']);
    expect(batch.concurrency).toBe(4);
    expect(parseBatch(['--out', '.']).concurrency).toBe(3);
    expect(batch.jobs.map(({ name, port }) => [name, port])).toEqual([
      ['22-1', 25701], ['22-2', 25703], ['7-1', 25705], ['7-2', 25707],
    ]);
  });
  it.each(['25660', '25661', '25662', '65535'])('rejects an unsafe port pair starting at %s', base => {
    expect(() => parseBatch(['--out', '.', '--seeds', '22', '--port-base', base])).toThrow(/端口/u);
  });
  it('allows one restart inside the requested duration', () => {
    expect(parseBatch(['--out', '.', '--days', '5', '--restart-after-days', '2']).restartAfter).toBe(2);
    expect(parseBatch(['--out', '.']).restartAfter).toBeNull();
    for (const value of ['0', '1.5', '3', '4'])
      expect(() => parseBatch(['--out', '.', '--days', '3', '--restart-after-days', value])).toThrow(/restart-after-days/u);
  });
  it('keeps signed 64-bit seeds intact on the command line', () => {
    const batch = parseBatch(['--out', '.', '--seeds', '-9223372036854775808,7']);
    expect(batch.jobs[0].seed).toBe('-9223372036854775808');
  });
});

describe('same-world restart', () => {
  const checkpoint = { tick: 24015, at: [5, 62, 4], worldId: 'a', dimension: 'overworld', inventory: { log: 2 },
    stats: { deaths: 1 }, home: { origin: [5, 62, 3] }, farm: null };
  const first = { seed: '1', initial: { inventory: {} }, end: checkpoint, ticks: 24015, checks: 3, idleChecks: 2, aliveChecks: 2,
    deaths: [{ cause: 'fall' }], modelCalls: 0, remarks: 2, skills: { mine: { ok: 1, failed: 1, reasons: { stuck: 1 } } } };
  const second = { ...first, initial: { ...checkpoint, tick: 24022 }, end: { ...checkpoint, tick: 72001 }, ticks: 72001,
    checks: 7, idleChecks: 1, aliveChecks: 7, deaths: [], stats: { deaths: 1 }, skills: { ...first.skills, rest: { ok: 3, failed: 0, reasons: {} } } };
  it('keeps the first death, weights idle samples, and does not double-count elapsed ticks or cumulative stats', () => {
    expect(combineAfterRestart(first, second)).toMatchObject({
      checks: 10, idleShare: 0.3, aliveChecks: 9, deaths: first.deaths, stats: { deaths: 1 }, ticks: 72001,
      initial: first.initial, restart: { before: checkpoint, after: second.initial }, remarks: 4,
      skills: { mine: { ok: 2, failed: 2, reasons: { stuck: 2 } }, rest: { ok: 3 } },
    });
    expect(first.skills.mine.ok).toBe(1);
  });
  it('rejects a reset, lost belongings, displaced spawn, forgotten home, or idle second process', () => {
    for (const change of [{ tick: 3 }, { worldId: 'b' }, { dimension: 'nether' }, { inventory: {} }, { at: [42, 67, 42] },
      { stats: { deaths: 0 } }, { home: {} }, { farm: undefined }, { pantry: { bread: 1 } },
      { granary: { at: [5, 64, 5], wheat: 30, seeds: 7, checkedTick: 23_000 } }, { ironSearchDay: 3 }, { stoneSearchDay: 2 }])
      expect(() => combineAfterRestart(first, { ...second, initial: { ...checkpoint, ...change } })).toThrow(/重启/u);
    expect(() => combineAfterRestart(first, { ...second, skills: {} })).toThrow(/继续行动/u);
  });
});

describe('owned process cleanup', () => {
  it.each(['transient', 'persistent', 'signal'])('requires ESRCH after a denied probe and propagates permission failures (%s)', async mode => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-life-group-'));
    dirs.push(dir);
    // Only the disposable leader runs. Simulate OS responses during cleanup.
    const kill = vi.spyOn(process, 'kill').mockImplementation((_id, signal) => {
      if (signal === 'SIGTERM' && mode !== 'signal') return true;
      const code = mode === 'transient' && kill.mock.calls.length > 2 ? 'ESRCH' : 'EPERM';
      throw Object.assign(new Error(code), { code });
    });
    try {
      const pending = runHarness({
        args: ['-e', 'process.exit(7)'], env: process.env, timeoutMs: 2000,
        log: join(dir, 'child.log'), signal: new globalThis.AbortController().signal,
      });
      if (mode === 'transient') await expect(pending).resolves.toMatchObject({ status: 'crashed' });
      else await expect(pending).rejects.toMatchObject({ code: 'EPERM' });
      const [group] = kill.mock.calls[0];
      expect(group).toBeLessThan(0);
      expect(kill.mock.calls[0]).toEqual([group, 'SIGTERM']);
      if (mode === 'persistent') expect(kill.mock.calls.length).toBeGreaterThan(2);
      else expect(kill.mock.calls).toHaveLength(mode === 'signal' ? 1 : 3);
      for (const call of kill.mock.calls.slice(1)) expect(call).toEqual([group, 0]);
    } finally {
      kill.mockRestore();
    }
  }, 15000);

  it.each([['crash', 'crashed'], ['resists-term', 'crashed'], ['timeout', 'timed-out'], ['interrupt', 'crashed']])('reaps a descendant on %s', async (mode, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-life-group-'));
    dirs.push(dir);
    const ids = join(dir, 'ids.json');
    // Both processes are disposable Node timers. The descendant outlives the leader on a crash.
    const leaf = `
      if (process.argv[2] === 'resists-term')
        process.on('SIGTERM', () => require('node:fs').writeFileSync(process.argv[1] + '.term', 'received'));
      process.send('ready');
      setInterval(() => {}, 60000);
    `;
    const child = `
      const { spawn } = require('node:child_process');
      const leaf = spawn(process.execPath, ['-e', ${JSON.stringify(leaf)}, ...process.argv.slice(1)], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      leaf.once('message', () => {
        // The interrupter waits for this path. Never expose an empty file to a concurrent abort.
        const fs = require('node:fs');
        fs.writeFileSync(process.argv[1] + '.tmp', JSON.stringify([process.pid, leaf.pid]));
        fs.renameSync(process.argv[1] + '.tmp', process.argv[1]);
        if (['crash', 'resists-term'].includes(process.argv[2])) process.exit(7);
      });
      setInterval(() => {}, 60000);
    `;
    const controller = new globalThis.AbortController();
    const running = runHarness({
      args: ['-e', child, ids, mode], env: process.env, timeoutMs: 2000,
      log: join(dir, 'child.log'), signal: controller.signal,
    });
    if (mode === 'interrupt') {
      const deadline = Date.now() + 1800;
      while (!existsSync(ids) && Date.now() < deadline) await delay(20);
      controller.abort('interrupted');
    }
    const result = await running;
    expect(result.status).toBe(expected);
    if (mode === 'resists-term') expect(readFileSync(ids + '.term', 'utf8')).toBe('received');
    const [leader, leafPid] = JSON.parse(readFileSync(ids, 'utf8'));
    for (const id of [-leader, leafPid]) expect(() => process.kill(id, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
  }, 15000);
});
