/* global process */
import { URL } from 'node:url';
import { extractFile, listPackage } from '@electron/asar';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';

const forbidden = (path) => {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  return normalized.endsWith('/live2dcubismcore.min.js')
    || normalized.endsWith('.moc3')
    || normalized.endsWith('.model3.json')
    || normalized.endsWith('.zip')
    || normalized.includes('/managed/core/')
    || normalized.includes('/managed/models/');
};

const isForgeZipArtifact = (path) => {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  return normalized.includes('/out/make/zip/') && normalized.endsWith('.zip');
};

const archives = [];
const externalFiles = [];
const walk = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (extname(entry.name).toLowerCase() === '.asar') archives.push(path);
    else externalFiles.push(path);
  }
};

const checkLicenses = async (archive, paths) => {
  const resources = dirname(archive);
  const required = [
    'licenses/README.md', 'licenses/LICENSE', 'licenses/ASSET_LICENSE.md', 'licenses/ASSETS_AND_MODELS.md',
    'licenses/THIRD_PARTY_NOTICES.md', 'licenses/ThirdParty/AIRI_LICENSE.txt', 'licenses/ThirdParty/AIRI_NOTICE.md',
    'licenses/minecraft-mod/LICENSE', 'licenses/minecraft-mod/THIRD_PARTY_NOTICES.md', 'licenses/minecraft-mod/build.gradle',
    'licenses/minecraft-mod/gradlew', 'licenses/minecraft-mod/gradlew.bat', 'licenses/minecraft-mod/gradle/wrapper/gradle-wrapper.jar',
    'licenses/minecraft-mod/src/main/resources/fabric.mod.json', 'minecraft-companion-runtime/LICENSE',
    'minecraft-companion-runtime/COMPANION_SOURCE.json', 'minecraft-companion-runtime/index.js', 'minecraft-companion-runtime/package-lock.json',
  ];
  for (const file of required) {
    if (!(await stat(join(resources, file))).size) throw new Error('Missing packaged source or notice: ' + file);
  }
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8')).packages;
  const notices = await readFile(join(resources, 'licenses/webpack-dependencies.txt'), 'utf8');
  const markers = paths.filter(path => path.endsWith('.deskpet-packages.json'));
  if (!markers.length) throw new Error('The application contains no bundled dependency inventory.');
  const keys = new Set(markers.flatMap(path => JSON.parse(extractFile(archive, path.replace(/^[/\\]+/u, '')).toString('utf8'))));
  for (const key of keys) {
    if (!Object.hasOwn(lock, key) || !notices.includes('===== ' + key + ' @ ' + lock[key].version + ' =====')) {
      throw new Error('Missing packaged dependency notice: ' + key);
    }
  }
};

const arguments_ = process.argv.slice(2);
if (arguments_.length > 1) throw new Error('Usage: audit-package.mjs [package-output-directory]');
await walk(resolve(arguments_[0] ?? join(process.cwd(), 'out')));
// The macOS deliverable is itself a ZIP. Its source application tree and ASAR
// are both scanned below; only that known Forge container is exempted.
const violations = externalFiles.filter((path) => forbidden(path) && !isForgeZipArtifact(path));
for (const archive of archives) {
  const paths = listPackage(archive, { isPack: false });
  if (basename(archive) === 'app.asar' && basename(dirname(archive)).toLowerCase() === 'resources') {
    await checkLicenses(archive, paths);
  }
  for (const path of paths) {
    if (forbidden(path)) violations.push(`${archive}:${path}`);
  }
}
if (archives.length === 0) throw new Error('No packaged ASAR archive was found.');
if (violations.length > 0) throw new Error(`Packaged output contains prohibited Core/model/archive content:\n${violations.join('\n')}`);
process.stdout.write(`Package audit passed: ${archives.length} ASAR archive(s), licenses and corresponding source verified; no Cubism Core, model, or model ZIP.\n`);
