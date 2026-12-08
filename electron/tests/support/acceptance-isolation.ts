import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { extractFile } from '@electron/asar';

export const VALIDATION_BUNDLE_ID = 'com.deskpet.companion.electron.validation';
const markerName = 'isolated-candidate.json';
const roots = new Map<string, string>();
const unavailable = (code: string): never => { throw new Error(`UNVERIFIED: ${code}. Do not stop/restart daily apps/services; run only in an independent test session/host.`); };
const hash = (value: Buffer): string => createHash('sha256').update(value).digest('hex');
const installedPath = (value: string): boolean => value.split(sep).includes('Applications');
export type AcceptanceCommandRunner = (command: string, args: string[]) => string;
const runCommand: AcceptanceCommandRunner = (command, args) => execFileSync(command, args, { encoding: 'utf8', timeout: 5000 });

export interface AcceptanceCandidate { executable: string; bundle: string; asar: string; sha256: string; bundleIdentifier: string; artifactMode: 'validation-candidate' }
export interface ProcessSample { at: string; candidateExecutable: string; candidateBundle: string; processes: Array<{ pid: number; bundle: string }> }
export interface OwnedRuntimeObservation { isPackaged: boolean; appPath: string; executablePath: string; dataDirectory: string; argv: string[] }

export function assertValidationArtifactIdentity(metadata: { artifactMode: unknown; bundleIdentifier: unknown; executablePath?: string }): void {
  if (metadata.artifactMode !== 'validation-candidate' || metadata.bundleIdentifier !== VALIDATION_BUNDLE_ID) unavailable('validation artifact and dedicated bundle identity required');
  if (metadata.executablePath && installedPath(metadata.executablePath)) unavailable('installed application paths are forbidden');
}

// Pure path validation is shared by preflight and archive validation. No filesystem
// read is needed before the first process query, even for a custom executable name.
const candidateProcessBundle = (executablePath: string): string => {
  if (typeof executablePath !== 'string' || !isAbsolute(executablePath) || resolve(executablePath) !== executablePath
    || installedPath(executablePath) || Array.from(executablePath).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) unavailable('invalid candidate process path');
  const bundle = resolve(dirname(executablePath), '../..');
  if (dirname(executablePath) !== join(bundle, 'Contents/MacOS') || !bundle.endsWith('.app')) unavailable('invalid candidate layout');
  return bundle;
};

export async function prepareValidationCandidate(executablePath: string, expectedAsarSHA256: string, run: AcceptanceCommandRunner = runCommand): Promise<AcceptanceCandidate> {
  const bundle = candidateProcessBundle(executablePath);
  if (!/^[a-f0-9]{64}$/u.test(expectedAsarSHA256)) unavailable('invalid candidate path or ASAR identity');
  try {
    const executable = await realpath(executablePath);
    if (executable !== executablePath || !(await lstat(executablePath)).isFile()) unavailable('linked candidate path');
    const asar = join(bundle, 'Contents/Resources/app.asar');
    if ((await lstat(asar)).isSymbolicLink() || await realpath(asar) !== asar) unavailable('linked candidate archive');
    const sha256 = hash(await readFile(asar));
    if (sha256 !== expectedAsarSHA256) unavailable('candidate archive identity mismatch');
    const metadata = JSON.parse(extractFile(asar, 'package.json').toString('utf8')) as { deskpetBuild?: { version?: unknown; mode?: unknown } };
    if (metadata.deskpetBuild?.version !== 1) unavailable('missing artifact metadata');
    const infoPath = join(bundle, 'Contents/Info.plist');
    if ((await lstat(infoPath)).isSymbolicLink() || await realpath(infoPath) !== infoPath) unavailable('linked bundle metadata');
    const bundleIdentifier = run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPath]).trim();
    assertValidationArtifactIdentity({ artifactMode: metadata.deskpetBuild?.mode, bundleIdentifier, executablePath: executable });
    return { executable, bundle, asar, sha256, bundleIdentifier, artifactMode: 'validation-candidate' };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('UNVERIFIED:')) throw error;
    return unavailable('candidate metadata unavailable');
  }
}

