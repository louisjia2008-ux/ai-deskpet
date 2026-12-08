import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPackage } from '@electron/asar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VALIDATION_BUNDLE_ID, assertNoDeskPetProcesses, assertOwnedRuntime, assertSyntheticAcceptanceRoot,
  assertValidationArtifactIdentity, createOwnedLifecycle, createSyntheticAcceptanceRoot, prepareValidationCandidate, sampleDeskPetProcesses } from '../support/acceptance-isolation';
import type { AcceptanceCandidate, AcceptanceCommandRunner, OwnedRuntimeObservation } from '../support/acceptance-isolation';

const probe = vi.fn<AcceptanceCommandRunner>();
const candidateExecutable = '/synthetic/Candidate.app/Contents/MacOS/validation-runner';
const roots: string[] = [];
const synthetic = async () => { const value = await createSyntheticAcceptanceRoot('unit'); roots.push(value.root); return value; };
beforeEach(() => {
  probe.mockReset();
  probe.mockImplementation((command, args) => {
    if (command === '/bin/ps') return '1 /sbin/launchd\n22 /usr/bin/node\n';
    if (command === '/usr/bin/plutil') return JSON.parse(readFileSync((args as string[]).at(-1)!, 'utf8')).CFBundleIdentifier as string;
    throw Error('Unexpected test command');
  });
});
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const candidateFixture = async (mode: unknown = 'validation-candidate', bundleId = VALIDATION_BUNDLE_ID, executableName = 'deskpet-electron', bundleName = 'Candidate.app') => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'acceptance-package-unit-'))); roots.push(root);
  const source = join(root, 'source'), bundle = join(root, bundleName);
  await mkdir(source); await mkdir(join(bundle, 'Contents/MacOS'), { recursive: true }); await mkdir(join(bundle, 'Contents/Resources'));
  await writeFile(join(source, 'package.json'), JSON.stringify(mode === '__missing__' ? {} : { deskpetBuild: { version: 1, mode } }));
  const executable = join(bundle, 'Contents/MacOS', executableName), asar = join(bundle, 'Contents/Resources/app.asar');
  await writeFile(executable, 'synthetic non-executable bytes');
  await writeFile(join(bundle, 'Contents/Info.plist'), JSON.stringify({ CFBundleIdentifier: bundleId }));
  await createPackage(source, asar);
  return { root, executable, asar, bundle, sha256: createHash('sha256').update(await readFile(asar)).digest('hex') };
};

describe('validation identity and exact package guard', () => {
  it('rejects daily/shared identities and installed paths without inspecting an installed app', () => {
    for (const metadata of [
      { artifactMode: 'daily', bundleIdentifier: VALIDATION_BUNDLE_ID },
      { artifactMode: 'validation-candidate', bundleIdentifier: 'com.deskpet.companion.electron' },
      { artifactMode: undefined, bundleIdentifier: VALIDATION_BUNDLE_ID },
      { artifactMode: 'validation-candidate', bundleIdentifier: VALIDATION_BUNDLE_ID, executablePath: join(homedir(), 'Applications/DeskPet Electron.app/Contents/MacOS/deskpet-electron') },
    ]) expect(() => assertValidationArtifactIdentity(metadata)).toThrow(/UNVERIFIED/u);
    expect(probe).not.toHaveBeenCalled();
  });
  it('reads an actual synthetic ASAR and accepts only its pinned validation metadata', async () => {
    const f = await candidateFixture();
    await expect(prepareValidationCandidate(f.executable, f.sha256, probe)).resolves.toMatchObject({ executable: f.executable, bundle: f.bundle,
      asar: f.asar, sha256: f.sha256, artifactMode: 'validation-candidate', bundleIdentifier: VALIDATION_BUNDLE_ID });
    expect(probe).toHaveBeenCalledWith('/usr/bin/plutil', expect.arrayContaining(['CFBundleIdentifier']));
  });
  it.each([
    ['daily', VALIDATION_BUNDLE_ID], ['validation-candidate', 'com.deskpet.companion.electron'], ['__missing__', VALIDATION_BUNDLE_ID],
  ])('rejects actual ASAR/Info metadata mismatch (%s, %s)', async (mode, bundleId) => {
    const f = await candidateFixture(mode, bundleId);
    await expect(prepareValidationCandidate(f.executable, f.sha256, probe)).rejects.toThrow(/UNVERIFIED/u);
  });
  it('rejects a wrong ASAR hash before invoking plutil', async () => {
    const f = await candidateFixture();
    await expect(prepareValidationCandidate(f.executable, '0'.repeat(64), probe)).rejects.toThrow(/UNVERIFIED/u);
    expect(probe).not.toHaveBeenCalled();
  });
  it('treats failed plutil as unavailable, never as a default identity', async () => {
    const f = await candidateFixture(); probe.mockImplementation(() => { throw Error('Synthetic plutil failure'); });
    await expect(prepareValidationCandidate(f.executable, f.sha256, probe)).rejects.toThrow(/UNVERIFIED: candidate metadata unavailable/u);
  });
  it('rejects symlinked executable and bundle metadata', async () => {
    const f = await candidateFixture(), link = join(f.root, 'linked-executable'); await symlink(f.executable, link);
    await expect(prepareValidationCandidate(link, f.sha256, probe)).rejects.toThrow(/UNVERIFIED/u);
    const info = join(f.bundle, 'Contents/Info.plist'), target = join(f.root, 'info.json');
    await writeFile(target, JSON.stringify({ CFBundleIdentifier: VALIDATION_BUNDLE_ID })); await unlink(info); await symlink(target, info);
    await expect(prepareValidationCandidate(f.executable, f.sha256, probe)).rejects.toThrow(/UNVERIFIED/u);
  });
});

