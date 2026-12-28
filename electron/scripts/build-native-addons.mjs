/* global process */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

if (process.platform === 'darwin') {
  const arch = process.argv[2] ?? process.arch;
  const targets = { arm64: ['arm64'], x64: ['x86_64'], universal: ['x86_64', 'arm64'] }[arch];
  if (!targets) throw Error('Unsupported macOS add-on architecture.');
  const include = [resolve(dirname(realpathSync(process.execPath)), '../include/node'), '/opt/homebrew/include/node', '/usr/local/include/node']
    .find(path => existsSync(join(path, 'node_api.h')));
  if (!include) throw Error('The macOS add-on build needs the Node.js distribution headers.');
  mkdirSync('migration/bin', { recursive: true });
  const addons = [
    { source: 'native/timer-notifications.mm', output: 'deskpet-timer.node', frameworks: ['UserNotifications'] },
    { source: 'native/calendar.mm', output: 'deskpet-calendar.node', frameworks: ['EventKit'] },
  ];
  for (const { source, output, frameworks } of addons) {
    execFileSync('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-Os', '-bundle', '-undefined', 'dynamic_lookup',
      ...targets.flatMap(architecture => ['-arch', architecture]), '-mmacosx-version-min=12.0', '-I', include,
      ...['Foundation', ...frameworks].flatMap(name => ['-framework', name]), source,
      '-o', join('migration/bin', output)], { stdio: 'inherit' });
  }
}
