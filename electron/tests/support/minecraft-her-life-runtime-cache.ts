import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import serverArtifacts from '../../../minecraft-mod/scripts/server-artifacts.json';

const outputRoot = '/private/tmp/deskpet/output';
const defaultServer = join(outputRoot, 'mc-life-20261209/runs/r24-seed22/server');
const javaSource = join(outputRoot, 'codex-mc-m5-20261120/evidence/runtime');
const mapSource = join(outputRoot, 'codex-mc-god-world-20261208/map-dependencies');

export type HerLifeRuntimeCacheSources = Partial<Record<string, string>>;
interface Pin { relativePath: string; source: string; sha256: string; size?: number; sha1?: string }
interface VerifiedArtifact extends Pin { target: string; size: number }

function contained(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function match(source: string, pattern: RegExp, name: string): string {
  const value = pattern.exec(source)?.[1];
  if (value === undefined) throw Error('Cannot read current product runtime pin: ' + name);
  return value;
}

/**
 * Diagnostic warm cache only. This never copies a world, settings, identity,
 * EULA, keys, logs or memory. A cache-assisted run cannot pass cold provisioning.
 * Relative source-map keys are paths below profile/minecraft-dedicated.
 */
export async function seedHerLifeRuntimeCache(profile: string, evidencePath: string, sources: HerLifeRuntimeCacheSources = {}) {
  const allowedRoot = await realpath(outputRoot);
  const parent = await realpath(dirname(profile));
  if (!isAbsolute(profile) || basename(profile) !== 'profile' || resolve(profile) !== join(parent, 'profile') || !contained(allowedRoot, parent)) {
    throw Error('Runtime cache target must be an unlinked isolated output profile.');
  }
  const markerPath = join(parent, 'isolated-candidate.json');
  const markerInfo = await lstat(markerPath);
  if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4096) throw Error('Invalid isolated candidate marker.');
  const marker: unknown = JSON.parse(await readFile(markerPath, 'utf8'));
  if (!marker || typeof marker !== 'object' || !('version' in marker) || marker.version !== 1
      || !('purpose' in marker) || marker.purpose !== 'deskpet-isolated-candidate') throw Error('Invalid isolated candidate marker.');
  const profileInfo = await lstat(profile).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (profileInfo && (!profileInfo.isDirectory() || profileInfo.isSymbolicLink() || (await readdir(profile)).length !== 0)) {
    throw Error('Cache seeding requires a fresh empty profile before Electron launches.');
  }
  const evidenceParent = await realpath(dirname(evidencePath));
  if (!contained(allowedRoot, evidenceParent) || resolve(evidencePath) !== join(evidenceParent, basename(evidencePath))) {
    throw Error('Cache evidence must stay under the output directory.');
  }

  // Java's platform-specific pins and Mojang's size are private in product code;
  // read the current source rather than silently letting duplicate pins drift.
  const productPinsPath = resolve(__dirname, '../../src/main/minecraft/dedicated-artifacts.ts');
  const productPins = await readFile(productPinsPath, 'utf8');
  const java = /'darwin-arm64': \['([^']+)', '([^']+)', '([^']+)', (\d+), '([a-f0-9]{64})'\]/u.exec(productPins);
  if (!java || process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('This cache map is pinned for darwin-arm64 only.');
  const javaFile = `OpenJDK21U-jre_${java[2]}_hotspot_${java[1]!.replace('+', '_')}.${java[3]}`;
  const mapPins = match(productPins, /DEDICATED_MAP_ARTIFACT = Object\.freeze\(\{([\s\S]*?)\}\)/u, 'map artifact');
  const mapFile = match(mapPins, /file: '([^']+)'/u, 'map file');
  const mapSize = Number(match(mapPins, /size: ([\d_]+)/u, 'map size').replaceAll('_', ''));
  const mapHash = match(mapPins, /sha256: '([a-f0-9]{64})'/u, 'map SHA256');
  const serverSize = Number(match(productPins, /MOJANG_SERVER_BYTES = ([\d_]+)/u, 'server size').replaceAll('_', ''));
  const serverSHA1 = match(productPins, /MOJANG_SERVER_SHA1 = '([a-f0-9]{40})'/u, 'server SHA1');
  const pins: Pin[] = serverArtifacts.map(artifact => ({ relativePath: 'server/' + artifact.path,
    source: join(defaultServer, artifact.path), sha256: artifact.sha256,
    ...(artifact.path === 'server.jar' ? { size: serverSize, sha1: serverSHA1 } : {}),
  }));
  pins.push({ relativePath: 'downloads/' + javaFile, source: join(javaSource, javaFile), sha256: java[5]!, size: Number(java[4]) });
  pins.push({ relativePath: 'server/mods/' + mapFile, source: join(mapSource, mapFile), sha256: mapHash, size: mapSize });
  if (Object.keys(sources).some(key => !pins.some(pin => pin.relativePath === key))) throw Error('Unrecognized runtime cache source-map key.');

  const verified: VerifiedArtifact[] = [];
  for (const pin of pins) {
    const source = await realpath(sources[pin.relativePath] ?? pin.source);
    if (!contained(allowedRoot, source) || !(await lstat(source)).isFile()) throw Error('Runtime cache sources must be files below output.');
    const bytes = await readFile(source);
    if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256 || (pin.size !== undefined && bytes.length !== pin.size)
        || (pin.sha1 !== undefined && createHash('sha1').update(bytes).digest('hex') !== pin.sha1)) {
      throw Error('Runtime cache checksum or size mismatch: ' + pin.relativePath);
    }
    verified.push({ ...pin, source, target: join(profile, 'minecraft-dedicated', pin.relativePath), size: bytes.length });
  }
  // Verify every source before writing the first target. Exclusive copies keep
  // an accidental second call from replacing any existing runtime artifact.
  for (const artifact of verified) {
    await mkdir(dirname(artifact.target), { recursive: true, mode: 0o700 });
    await copyFile(artifact.source, artifact.target, constants.COPYFILE_EXCL);
    await chmod(artifact.target, 0o600);
    const copied = await readFile(artifact.target);
    if (copied.length !== artifact.size || createHash('sha256').update(copied).digest('hex') !== artifact.sha256) {
      throw Error('Runtime cache changed while copying: ' + artifact.relativePath);
    }
  }
  const result = { kind: 'warm-cache-diagnostic', coldSetupPass: false, at: new Date().toISOString(), profile,
    pinsReadFrom: productPinsPath, artifacts: verified };
  await writeFile(evidencePath, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}
