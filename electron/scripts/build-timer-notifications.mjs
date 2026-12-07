/* global process */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

if (process.platform === 'darwin') {
  const arch = process.argv[2] ?? process.arch;
  const targets = { arm64: ['arm64'], x64: ['x86_64'], universal: ['x86_64', 'arm64'] }[arch];
  if (!targets) throw Error('Unsupported macOS timer architecture.');
  const include = [resolve(dirname(realpathSync(process.execPath)), '../include/node'), '/opt/homebrew/include/node', '/usr/local/include/node']
    .find(path => existsSync(join(path, 'node_api.h')));
  if (!include) throw Error('The macOS timer build needs the Node.js distribution headers.');
  mkdirSync('migration/bin', { recursive: true });
  execFileSync('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-Os', '-bundle', '-undefined', 'dynamic_lookup',
    ...targets.flatMap(architecture => ['-arch', architecture]), '-mmacosx-version-min=12.0', '-I', include,
    '-framework', 'Foundation', '-framework', 'UserNotifications', 'native/timer-notifications.mm',
    '-o', 'migration/bin/deskpet-timer.node'], { stdio: 'inherit' });
}