describe('synthetic roots and runtime identity', () => {
  it('creates the marker and mock-keychain args, rejects an unrelated root before any service starts', async () => {
    const first = await synthetic(), canary = await synthetic();
    await assertSyntheticAcceptanceRoot(first.root);
    expect(first.args).toEqual([`--deskpet-isolated-profile=${first.root}`, '--use-mock-keychain']);
    const marker = await readFile(join(canary.root, 'isolated-candidate.json'));
    await expect(assertSyntheticAcceptanceRoot(canary.root, first.root)).rejects.toThrow(/UNVERIFIED/u);
    expect(await readFile(join(canary.root, 'isolated-candidate.json'))).toEqual(marker);
    await expect(assertSyntheticAcceptanceRoot(join(homedir(), 'Library/Application Support/DeskPet Electron'))).rejects.toThrow(/UNVERIFIED/u);
  });
  it('rejects missing or tampered markers on a registered root', async () => {
    const f = await synthetic(), marker = join(f.root, 'isolated-candidate.json');
    await unlink(marker); await expect(assertSyntheticAcceptanceRoot(f.root)).rejects.toThrow(/UNVERIFIED/u);
    await writeFile(marker, JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate', acceptanceNonce: 'wrong' }));
    await expect(assertSyntheticAcceptanceRoot(f.root)).rejects.toThrow(/UNVERIFIED/u);
  });
  it('rejects a symlinked child even when root registration and marker are valid', async () => {
    const f = await synthetic(), canary = await synthetic();
    await symlink(canary.root, f.profile);
    await expect(assertSyntheticAcceptanceRoot(f.root)).rejects.toThrow(/UNVERIFIED/u);
  });
  it('requires observed app path, executable, synthetic userData and exact isolation flags', async () => {
    const f = await synthetic();
    const candidate: AcceptanceCandidate = { executable: '/synthetic/Candidate.app/Contents/MacOS/deskpet-electron', bundle: '/synthetic/Candidate.app',
      asar: '/synthetic/Candidate.app/Contents/Resources/app.asar', sha256: 'a'.repeat(64), bundleIdentifier: VALIDATION_BUNDLE_ID, artifactMode: 'validation-candidate' };
    const observed: OwnedRuntimeObservation = { isPackaged: true, appPath: candidate.asar, executablePath: candidate.executable, dataDirectory: f.profile, argv: f.args };
    await expect(assertOwnedRuntime(candidate, f.root, observed)).resolves.toBeUndefined();
    for (const patch of [{ dataDirectory: '/synthetic/personal-profile' }, { executablePath: '/different/app' }, { isPackaged: false },
      { argv: [f.args[0]!] }, { argv: [...f.args, '--deskpet-wechat-worker'] }, { argv: [...f.args, '--deskpet-isolated-profile=/other'] }]) {
      await expect(assertOwnedRuntime(candidate, f.root, { ...observed, ...patch })).rejects.toThrow(/UNVERIFIED/u);
    }
  });
});

describe('process evidence and owned lifecycle', () => {
  it('rejects known DeskPet executable and bundle identities without stopping anything', () => {
    probe.mockReturnValue('1 /sbin/launchd\n33 /some/DeskPet Electron.app/Contents/MacOS/deskpet-electron\n44 /other/DeskPet.app/Contents/MacOS/DeskPet\n');
    const sample = sampleDeskPetProcesses(candidateExecutable, probe); expect(sample.processes.map(row => row.pid)).toEqual([33, 44]);
    expect(() => assertNoDeskPetProcesses(sample)).toThrow(/Do not stop\/restart daily apps\/services/u);
  });
  it.each([
    '/work/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
    '/work/Renamed.app/Contents/MacOS/Electron',
    '/work/Renamed.app/Contents/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper',
    '/work/Renamed.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)',
  ])('fails closed on unattributed development Electron and Helpers: %s', executable => {
    probe.mockReturnValue(`1 /sbin/launchd\n55 ${executable}\n`);
    const sample = sampleDeskPetProcesses(candidateExecutable, probe);
    expect(sample.processes).toEqual([{ pid: 55, bundle: executable }]);
    expect(() => assertNoDeskPetProcesses(sample)).toThrow(/UNVERIFIED/u);
    expect(probe).toHaveBeenCalledExactlyOnceWith('/bin/ps', ['-axww', '-o', 'pid=,comm=']);
  });
  it.each([
    ['deskpet-electron', 'Renamed.app'],
    ['validation-runner', 'Candidate.app'],
    ['custom binary', 'Unbranded Candidate.app'],
  ])('tracks accepted candidate executable %s and every helper in %s', async (executableName, bundleName) => {
    const f = await candidateFixture('validation-candidate', VALIDATION_BUNDLE_ID, executableName, bundleName);
    await expect(prepareValidationCandidate(f.executable, f.sha256, probe)).resolves.toMatchObject({ executable: f.executable, bundle: f.bundle });
    const helper = join(f.bundle, 'Contents/Frameworks/Unbranded Helper.app/Contents/MacOS/helper-worker');
    probe.mockReturnValue(`1 /sbin/launchd\n66 ${f.executable}\n67 ${helper}\n`);
    const sample = sampleDeskPetProcesses(f.executable, probe);
    expect(sample).toMatchObject({ candidateExecutable: f.executable, candidateBundle: f.bundle });
    expect(sample.processes).toEqual([{ pid: 66, bundle: f.executable }, { pid: 67, bundle: helper }]);
    expect(() => assertNoDeskPetProcesses(sample)).toThrow(/UNVERIFIED/u);
    expect(probe).toHaveBeenLastCalledWith('/bin/ps', ['-axww', '-o', 'pid=,comm=']);
  });
  it('derives exact candidate coverage before metadata reads and does not confuse a sibling bundle prefix', () => {
    probe.mockReturnValue('1 /sbin/launchd\n22 /usr/bin/node\n33 /Applications/TextEdit.app/Contents/MacOS/TextEdit\n44 /synthetic/Candidate.app-malicious/Contents/MacOS/helper-worker\n');
    const sample = sampleDeskPetProcesses(candidateExecutable, probe);
    expect(sample).toMatchObject({ candidateExecutable, candidateBundle: '/synthetic/Candidate.app', processes: [] });
    expect(() => assertNoDeskPetProcesses(sample)).not.toThrow();
    expect(probe).toHaveBeenCalledExactlyOnceWith('/bin/ps', ['-axww', '-o', 'pid=,comm=']);
  });
  it.each([
    'relative/Candidate.app/Contents/MacOS/runner', '/synthetic/not-a-bundle/Contents/MacOS/runner',
    '/synthetic/Candidate.app/Contents/Resources/runner', '/synthetic/../Candidate.app/Contents/MacOS/runner',
    '/Applications/Candidate.app/Contents/MacOS/runner', '/synthetic/Candidate.app/Contents/MacOS/runner\n',
  ])('rejects an unsupported candidate process path before any command: %s', executable => {
    expect(() => sampleDeskPetProcesses(executable, probe)).toThrow(/UNVERIFIED/u);
    expect(probe).not.toHaveBeenCalled();
  });
  it('never treats failed, empty or malformed ps output as zero processes', () => {
    probe.mockImplementation(() => { throw Error('Synthetic ps denied'); });
    expect(() => sampleDeskPetProcesses(candidateExecutable, probe)).toThrow(/UNVERIFIED/u);
    for (const text of ['', 'unparseable row']) { probe.mockReturnValue(text); expect(() => sampleDeskPetProcesses(candidateExecutable, probe)).toThrow(/UNVERIFIED/u); }
    probe.mockReturnValue('1 /sbin/launchd\n'); expect(() => assertNoDeskPetProcesses(sampleDeskPetProcesses(candidateExecutable, probe))).not.toThrow();
  });
  it('closes only the object returned by this launch and independently confirms its exit', async () => {
    const child = { close: vi.fn(async () => undefined) }, unrelated = { close: vi.fn(async () => undefined) };
    const exited = vi.fn(async () => true), life = createOwnedLifecycle({ launch: async () => child, validate: async () => undefined, isExited: exited });
    expect(await life.launch()).toBe(child); await life.close();
    expect(child.close).toHaveBeenCalledOnce(); expect(exited).toHaveBeenCalledExactlyOnceWith(child); expect(unrelated.close).not.toHaveBeenCalled(); expect(life.current()).toBeUndefined();
  });
  it.each(['reject', 'still-running'])('retains the owned reference and forbids relaunch after cleanup %s', async failure => {
    const child = { close: vi.fn(async () => { if (failure === 'reject') throw Error('Synthetic close failure'); }) };
    const launch = vi.fn(async () => child), life = createOwnedLifecycle({ launch, validate: async () => undefined, isExited: async () => false });
    await life.launch(); await expect(life.close()).rejects.toThrow(/UNVERIFIED/u);
    expect(life.current()).toBe(child); await expect(life.launch()).rejects.toThrow(/UNVERIFIED/u); expect(launch).toHaveBeenCalledOnce();
  });
});
