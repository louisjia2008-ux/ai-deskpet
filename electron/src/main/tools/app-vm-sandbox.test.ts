// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnedLifecycle } from '../../../tests/support/acceptance-isolation';
import { createAppVmSandbox } from './app-vm-sandbox';
import { VmSandbox } from './vm-sandbox';
import type { VmExec } from './vm-sandbox';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const fixture = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deskpet-app-vm-test-')));
  roots.push(root);
  const userHome = join(root, 'synthetic-user-home'), profileRoot = join(root, 'isolated-profile');
  await mkdir(join(userHome, '.deskpet-vm', 'deskpet'), { recursive: true });
  await mkdir(join(userHome, 'DeskPet Sandbox'));
  await mkdir(profileRoot);
  await writeFile(join(userHome, '.deskpet-vm', 'deskpet.yaml'), 'SYNTHETIC EXISTING VM CONFIG');
  await writeFile(join(userHome, '.deskpet-vm', 'deskpet', 'disk.qcow2'), 'SYNTHETIC DISK BYTES, NOT A VM IMAGE');
  await writeFile(join(userHome, 'DeskPet Sandbox', 'owner-work.txt'), 'SYNTHETIC EXISTING SHARED DATA');
  await writeFile(join(userHome, 'settings.json'), 'SYNTHETIC EXISTING SETTINGS');
  return { userHome, profileRoot };
};
const snapshot = async (root: string): Promise<Record<string, string>> => {
  const result: Record<string, string> = {};
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const target = join(root, name);
    result[name] = (await lstat(target)).isDirectory() ? '<directory>' : (await readFile(target)).toString('hex');
  }
  return result;
};
const fakeLima = (state: 'Running' | 'absent' = 'Running') => vi.fn<VmExec>(async args => ({
  code: args[0] === 'list' && state === 'absent' ? 1 : 0,
  output: Buffer.from(args[0] === 'list' ? state + '\n' : ''),
  truncated: false,
}));

describe('application VM isolation boundary', () => {
  it.each([
    ['0', 'Running'], ['1', 'Running'], ['0', 'absent'], ['1', 'absent'],
  ] as const)('isolated packaged VM stays unavailable with development flag %s and existing state %s', async (flag, state) => {
    vi.stubEnv('DESKPET_E2E_VM', flag);
    const paths = await fixture(), before = await snapshot(paths.userHome), exec = fakeLima(state);
    const vm = createAppVmSandbox({ ...paths, isPackaged: true, isolatedProfile: true, exec });
    expect(vm).toBeInstanceOf(VmSandbox);
    expect(await vm.status()).toMatchObject({ state: 'unavailable', busy: null });
    expect(vm.created).toBe(false);
    expect(vm.sharedFolder).toBe(join(paths.profileRoot, 'DeskPet Sandbox'));
    await expect(vm.setup()).rejects.toThrow('vm.unavailable');
    await expect(vm.stop()).rejects.toThrow('vm.unavailable');
    await expect(vm.remove()).rejects.toThrow('vm.unavailable');
    expect(() => vm.run('id', 5, new AbortController().signal)).toThrow('tool.notRequested');
    vm.dispose();
    vm.dispose();
    expect(exec).not.toHaveBeenCalled();
    expect(await snapshot(paths.userHome)).toEqual(before);
    expect(await snapshot(paths.profileRoot)).toEqual({});
  });

  it('routes folder-only VM actions into the isolated profile without touching the shared home', async () => {
    vi.stubEnv('DESKPET_E2E_VM', '1');
    const paths = await fixture(), before = await snapshot(paths.userHome), exec = fakeLima();
    const vm = createAppVmSandbox({ ...paths, isPackaged: true, isolatedProfile: true, exec });
    // Mirrors vm:open-folder's directory creation, without opening Finder.
    await mkdir(vm.sharedFolder, { recursive: true });
    expect(await readdir(paths.profileRoot)).toEqual(['DeskPet Sandbox']);
    expect(await snapshot(paths.userHome)).toEqual(before);
    vm.dispose();
    expect(exec).not.toHaveBeenCalled();
  });

  it.each(['0', '1'])('failed candidate validation cleanup never controls the shared VM with development flag %s', async flag => {
    vi.stubEnv('DESKPET_E2E_VM', flag);
    const paths = await fixture(), before = await snapshot(paths.userHome), exec = fakeLima();
    const vm = createAppVmSandbox({ ...paths, isPackaged: true, isolatedProfile: true, exec });
    const close = vi.fn(async () => { vm.dispose(); });
    const lifecycle = createOwnedLifecycle({
      launch: async () => ({ close }),
      validate: async () => { await vm.status(); throw new Error('Synthetic candidate validation failed'); },
      isExited: async () => true,
    });
    await expect(lifecycle.launch()).rejects.toThrow('Synthetic candidate validation failed');
    expect(close).toHaveBeenCalledOnce();
    expect(lifecycle.current()).toBeUndefined();
    await lifecycle.close();
    expect(exec).not.toHaveBeenCalled();
    expect(await snapshot(paths.userHome)).toEqual(before);
  });

  it('keeps the packaged daily VM lifecycle, including Running to stop, behind the non-isolated boundary', async () => {
    vi.stubEnv('DESKPET_E2E_VM', '0');
    const paths = await fixture(), before = await snapshot(paths.userHome), exec = fakeLima();
    const vm = createAppVmSandbox({ ...paths, isPackaged: true, isolatedProfile: false, exec });
    expect((await vm.status()).state).toBe('running');
    expect(vm.sharedFolder).toBe(join(paths.userHome, 'DeskPet Sandbox'));
    vm.dispose();
    expect(exec.mock.calls).toEqual([
      [['list', '--format', '{{.Status}}', 'deskpet'], { timeoutMs: 20_000 }],
      [['stop', 'deskpet'], { detached: true }],
    ]);
    expect(await snapshot(paths.userHome)).toEqual(before);
  });

  it.each(['0', '1'])('retains explicit non-isolated development opt-in %s', async flag => {
    vi.stubEnv('DESKPET_E2E_VM', flag);
    const paths = await fixture(), exec = fakeLima();
    const vm = createAppVmSandbox({ ...paths, isPackaged: false, isolatedProfile: false, exec });
    expect((await vm.status()).state).toBe(flag === '1' ? 'running' : 'unavailable');
    vm.dispose();
    expect(exec.mock.calls.map(call => call[0][0])).toEqual(flag === '1' ? ['list', 'stop'] : []);
  });
});
