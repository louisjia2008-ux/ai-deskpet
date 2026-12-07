import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useEffect, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type * as AtomicFile from '../../main/persistence/atomic-file';

vi.mock('electron', () => ({ dialog: {} }));
const disk = vi.hoisted(() => ({
  gates: [] as Array<{ wait: Promise<void>; entered(): void; fail: boolean }>,
  attempts: [] as number[],
}));
vi.mock('../../main/persistence/atomic-file', async (importOriginal) => {
  const actual = await importOriginal<typeof AtomicFile>();
  return { ...actual, atomicWriteFile: async (...args: Parameters<typeof actual.atomicWriteFile>) => {
    if (args[0].endsWith('character-preferences.json')) {
      disk.attempts.push(JSON.parse(String(args[1])).data.scale as number);
      const gate = disk.gates.shift();
      if (gate) {
        gate.entered(); await gate.wait;
        if (gate.fail) throw new Error('Synthetic preference write failure');
      }
    }
    return actual.atomicWriteFile(...args);
  } };
});
import { CharacterService } from '../../main/character-service';
import { useCompanionScale } from './use-companion-scale';

const roots: string[] = [], releases: Array<() => void> = [], operations: Promise<void>[] = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await act(async () => { await Promise.allSettled(operations.splice(0)); });
  cleanup(); disk.gates = []; disk.attempts = [];
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  vi.unstubAllGlobals();
});

const delayWrite = (fail = false) => {
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  disk.gates.push({ wait, entered, fail }); releases.push(release);
  return { started, release };
};
const request = (change: (value: number) => Promise<void>, value: number): Promise<void> => {
  let operation!: Promise<void>;
  act(() => { operation = change(value); });
  operations.push(operation);
  return operation;
};
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-scale-')); roots.push(root);
  const service = new CharacterService(root); await service.initialize();
  const savedListeners = new Set<(scale: number) => void>();
  const calls: number[] = [];
  const setScale = async (scale: number) => {
    calls.push(scale);
    const state = await service.setScale(scale);
    // Match character:set-scale's awaited #emitCharacter before its IPC reply.
    const emitted = await service.getState();
    for (const listener of savedListeners) listener(emitted.scale);
    return state;
  };
  vi.stubGlobal('deskpet', { character: { setScale } });
  const useSlider = () => {
    const [saved, setSaved] = useState(1);
    useEffect(() => {
      savedListeners.add(setSaved);
      return () => { savedListeners.delete(setSaved); };
    }, []);
    return useCompanionScale(saved);
  };
  const persisted = async (): Promise<number> => JSON.parse(await readFile(join(root, 'character-preferences.json'), 'utf8')).data.scale as number;
  const reopened = async (): Promise<number> => {
    const next = new CharacterService(root); await next.initialize(); return (await next.getState()).scale;
  };
  return { service, calls, useSlider, persisted, reopened };
};

it('coalesces one slider to its newest input and persists it through reopen', async () => {
  const f = await fixture(), gate = delayWrite();
  const slider = renderHook(f.useSlider);
  const first = request(slider.result.current.change, 1.5); await gate.started;
  request(slider.result.current.change, 3); request(slider.result.current.change, 1);
  expect(slider.result.current.scale).toBe(1); expect(f.calls).toEqual([1.5]);
  await act(async () => { gate.release(); await first; });
  expect(f.calls).toEqual([1.5, 1]); expect(disk.attempts).toEqual([1.5, 1]);
  expect(await f.persisted()).toBe(1); expect(await f.reopened()).toBe(1);
  expect(slider.result.current).toMatchObject({ scale: 1, failed: false });
});

it('keeps Chat reset newer than Look input when Look unmounts and Chat stays mounted', async () => {
  const f = await fixture(), gate = delayWrite();
  const chat = renderHook(f.useSlider), look = renderHook(f.useSlider);
  const first = request(look.result.current.change, 1.5); await gate.started;
  request(look.result.current.change, 3); look.unmount();
  request(chat.result.current.change, 1);
  expect(chat.result.current.scale).toBe(1); expect(f.calls).toEqual([1.5]);
  await act(async () => { gate.release(); await first; });
  expect(f.calls).toEqual([1.5, 1]); expect(disk.attempts).toEqual([1.5, 1]);
  expect(await f.persisted()).toBe(1); expect(await f.reopened()).toBe(1);
  expect(chat.result.current).toMatchObject({ scale: 1, failed: false });
});

it('keeps Look reset newer than input from the still-mounted hidden Chat slider', async () => {
  const f = await fixture(), gate = delayWrite();
  const chat = renderHook(f.useSlider);
  const first = request(chat.result.current.change, 1.5); await gate.started;
  request(chat.result.current.change, 3);
  const look = renderHook(f.useSlider);
  expect(look.result.current.scale).toBe(3);
  request(look.result.current.change, 1);
  expect(chat.result.current.scale).toBe(1); expect(look.result.current.scale).toBe(1);
  await act(async () => { gate.release(); await first; });
  expect(f.calls).toEqual([1.5, 1]); expect(disk.attempts).toEqual([1.5, 1]);
  expect(await f.persisted()).toBe(1); expect(await f.reopened()).toBe(1);
  expect(chat.result.current).toMatchObject({ scale: 1, failed: false });
  expect(look.result.current).toMatchObject({ scale: 1, failed: false });
});

it('retains the latest unsent input when its originating slider unmounts', async () => {
  const f = await fixture(), gate = delayWrite();
  const old = renderHook(f.useSlider);
  const first = request(old.result.current.change, 1.5); await gate.started;
  request(old.result.current.change, 3); old.unmount();
  const next = renderHook(f.useSlider); expect(next.result.current.scale).toBe(3);
  await act(async () => { gate.release(); await first; });
  expect(f.calls).toEqual([1.5, 3]); expect(await f.persisted()).toBe(3); expect(await f.reopened()).toBe(3);
  expect(next.result.current).toMatchObject({ scale: 3, failed: false });
});

it('accepts a new operation after the first preference save fails', async () => {
  const f = await fixture(), gate = delayWrite(true);
  const slider = renderHook(f.useSlider);
  const first = request(slider.result.current.change, 1.5); await gate.started;
  await act(async () => { gate.release(); await first; });
  expect(slider.result.current.failed).toBe(true);
  await act(async () => { await request(slider.result.current.change, 0.8); });
  expect(f.calls).toEqual([1.5, 0.8]); expect(await f.persisted()).toBe(0.8); expect(await f.reopened()).toBe(0.8);
  expect(slider.result.current).toMatchObject({ scale: 0.8, failed: false });
});

it('does not apply an older failure to a newer cross-entry operation', async () => {
  const f = await fixture(), firstGate = delayWrite(true), latestGate = delayWrite();
  const chat = renderHook(f.useSlider), look = renderHook(f.useSlider);
  const first = request(look.result.current.change, 1.5); await firstGate.started;
  request(look.result.current.change, 3); look.unmount(); request(chat.result.current.change, 1);
  await act(async () => { firstGate.release(); await latestGate.started; });
  expect(chat.result.current).toMatchObject({ scale: 1, failed: false });
  await act(async () => { latestGate.release(); await first; });
  expect(f.calls).toEqual([1.5, 1]); expect(disk.attempts).toEqual([1.5, 1]);
  expect(await f.persisted()).toBe(1); expect(await f.reopened()).toBe(1);
  expect(chat.result.current).toMatchObject({ scale: 1, failed: false });
});
