/* global process, console */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw Error('The read-only observer requires macOS.');
const args = process.argv.slice(2);
const output = args[args.indexOf('--output') + 1];
if (!args.includes('--output') || !output || !isAbsolute(output) || !output.endsWith('.node')) throw Error('Pass --output /absolute/disposable/path/read-system-timer.node');
if (/\.app(?:\/|$)/u.test(output)) throw Error('Build the observer outside application bundles.');
const arch = args.includes('--arch') ? args[args.indexOf('--arch') + 1] : process.arch;
const target = { arm64: 'arm64', x64: 'x86_64' }[arch];
if (!target) throw Error('Use --arch arm64 or --arch x64.');
const headers = [resolve(dirname(realpathSync(process.execPath)), '../include/node'), '/opt/homebrew/include/node', '/usr/local/include/node']
  .find(directory => existsSync(join(directory, 'node_api.h')));
if (!headers) throw Error('Node.js distribution headers are required.');
const source = join(dirname(fileURLToPath(import.meta.url)), 'read-system-timer.mm');
mkdirSync(dirname(output), { recursive: true });
execFileSync('/usr/bin/xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-Os', '-bundle', '-undefined', 'dynamic_lookup',
  '-arch', target, '-mmacosx-version-min=12.0', '-I', headers, '-framework', 'Foundation', '-framework', 'UserNotifications', source, '-o', output], { stdio: 'inherit' });
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
writeFileSync(output + '.json', JSON.stringify({ source, output, arch, sourceSHA256: sha256(source), addonSHA256: sha256(output), readOnly: true }, null, 2) + '\n');
console.log(JSON.stringify({ observer: output, addonSHA256: sha256(output), readOnly: true }));
