import { copyFile, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(project);
const buildPath = resolve(process.argv[2]);
const target = join(dirname(buildPath), 'licenses');
const lock = JSON.parse(await readFile(join(project, 'package-lock.json'), 'utf8')).packages;
const keys = new Set();
const bundles = join(buildPath, '.webpack');
const markers = (await readdir(bundles, { recursive: true })).filter(name => name.endsWith('.deskpet-packages.json'));
if (!markers.length) throw new Error('Webpack did not report the packages in the application bundles.');
for (const name of markers) {
  const path = join(bundles, name);
  for (const key of JSON.parse(await readFile(path, 'utf8'))) keys.add(key);
}

await mkdir(join(target, 'ThirdParty'), { recursive: true });
for (const file of ['LICENSE', 'ASSET_LICENSE.md', 'ASSETS_AND_MODELS.md', 'THIRD_PARTY_NOTICES.md', 'ThirdParty/AIRI_NOTICE.md', 'ThirdParty/AIRI_LICENSE.txt']) {
  await copyFile(join(repo, file), join(target, file));
}
await copyFile(join(project, 'resources/licenses/README.md'), join(target, 'README.md'));
const mod = join(target, 'minecraft-mod');
await mkdir(mod, { recursive: true });
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'build.gradle', 'settings.gradle', 'gradle.properties', 'gradlew', 'gradlew.bat', 'gradle/verification-metadata.xml', 'gradle/wrapper/gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.properties', 'src/main', 'scripts/generate-house-structures.py']) {
  await cp(join(repo, 'minecraft-mod', file), join(mod, file), { recursive: true });
}

const notices = [];
for (const key of [...keys].sort()) {
  if (!/^node_modules\/(?:[\w@.-]+\/)*[\w.-]+$/u.test(key) || key.split('/').includes('..') || !Object.hasOwn(lock, key)) {
    throw new Error('Bundled dependency is missing from the lockfile: ' + key);
  }
  const dir = join(project, key);
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  if (pkg.version !== lock[key].version) throw new Error('Unexpected installed version for ' + key);
  const licenseName = /^(?:licen[cs]es?|notices?|copying|copyright|third[-_. ]party[-_. ](?:licen[cs]es?|notices?))(?:$|[. _-])/iu;
  const files = (await readdir(dir, { withFileTypes: true })).filter(file => file.isFile() && licenseName.test(file.name)).map(file => file.name).sort();
  notices.push('\n===== ' + key + ' @ ' + pkg.version + ' =====\n' + pkg.name + ' (' + (lock[key].license ?? pkg.license ?? 'see notices') + ')\n');
  if (files.length) {
    for (const name of files) notices.push(name + '\n' + await readFile(join(dir, name), 'utf8'));
  } else if (pkg.name === 'isarray' && pkg.version === '1.0.0') {
    const readme = await readFile(join(dir, 'README.md'), 'utf8');
    const section = readme.match(/^## License\s*\n([\s\S]+)$/mu);
    if (!section) throw new Error('Missing isarray license in README.md');
    notices.push(section[1].trim());
  } else if (pkg.name === 'js-tiktoken' && pkg.version === '1.0.21') {
    // npm omits LICENSE. This is the upstream file from the published npm gitHead.
    notices.push('https://github.com/dqbd/tiktoken/blob/4c8b748e07992c00386f3180af5c574b27b65139/LICENSE\n' +
      await readFile(join(project, 'resources/licenses/js-tiktoken-1.0.21.txt'), 'utf8'));
  } else {
    throw new Error('Missing license text for ' + pkg.name + ' ' + pkg.version);
  }
}
await writeFile(join(target, 'webpack-dependencies.txt'), notices.join('\n') + '\n');
process.stdout.write('Packaged license notices for ' + keys.size + ' bundled JS packages and Minecraft corresponding source.\n');
