/* global process, __filename, setTimeout, clearTimeout */
'use strict';
// Run only as: candidate Electron + ELECTRON_RUN_AS_NODE=1 + this script.
// No Electron app API, app.asar, AppController, profile, or credential is loaded.
const { realpathSync } = require('node:fs');
const id = process.argv[2];
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id ?? '')) throw Error('Exact synthetic timer UUID required');
if (process.env.ELECTRON_RUN_AS_NODE !== '1' || !process.versions.electron) throw Error('Candidate Electron RUN_AS_NODE required');
const addonPath = realpathSync(process.argv[3]);
const addon = require(addonPath);
const allowed = new Set([realpathSync(__filename), addonPath]);
const loaded = Object.keys(require.cache).map(file => realpathSync(file));
if (loaded.some(file => !allowed.has(file))) throw Error('Unexpected application or preload module loaded');
const startedAt = new Date().toISOString();
const guard = setTimeout(() => { process.stderr.write('Read-only notification observer timed out\n'); process.exit(2); }, 12000);
addon.read(id, json => {
  clearTimeout(guard);
  const result = JSON.parse(json);
  result.observedAt = new Date().toISOString();
  result.process = { pid: process.pid, executable: process.execPath, runAsNode: true, loadedApplicationCode: false,
    mainIsObserver: require.main.filename === __filename, loadedNonBuiltinModuleCount: loaded.length, startedAt };
  process.stdout.write(JSON.stringify(result) + '\n');
});
