/* global process, URL, Buffer, setTimeout */
// Runs as an expression at the original package's first paused JS entry. No business handlers are replaced.
((cfg) => {
  const load = process.getBuiltinModule('node:module').createRequire(process.execPath),
    fs = load('node:fs'),
    orig = load('original-fs'),
    path = load('node:path'),
    os = load('node:os'),
    cp = load('node:child_process'),
    { EventEmitter } = load('node:events'),
    { PassThrough } = load('node:stream'),
    electron = load('electron');
  const { app } = electron;
  const ipcChannels = new Set([
    'wechat-followup:get-settings',
    'wechat-followup:configure',
    'wechat-followup:list',
    'wechat-followup:act',
  ]);
  if (app.isReady()) throw Error('boundary too late');
  if (process.execPath !== cfg.exe || !process.argv.includes('--use-mock-keychain'))
    throw Error('wrong executable/keychain');
  const raw = {
      read: fs.readFileSync.bind(fs),
      write: fs.writeFileSync.bind(fs),
      exists: fs.existsSync.bind(fs),
      mkdir: fs.mkdirSync.bind(fs),
    },
    realNow = Date.now.bind(Date),
    audit = [],
    contains = (p, r) => p === r || p.startsWith(r + '/');
  const boundary = {
    audit,
    clockOffset: cfg.clockOffset,
    installedBeforeReady: !app.isReady(),
    installedBeforeMain: true,
    namespace: cfg.namespace,
    setClockOffset: (n) => {
      if (!Number.isSafeInteger(n) || n < 0 || n > 172800000) throw Error('clock');
      boundary.clockOffset = n;
    },
    proof: () => ({
      installedBeforeReady: boundary.installedBeforeReady,
      namespace: app.getName(),
      userData: app.getPath('userData'),
      appData: app.getPath('appData'),
      sessionData: app.getPath('sessionData'),
      logs: app.getPath('logs'),
      crashDumps: app.getPath('crashDumps'),
      home: os.homedir(),
      tmpdir: os.tmpdir(),
      argv: process.argv,
      clockOffset: boundary.clockOffset,
      audit,
    }),
  };
  globalThis.__gapBoundary = boundary;
  const record = (kind, detail) => audit.push({ at: realNow(), kind, detail });
  const handle = electron.ipcMain.handle.bind(electron.ipcMain),
    remove = electron.ipcMain.removeHandler.bind(electron.ipcMain);
  electron.ipcMain.handle = (channel, handler) => {
    if (ipcChannels.has(channel)) record('original-ipc-register', { channel });
    return handle(channel, handler);
  };
  electron.ipcMain.removeHandler = (channel) => {
    if (ipcChannels.has(channel)) record('ipc-removed', { channel });
    return remove(channel);
  };
  const safe = (value, write = false) => {
    if (typeof value === 'number' || value === undefined || value === null) return;
    let p =
      value instanceof URL
        ? load('node:url').fileURLToPath(value)
        : Buffer.isBuffer(value)
          ? value.toString()
          : String(value);
    if (!path.isAbsolute(p)) p = path.resolve(process.cwd(), p);
    p = path.resolve(p);
    const allowed = write
      ? contains(p, cfg.root) || contains(p, cfg.out)
      : !contains(p, cfg.realHome) || contains(p, cfg.app);
    if (!allowed) {
      record('denied-fs', { write, path: p });
      const e = Error('test boundary denied file access');
      e.code = 'EACCES';
      throw e;
    }
  };
  process.chdir(cfg.root);
  os.homedir = () => cfg.dirs.fakeHome;
  os.tmpdir = () => cfg.dirs.temp;
  os.userInfo = () => ({
    uid: process.getuid(),
    gid: process.getgid(),
    username: 'synthetic',
    homedir: cfg.dirs.fakeHome,
    shell: '/forbidden-shell',
  });
  const map = {
    home: cfg.dirs.fakeHome,
    appData: cfg.dirs.appData,
    userData: cfg.dirs.userData,
    sessionData: cfg.dirs.sessionData,
    logs: cfg.dirs.logs,
    crashDumps: cfg.dirs.crashDumps,
    temp: cfg.dirs.temp,
    desktop: path.join(cfg.root, 'desktop'),
    documents: path.join(cfg.root, 'documents'),
    downloads: path.join(cfg.root, 'downloads'),
    music: path.join(cfg.root, 'music'),
    pictures: path.join(cfg.root, 'pictures'),
    videos: path.join(cfg.root, 'videos'),
  };
  const setPath = app.setPath.bind(app),
    getPath = app.getPath.bind(app),
    setName = app.setName.bind(app),
    setLogs = app.setAppLogsPath.bind(app);
  for (const [key, p] of Object.entries(map)) {
    raw.mkdir(p, { recursive: true, mode: 0o700 });
    if (key === 'logs') setLogs(p);
    else setPath(key, p);
    if (getPath(key) !== p) throw Error('path not redirected ' + key);
  }
  app.setPath = (key, p) => {
    safe(p, true);
    record('app-setPath', { key, path: p });
    return setPath(key, p);
  };
  app.getPath = (key) => {
    const p = getPath(key);
    if (Object.hasOwn(map, key)) safe(p, true);
    return p;
  };
  app.setAppLogsPath = (p) => {
    safe(p, true);
    return setLogs(p);
  };
  app.setName = (name) => {
    record('app-setName', name);
    setName(cfg.namespace);
  };
  app.setName(cfg.namespace);
  const originalLock = app.requestSingleInstanceLock.bind(app);
  app.requestSingleInstanceLock = (...args) => {
    safe(app.getPath('userData'), true);
    const ok = originalLock(...args);
    record('single-instance-lock', { userData: app.getPath('userData'), ok });
    if (!ok) throw Error('isolated real lock failed');
    return ok;
  };
  const patched = new WeakSet();
  const patchFS = (obj) => {
    if (!obj || patched.has(obj)) return;
    patched.add(obj);
    const wrap = (name, checks) => {
      if (typeof obj[name] !== 'function') return;
      const fn = obj[name];
      obj[name] = function (...args) {
        checks(args);
        return fn.apply(this, args);
      };
    };
    for (const name of [
      'readFile',
      'readFileSync',
      'stat',
      'statSync',
      'lstat',
      'lstatSync',
      'realpath',
      'realpathSync',
      'access',
      'accessSync',
      'readdir',
      'readdirSync',
      'readlink',
      'readlinkSync',
      'watch',
      'watchFile',
    ])
      wrap(name, (a) => safe(a[0]));
    if (typeof obj.existsSync === 'function') {
      const fn = obj.existsSync;
      obj.existsSync = function (p) {
        try {
          safe(p);
        } catch {
          return false;
        }
        return fn.call(this, p);
      };
    }
    for (const name of ['open', 'openSync'])
      wrap(name, (a) => {
        const f = a[1],
          w =
            typeof f === 'number'
              ? !!(f & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT))
              : typeof f === 'string' && /[wa+]/.test(f);
        safe(a[0], w);
      });
    for (const name of [
      'writeFile',
      'writeFileSync',
      'appendFile',
      'appendFileSync',
      'mkdir',
      'mkdirSync',
      'mkdtemp',
      'mkdtempSync',
      'unlink',
      'unlinkSync',
      'rm',
      'rmSync',
      'rmdir',
      'rmdirSync',
      'chmod',
      'chmodSync',
      'chown',
      'chownSync',
      'utimes',
      'utimesSync',
      'truncate',
      'truncateSync',
    ])
      wrap(name, (a) => safe(a[0], true));
    for (const name of [
      'rename',
      'renameSync',
      'copyFile',
      'copyFileSync',
      'link',
      'linkSync',
      'symlink',
      'symlinkSync',
    ])
      wrap(name, (a) => {
        safe(a[0], name.startsWith('rename'));
        safe(a[1], true);
      });
  };
  patchFS(fs);
  patchFS(orig);
  patchFS(fs.promises);
  patchFS(orig.promises);
  const forbidden = (name) => () => {
    record('denied-native', name);
    throw Error('test boundary blocked ' + name);
  };
  app.getLoginItemSettings = () => ({ openAtLogin: false, status: 'not-registered' });
  app.setLoginItemSettings = forbidden('setLoginItemSettings');
  app.relaunch = forbidden('relaunch');
  for (const method of [
    'openExternal',
    'openPath',
    'trashItem',
    'showItemInFolder',
    'beep',
    'writeShortcutLink',
  ])
    if (typeof electron.shell[method] === 'function')
      electron.shell[method] = forbidden('shell.' + method);
  electron.globalShortcut.register = () => {
    record('denied-native', 'globalShortcut.register');
    return false;
  };
  electron.globalShortcut.registerAll = forbidden('globalShortcut.registerAll');
  const utilityFork = electron.utilityProcess.fork.bind(electron.utilityProcess);
  electron.utilityProcess.fork = (modulePath, args, options) => {
    if (
      modulePath !== path.join(cfg.app, 'Contents/Resources/app.asar/.webpack/main/utility.js') ||
      args.length !== 0 ||
      options.cwd !== cfg.dirs.temp
    )
      return forbidden('utilityProcess.fork')();
    record('package-provider-fork', { modulePath, cwd: options.cwd });
    return utilityFork(modulePath, args, {
      ...options,
      env: {
        ...Object.fromEntries(
          ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']
            .filter((key) => options.env[key] !== undefined)
            .map((key) => [key, options.env[key]]),
        ),
        TMPDIR: cfg.dirs.temp,
        MAC_CHROMIUM_TMPDIR: cfg.dirs.temp,
      },
    });
  };
  electron.Notification.prototype.show = function () {
    record('denied-native', 'Notification.show');
  };
  electron.dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  electron.dialog.showErrorBox = (title, message) => record('dialog-error', { title, message });
  if (electron.systemPreferences) {
    electron.systemPreferences.askForMediaAccess = async () => false;
    electron.systemPreferences.getMediaAccessStatus = () => 'denied';
  }
  const allowedFileURL = (url) => {
    try {
      const u = new URL(typeof url === 'string' ? url : url.url);
      if (u.protocol !== 'file:') return false;
      const p = path.resolve(load('node:url').fileURLToPath(u));
      safe(p);
      return contains(p, cfg.app) || contains(p, cfg.root);
    } catch {
      return false;
    }
  };
  const netFetch = electron.net.fetch.bind(electron.net);
  electron.net.fetch = (url, ...rest) =>
    allowedFileURL(url)
      ? netFetch(url, ...rest)
      : Promise.reject(Error('test boundary blocked net.fetch')); // Keep original net.request: the package protocol uses it for file resources; Seatbelt limits sockets.
  const fetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (url, options) => {
    const u = new URL(typeof url === 'string' ? url : url.url);
    if (u.origin !== cfg.modelOrigin) throw Error('test boundary blocked fetch');
    record('synthetic-model', { url: u.href });
    return fetch(url, options);
  };
  for (const mod of ['node:http', 'node:https']) {
    const m = load(mod);
    m.request = forbidden(mod + '.request');
    m.get = forbidden(mod + '.get');
  }
  for (const [mod, names] of [
    ['node:net', ['connect', 'createConnection']],
    ['node:tls', ['connect']],
    ['node:dgram', ['createSocket']],
  ])
    for (const name of names) load(mod)[name] = forbidden(mod + '.' + name);
  app.on('session-created', (s) =>
    s.webRequest.onBeforeRequest((details, callback) =>
      callback({
        cancel: !['deskpet:', 'file:', 'data:', 'blob:', 'devtools:', 'chrome-devtools:'].includes(
          new URL(details.url).protocol,
        ),
      }),
    ),
  );
  const fixture = () => JSON.parse(raw.read(path.join(cfg.root, 'fixture.json'), 'utf8'));
  let sequence = 0;
  const worker = async (command, payload) => {
    const f = fixture();
    record('synthetic-worker', { command });
    switch (command) {
      case 'channel-status':
        return {
          configured: true,
          groupName: null,
          state: 'running',
          stale: false,
          paused: false,
          privateStatus: 'ready',
          groupStatus: null,
          pending: 0,
          uncertain: 0,
          groupPolicy: { mode: 'mentions', sender: null },
          groups: [],
          groupBindingSupported: true,
          reply: { model: 'fixture', split: false, stickers: false },
        };
      case 'cloud-bindings':
        return { private: f.binding };
      case 'digest-group-list':
        return { groups: [{ id: f.groupId, title: f.groupTitle }] };
      case 'followup-group-select':
        if (payload.binding !== f.binding || payload.ids.some((id) => id !== f.groupId))
          throw Error('wrong group selection');
        return { ok: true };
      case 'followup-group-read':
        if (payload.binding !== f.binding || payload.id !== f.groupId)
          throw Error('wrong synthetic read');
        return {
          rows: f.rows.filter((r) => r.at >= payload.since && r.at < payload.until),
          truncated: false,
        };
      case 'transcript-read':
        return { version: 1, entries: [], more: false };
      case 'transcript-ack':
        return { ok: true };
      case 'reply-models':
        return ['fixture'];
      case 'owner-deliver': {
        if (payload.binding !== f.binding || payload.recordTranscript !== false)
          throw Error('forbidden send envelope');
        const id = String(process.pid) + '-' + String(++sequence),
          req = path.join(cfg.root, 'sink-requests', id + '.json'),
          answer = path.join(cfg.root, 'sink-responses', id + '.json');
        raw.write(req, JSON.stringify(payload), { mode: 0o600 });
        for (let i = 0; i < 500; i++) {
          if (raw.exists(answer)) return JSON.parse(raw.read(answer, 'utf8'));
          await new Promise((r) => setTimeout(r, 20));
        }
        throw Error('sink timeout');
      }
      default:
        throw Error('synthetic worker rejected ' + command);
    }
  };
  cp.spawn = function (command, args) {
    if (
      command !== '/opt/homebrew/bin/python3' ||
      !Array.isArray(args) ||
      args[0] !== '-B' ||
      args[1] !== path.join(process.resourcesPath, 'wechat-runtime', 'wechat_listener.py')
    )
      return forbidden('spawn:' + path.basename(String(command)))();
    const find = (flag) => args[args.indexOf(flag) + 1];
    if (
      find('--config') !== path.join(cfg.dirs.wechatRoot, 'targets.json') ||
      find('--state') !== path.join(cfg.dirs.wechatRoot, 'listener.db') ||
      find('--runtime') !== path.join(cfg.dirs.wechatRoot, 'listener')
    )
      throw Error('non-synthetic worker paths');
    const action = args[args.indexOf('--runtime') + 2];
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {
      child.emit('close', 1);
      return true;
    };
    let input = '';
    child.stdin.on('data', (b) => (input += b));
    child.stdin.on('finish', () =>
      Promise.resolve()
        .then(() => worker(action, input ? JSON.parse(input) : undefined))
        .then(
          (value) => {
            child.stdout.end(JSON.stringify(value));
            child.emit('close', 0);
          },
          (error) => {
            record('worker-rejected', { action, error: String(error) });
            child.stdout.end(JSON.stringify({ error: 'unavailable' }));
            child.emit('close', 1);
          },
        ),
    );
    return child;
  };
  for (const method of ['spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'])
    cp[method] = forbidden('child_process.' + method);
  Date.now = () => realNow() + boundary.clockOffset;
  load('node:module').syncBuiltinESMExports();
  for (const p of Object.values(map)) safe(p, true);
  if (os.homedir() !== cfg.dirs.fakeHome) throw Error('home not redirected');
  if (app.isReady()) throw Error('became ready before boundary installed');
  record('boundary-ready', {
    ready: app.isReady(),
    userData: app.getPath('userData'),
    appData: app.getPath('appData'),
    home: os.homedir(),
    namespace: app.getName(),
  });
  raw.write(
    path.join(cfg.out, 'early-boundary-proof.json'),
    JSON.stringify(boundary.proof(), null, 2),
  );
  app.on('will-quit', () => {
    try {
      raw.write(
        path.join(cfg.out, 'boundary-final.json'),
        JSON.stringify(boundary.proof(), null, 2),
      );
    } catch {
      /* Evidence is best effort during native teardown. */
    }
  });
  return boundary.proof();
})