export async function createSyntheticAcceptanceRoot(prefix = 'fixture'): Promise<{ root: string; profile: string; args: string[] }> {
  if (!/^[a-z0-9-]{1,50}$/u.test(prefix)) unavailable('invalid synthetic root prefix');
  const base = await realpath(tmpdir());
  if (base === homedir() || base.startsWith(homedir() + sep) || /DeskPet/i.test(base)) unavailable('personal temporary root forbidden');
  const root = await mkdtemp(join(base, `deskpet-acceptance-${prefix}-`));
  const nonce = randomUUID();
  await writeFile(join(root, markerName), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate', acceptanceNonce: nonce }), { flag: 'wx', mode: 0o600 });
  roots.set(root, nonce);
  return { root, profile: join(root, 'profile'), args: [`--deskpet-isolated-profile=${root}`, '--use-mock-keychain'] };
}

export async function assertSyntheticAcceptanceRoot(root: string, expectedRoot = root): Promise<void> {
  // Reject an unrelated/personal path before reading it, including its marker.
  if (root !== expectedRoot || !roots.has(root) || !isAbsolute(root) || !basename(root).startsWith('deskpet-acceptance-')) unavailable('unregistered or unexpected synthetic root');
  try {
    const info = await lstat(root), marker = join(root, markerName), markerInfo = await lstat(marker);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== root || !markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4096) unavailable('linked or invalid synthetic root');
    const value = JSON.parse(await readFile(marker, 'utf8')) as { version?: unknown; purpose?: unknown; acceptanceNonce?: unknown };
    if (value.version !== 1 || value.purpose !== 'deskpet-isolated-candidate' || value.acceptanceNonce !== roots.get(root)) unavailable('missing or invalid synthetic marker');
    for (const name of ['app-data', 'profile', 'cache', 'crash-dumps', 'logs']) {
      try {
        const child = join(root, name), details = await lstat(child);
        if (!details.isDirectory() || details.isSymbolicLink() || await realpath(child) !== child) unavailable('linked synthetic child');
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('UNVERIFIED:')) throw error;
    unavailable('synthetic root unavailable');
  }
}

export function sampleDeskPetProcesses(candidateExecutable: string, run: AcceptanceCommandRunner = runCommand): ProcessSample {
  const candidateBundle = candidateProcessBundle(candidateExecutable);
  let output: string;
  try { output = run('/bin/ps', ['-axww', '-o', 'pid=,comm=']); }
  catch { return unavailable('process query failed'); }
  if (!output.trim()) unavailable('empty process query');
  const processes: ProcessSample['processes'] = [];
  for (const line of output.split('\n').filter(line => line.trim())) {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
    if (!match) unavailable('unparseable process query');
    const executable = match![2]!;
    const knownDeskPet = /(?:^|\/)(?:deskpet-electron|DeskPet)$/iu.test(executable) || /\/DeskPet[^/]*\.app\/Contents\//iu.test(executable);
    const selectedCandidate = executable === candidateExecutable || executable.startsWith(candidateBundle + '/Contents/');
    // comm cannot attribute a generic Electron runtime to a project. Treat all of
    // them as unavailable rather than assuming a development DeskPet is unrelated.
    const genericElectron = /(?:^|\/)Electron(?: Helper(?: \([^/]+\))?)?$/iu.test(executable)
      || /\/Electron(?: Helper(?: \([^/]+\))?)?\.app\/Contents\//iu.test(executable);
    if (knownDeskPet || selectedCandidate || genericElectron) processes.push({ pid: Number(match![1]), bundle: executable });
  }
  return { at: new Date().toISOString(), candidateExecutable, candidateBundle, processes };
}

export function assertNoDeskPetProcesses(sample: ProcessSample): void {
  if (!sample || !Array.isArray(sample.processes) || !Number.isFinite(Date.parse(sample.at))) unavailable('process evidence unavailable');
  if (candidateProcessBundle(sample.candidateExecutable) !== sample.candidateBundle) unavailable('process candidate identity unavailable');
  if (sample.processes.length) unavailable('existing DeskPet or unattributed Electron process detected');
}

export async function assertOwnedRuntime(candidate: AcceptanceCandidate, root: string, observed: OwnedRuntimeObservation): Promise<void> {
  assertValidationArtifactIdentity({ artifactMode: candidate.artifactMode, bundleIdentifier: candidate.bundleIdentifier, executablePath: candidate.executable });
  await assertSyntheticAcceptanceRoot(root);
  const isolated = observed.argv.filter(arg => arg === '--deskpet-isolated-profile' || arg.startsWith('--deskpet-isolated-profile='));
  if (!observed.isPackaged || observed.appPath !== candidate.asar || observed.executablePath !== candidate.executable
    || observed.dataDirectory !== join(root, 'profile') || isolated.length !== 1 || isolated[0] !== `--deskpet-isolated-profile=${root}`
    || !observed.argv.includes('--use-mock-keychain') || observed.argv.some(arg => (arg.startsWith('--deskpet-') && !arg.startsWith('--deskpet-isolated-profile=')) || arg.startsWith('--user-data-dir') || arg.startsWith('--profile-directory'))) unavailable('owned isolated runtime mismatch');
}

export function createOwnedLifecycle<T extends { close(): Promise<void> }>(callbacks: {
  launch(): Promise<T>; validate(instance: T): Promise<void>; isExited(instance: T): Promise<boolean>;
}): { launch(): Promise<T>; close(): Promise<void>; current(): T | undefined } {
  let owned: T | undefined, opening = false;
  const close = async (): Promise<void> => {
    if (!owned) return;
    try { await owned.close(); if (!await callbacks.isExited(owned)) unavailable('owned child still running'); }
    catch { unavailable('owned child cleanup failed; reference retained'); }
    owned = undefined;
  };
  return { current: () => owned, close, launch: async () => {
    if (owned || opening) unavailable('previous owned child must exit before relaunch');
    opening = true;
    try { owned = await callbacks.launch(); await callbacks.validate(owned); return owned; }
    catch (error) { if (owned) await close(); throw error; }
    finally { opening = false; }
  } };
}
