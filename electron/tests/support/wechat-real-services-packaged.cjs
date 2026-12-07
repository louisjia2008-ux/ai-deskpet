/* global process, __dirname, Buffer, window, setTimeout, setInterval, clearInterval, clearTimeout */
'use strict';
// Black-box daily package acceptance. Only environment and physical transports are injected.
// The original bootstrap, WeChat IPC handlers, follow-up service and TaskService stay intact.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { chromium, expect } = require('@playwright/test');
const WS = require('ws');
const asar = require('@electron/asar');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const contains = (file, root) => file === root || file.startsWith(root + path.sep);
const channels = [
  'wechat-followup:get-settings',
  'wechat-followup:configure',
  'wechat-followup:list',
  'wechat-followup:act',
];
const privateJSON = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const port = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const value = server.address().port;
      server.close(() => resolve(value));
    });
  });
function nextSyntheticEvening(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (key) => Number(parts.find((part) => part.type === key).value);
  let value = Date.UTC(get('year'), get('month') - 1, get('day'), 10);
  if (value <= now + 10 * 60_000) value += 86_400_000;
  return value;
}
function dueTomorrow(at) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (key) => Number(parts.find((part) => part.type === key).value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day') + 1, 7)).toISOString();
}
async function runWechatRealServicesAcceptance(options) {
  assert.equal(process.platform, 'darwin', 'The kernel boundary requires macOS Seatbelt');
  assert.match(options.expectedSHA256, /^[a-f0-9]{64}$/u);
  const executable = fs.realpathSync(options.executable);
  const app = path.resolve(path.dirname(executable), '../..');
  const archive = path.join(app, 'Contents/Resources/app.asar');
  assert.equal(
    hash(archive),
    options.expectedSHA256,
    'Exact candidate ASAR must match before any launch',
  );
  assert(
    !contains(app, os.homedir()),
    'Use a workspace candidate, never the installed personal app',
  );
  const packageData = JSON.parse(asar.extractFile(archive, 'package.json'));
  assert.equal(
    packageData.deskpetBuild?.mode,
    'daily',
    'Original normal bootstrap requires a daily artifact',
  );
  const base = path.resolve(options.evidenceDirectory);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  assert(!contains(base, os.homedir()), 'Evidence must be outside protected personal home');
  const out = fs.mkdtempSync(path.join(base, 'run-'));
  const root = fs.mkdtempSync('/private/tmp/deskpet-wx-e2e-');
  fs.chmodSync(root, 0o700);
  const python = fs.realpathSync(
    options.python ||
      '/opt/homebrew/opt/python@3.14/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python',
  );
  for (const name of ['wechat-packaged-probe.py', 'wechat-owner-ledger-sink.py'])
    fs.copyFileSync(path.join(__dirname, name), path.join(out, name));
  const modelRequests = [];
  const model = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      modelRequests.push({
        method: request.method,
        path: request.url,
        body: body ? JSON.parse(body) : null,
      });
      privateJSON(path.join(out, 'model-requests.json'), modelRequests);
      if (request.url === '/v1/models') {
        response.end('{"data":[{"id":"fixture"}]}');
        return;
      }
      if (request.url !== '/v1/chat/completions') {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        'data: ' +
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta: { content: 'SYNTHETIC_LOCAL_MODEL_READY' },
                finish_reason: 'stop',
              },
            ],
          }) +
          '\n\ndata: [DONE]\n\n',
      );
    });
  });
  await new Promise((resolve, reject) =>
    model.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const now = Date.now(),
    clockBase = nextSyntheticEvening(now);
  const dirs = {
    fakeHome: path.join(root, 'synthetic-home'),
    appData: path.join(root, 'app-data'),
    userData: path.join(root, 'app-data', 'DeskPet Electron'),
    sessionData: path.join(root, 'session-data'),
    logs: path.join(root, 'logs'),
    crashDumps: path.join(root, 'crash-dumps'),
    temp: path.join(root, 'tmp'),
  };
  for (const directory of Object.values(dirs))
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  dirs.wechatRoot = path.join(dirs.fakeHome, 'Virtual Machines', 'DeskPet WeChat', 'reply-test');
  fs.mkdirSync(path.join(dirs.wechatRoot, 'listener'), { recursive: true, mode: 0o700 });
  for (const name of ['sink-requests', 'sink-responses'])
    fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  const realHome = os.homedir();
  const cfg = {
    app,
    exe: executable,
    out,
    root,
    python,
    realHome,
    dirs,
    namespace: 'DeskPet WeChat E2E ' + path.basename(root),
    clockOffset: clockBase - now,
    modelOrigin: 'http://127.0.0.1:' + model.address().port,
    ports: {
      node: await port(),
      cdp: await port(),
      model: model.address().port,
      forbidden: await port(),
    },
    privateRoots: [
      realHome,
      path.join(realHome, 'Library/Application Support/DeskPet Electron'),
      path.join(realHome, 'Virtual Machines/DeskPet WeChat'),
      path.join(realHome, 'Library/Application Support/DeskPet WeChat Listener'),
      path.join(realHome, 'Library/LaunchAgents'),
      path.join(realHome, 'Library/Keychains'),
    ],
  };
  const fixture = {
    binding: 'a'.repeat(64),
    groupId: 'b'.repeat(64),
    groupTitle: '合成承诺端到端验收群',
    rows: [],
  };
  const fixtureFile = path.join(root, 'fixture.json');
  privateJSON(fixtureFile, fixture);
  const q = JSON.stringify;
  const tcp = [cfg.ports.node, cfg.ports.cdp, cfg.ports.model];
  const policy =
    `(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write* (subpath ${q(root)}) (subpath ${q(out)}))\n(deny file-read* file-write* (subpath ${q(realHome)}))\n(deny user-preference-write user-preference-read)\n(allow file-read* (subpath ${q(app)}))\n(deny network*)\n(allow network-bind network-inbound network-outbound (subpath ${q(dirs.temp)}))\n` +
    tcp
      .map(
        (value) =>
          `(allow network-bind network-inbound (local tcp "localhost:${value}"))\n(allow network-outbound (remote tcp "localhost:${value}"))\n`,
      )
      .join('') +
    `(deny process-exec*)\n(allow process-exec* (literal ${q(executable)}) (subpath ${q(path.join(app, 'Contents/Frameworks'))}))\n`;
  const appPolicy = path.join(out, 'app.sb'),
    sinkPolicy = path.join(out, 'sink-and-probe.sb');
  fs.writeFileSync(appPolicy, policy);
  fs.writeFileSync(sinkPolicy, policy + `(allow process-exec* (literal ${q(python)}))\n`);
  privateJSON(path.join(out, 'boundary-config.json'), cfg);
  const env = {
    PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    TZ: 'Asia/Shanghai',
    HOME: process.env.HOME,
    TMPDIR: dirs.temp,
    MAC_CHROMIUM_TMPDIR: dirs.temp,
    PYTHONDONTWRITEBYTECODE: '1',
  };
  const ledgerRoot = path.join(app, 'Contents/Resources/wechat-runtime');
  const ledgerSource = {
    root: ledgerRoot,
    ownerLedgerSHA256: hash(path.join(ledgerRoot, 'wechat_owner_delivery.py')),
    stateSHA256: hash(path.join(ledgerRoot, 'wechat_state.py')),
  };
  privateJSON(path.join(out, 'identity.json'), {
    executable,
    asarSHA256: hash(archive),
    sourceSHA256: asar
      .extractFile(archive, '.webpack/main/index.js')
      .toString()
      .match(/sourceSHA256.{0,12}([a-f0-9]{64})/u)?.[1],
    ledgerSource,
  });
  const probe = cp.spawnSync(
    '/usr/bin/sandbox-exec',
    [
      '-f',
      sinkPolicy,
      python,
      '-B',
      path.join(out, 'wechat-packaged-probe.py'),
      path.join(out, 'boundary-config.json'),
    ],
    { env, cwd: root, encoding: 'utf8', timeout: 15_000 },
  );
  fs.writeFileSync(path.join(out, 'preflight-stderr.txt'), probe.stderr || '');
  try {
    assert.equal(probe.status, 0, 'Sandbox probe failed: ' + probe.stderr);
    const preflight = JSON.parse(probe.stdout);
    privateJSON(path.join(out, 'preflight.json'), preflight);
    assert.equal(preflight.passed, true);
  } catch (error) {
    privateJSON(path.join(out, 'failure.json'), { phase: 'preflight', error: String(error) });
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
  let active,
    sinkBusy = false,
    sinkFailure;
  const sinkAudit = [],
    processed = new Set(),
    exits = [];
  const sinkInterval = setInterval(() => {
    if (sinkBusy) return;
    sinkBusy = true;
    try {
      for (const file of fs.readdirSync(path.join(root, 'sink-requests'))) {
        if (processed.has(file)) continue;
        processed.add(file);
        const request = JSON.parse(fs.readFileSync(path.join(root, 'sink-requests', file)));
        assert.equal(request.binding, fixture.binding);
        const sink = cp.spawnSync(
          '/usr/bin/sandbox-exec',
          [
            '-f',
            sinkPolicy,
            python,
            '-B',
            path.join(out, 'wechat-owner-ledger-sink.py'),
            path.join(root, 'sink.sqlite'),
            ledgerRoot,
          ],
          { input: JSON.stringify(request), encoding: 'utf8', env, cwd: root, timeout: 10_000 },
        );
        assert.equal(sink.status, 0, sink.stderr);
        const result = JSON.parse(sink.stdout);
        sinkAudit.push({ id: request.id, ...result });
        privateJSON(path.join(out, 'sink-audit.json'), sinkAudit);
        privateJSON(path.join(root, 'sink-responses', file), { status: result.status });
      }
    } catch (error) {
      sinkFailure = String(error);
      privateJSON(path.join(out, 'sink-failure.json'), { error: sinkFailure });
    } finally {
      sinkBusy = false;
    }
  }, 40);
  async function launch(phase, isolated) {
    assert.equal(hash(archive), options.expectedSHA256);
    const args = [
      executable,
      `--inspect-brk=127.0.0.1:${cfg.ports.node}`,
      `--remote-debugging-port=${cfg.ports.cdp}`,
      '--use-mock-keychain',
      '--no-sandbox',
    ];
    if (isolated) {
      const smokeRoot = path.join(root, 'smoke');
      fs.mkdirSync(smokeRoot, { mode: 0o700 });
      privateJSON(path.join(smokeRoot, 'isolated-candidate.json'), {
        version: 1,
        purpose: 'deskpet-isolated-candidate',
      });
      args.push('--deskpet-isolated-profile=' + smokeRoot);
    }
    const child = cp.spawn('/usr/bin/sandbox-exec', ['-f', appPolicy, ...args], {
      env,
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const run = { child, phase, ws: null, browser: null };
    active = run;
    run.exit = new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    );
    let logs = '',
      sequence = 0,
      paused;
    const pending = new Map();
    const logFile = path.join(out, phase + '-process.log');
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => {
        logs += data;
        fs.writeFileSync(logFile, logs);
      });
    const waitFor = async (read, timeout = 25_000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = read();
        if (value) return value;
        await delay(40);
      }
      throw Error(phase + ' timed out: ' + logs.slice(-2_000));
    };
    const url = await waitFor(() => logs.match(/Debugger listening on (ws:\/\/[^\s]+)/u)?.[1]);
    const ws = (run.ws = new WS(url));
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const post = (run.post = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++sequence;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(Error('Inspector reply timeout: ' + method));
        }, 10_000);
        pending.set(id, { resolve, reject, timeout });
        ws.send(JSON.stringify({ id, method, params }));
      }));
    ws.on('message', (data) => {
      const message = JSON.parse(data);
      if (message.method === 'Debugger.paused') paused = message.params;
      if (pending.has(message.id)) {
        const item = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(item.timeout);
        message.error
          ? item.reject(Error(JSON.stringify(message.error)))
          : item.resolve(message.result);
      }
    });
    const evaluate = (run.evaluate = async (expression) => {
      const result = await post('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result?.value;
    });
    await post('Runtime.enable');
    await post('Debugger.enable');
    await post('Runtime.runIfWaitingForDebugger');
    await waitFor(() => paused, 5_000);
    const expression =
      fs.readFileSync(path.join(__dirname, 'wechat-packaged-boundary.cjs'), 'utf8') +
      '(' +
      JSON.stringify(cfg) +
      ')';
    const injected = await post('Debugger.evaluateOnCallFrame', {
      callFrameId: paused.callFrames[0].callFrameId,
      expression,
      returnByValue: true,
    });
    if (injected.exceptionDetails) throw Error(JSON.stringify(injected.exceptionDetails));
    assert.equal(injected.result.value.installedBeforeReady, true);
    assert.equal(injected.result.value.home, dirs.fakeHome);
    assert.equal(injected.result.value.userData, dirs.userData);
    privateJSON(path.join(out, phase + '-pre-ready.json'), injected.result.value);
    await post('Debugger.resume');
    await waitFor(() => logs.includes('DevTools listening'));
    const browser = (run.browser = await chromium.connectOverCDP(
      'http://127.0.0.1:' + cfg.ports.cdp,
      { timeout: 25_000 },
    ));
    const page = (run.page = await waitFor(() =>
      browser
        .contexts()[0]
        ?.pages()
        .find((value) => value.url().includes('/main_window/')),
    ));
    await page.waitForSelector('.app-shell', { timeout: 25_000 });
    const identity = (run.identity = (
      await page.evaluate(() => window.deskpet.app.getDiagnostics())
    ).runtimeIdentity);
    assert.equal(
      identity.dataDirectory,
      isolated ? path.join(root, 'smoke/profile') : dirs.userData,
    );
    assert.equal(identity.appPath, archive);
    assert.equal(identity.runtimeApplicationName, cfg.namespace);
    const proof = await evaluate('globalThis.__gapBoundary.proof()');
    assert(
      proof.audit.some(
        (row) =>
          row.kind === 'single-instance-lock' &&
          row.detail.ok === true &&
          row.detail.userData === identity.dataDirectory,
      ),
    );
    if (!isolated) {
      assert.equal(identity.artifactMode, 'daily');
      assert(!proof.argv.some((value) => value.startsWith('--deskpet-isolated-profile')));
      for (const channel of channels)
        assert.equal(
          proof.audit.filter(
            (row) => row.kind === 'original-ipc-register' && row.detail.channel === channel,
          ).length,
          1,
        );
      assert(!proof.audit.some((row) => row.kind === 'ipc-removed'));
    }
    const preferences = await evaluate(
      `process.getBuiltinModule('node:module').createRequire(process.execPath)('electron').BrowserWindow.getAllWindows().map(w=>{const p=w.webContents.getLastWebPreferences();return {contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration,webSecurity:p.webSecurity};})`,
    );
    assert(
      preferences.every(
        (value) => value.contextIsolation && !value.nodeIntegration && value.webSecurity,
      ),
    );
    return run;
  }
  async function close(run) {
    if (!run) return;
    try {
      privateJSON(
        path.join(out, run.phase + '-boundary.json'),
        await run.evaluate('globalThis.__gapBoundary.proof()'),
      );
      await run.evaluate(
        `process.getBuiltinModule('node:module').createRequire(process.execPath)('electron').app.quit()`,
      );
    } catch {
      /* Startup failures still terminate only our owned child. */
    }
    if (run.browser) await run.browser.close().catch(() => undefined);
    if (run.ws) run.ws.close();
    let status = await Promise.race([run.exit, delay(10_000).then(() => null)]);
    if (!status) {
      run.child.kill('SIGTERM');
      status = await run.exit;
    }
    exits.push({ phase: run.phase, pid: run.child.pid, ...status });
    privateJSON(path.join(out, 'owned-process-exits.json'), exits);
    if (active === run) active = null;
  }
  try {
    const smoke = await launch('isolated-smoke', true);
    await close(smoke);
    const first = await launch('confirmation', false),
      page = first.page;
    await page.evaluate(() => window.deskpet.app.setLocale('zh-CN'));
    await page.reload();
    await page.waitForSelector('.app-shell');
    const initial = await page.evaluate(async () => ({
      tasks: await window.deskpet.tasks.list(),
      settings: await window.deskpet.wechatFollowup.getSettings(),
      providers: await window.deskpet.providers.list(),
    }));
    assert.equal(initial.tasks.length, 0);
    assert.equal(initial.settings.available, true);
    assert.equal(initial.providers.length, 0);
    // Exercise a real local-provider adapter against a loopback fixture; WeChat cloud consent remains off.
    const readiness = await page.evaluate(async (origin) => {
      const providerId = crypto.randomUUID();
      await window.deskpet.providers.upsert({
        id: providerId,
        kind: 'lm-studio',
        name: 'Loopback synthetic model',
        model: 'fixture',
        baseUrl: origin + '/v1',
        enabled: true,
        supportsTools: false,
        localExecutionConfirmed: true,
        contextWindowTokens: 32768,
      });
      const { id } = await window.deskpet.chat.createSession({
        title: 'Synthetic local-model readiness',
        kind: 'normal',
      });
      await window.deskpet.chat.send({ sessionId: id, content: '合成模型连通性检查', providerId });
      return id;
    }, cfg.modelOrigin);
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.deskpet.chat.listMessages(id), readiness)).find(
            (row) => row.role === 'assistant',
          )?.content,
        { timeout: 20_000 },
      )
      .toContain('SYNTHETIC_LOCAL_MODEL_READY');
    await page.locator('nav').getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '微信通道', exact: true }).click();
    await page.getByRole('tab', { name: '每日整理', exact: true }).click();
    const settings = page.getByRole('region', { name: '群里 @ 你', exact: true });
    await settings.getByRole('checkbox', { name: fixture.groupTitle, exact: true }).check();
    await expect(
      settings.getByRole('checkbox', {
        name: '允许发送给云端模型 · ' + fixture.groupTitle,
        exact: true,
      }),
    ).not.toBeChecked();
    await settings.getByRole('spinbutton', { name: '等待回复（分钟）' }).fill('5');
    await settings.getByRole('button', { name: '保存跟进设置', exact: true }).click();
    await expect(settings.getByRole('status')).toHaveText('跟进设置已保存。');
    const start = Math.floor(clockBase / 1000) + 60,
      question = 'c'.repeat(64),
      promiseAt = start + 3 * 60;
    fixture.rows = [
      {
        id: question,
        at: start,
        role: 'member',
        author: 'd'.repeat(64),
        mentionsOwner: true,
        text: '@主人 请把报告交给我。',
      },
      {
        id: 'e'.repeat(64),
        at: promiseAt,
        role: 'owner',
        quoteId: question,
        text: '收到，明天下午三点交。',
      },
      {
        id: 'f'.repeat(64),
        at: start + 4 * 60,
        role: 'owner',
        quoteId: question,
        text: '报告完成了80%。',
      },
    ];
    privateJSON(fixtureFile, fixture);
    // Force the next regular scan due; only Date.now in the disposable process changes.
    cfg.clockOffset += 12 * 60_000;
    privateJSON(path.join(out, 'boundary-config.json'), cfg);
    await first.evaluate('globalThis.__gapBoundary.setClockOffset(' + cfg.clockOffset + ')');
    await expect
      .poll(
        async () => {
          const rows = await page.evaluate(() => window.deskpet.wechatFollowup.list());
          return rows.length === 1 && rows[0].id === question && rows[0].promised;
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    await expect
      .poll(() => sinkAudit.some((row) => row.status === 'sent'), { timeout: 10_000 })
      .toBe(true);
    await page.locator('nav').getByRole('button', { name: '动态', exact: true }).click();
    await page.getByRole('tab', { name: '群里 @ 你', exact: true }).click();
    const panel = page.getByRole('tabpanel', { name: '群里 @ 你', exact: true });
    await expect(panel.getByRole('button', { name: '记为桌面待办', exact: true })).toBeVisible();
    const before = await page.evaluate(() => window.deskpet.tasks.list());
    assert.equal(before.length, 0);
    privateJSON(
      path.join(out, 'before-confirmation-items.json'),
      await page.evaluate(() => window.deskpet.wechatFollowup.list()),
    );
    await page.screenshot({ path: path.join(out, 'before-confirmation.png'), fullPage: true });
    await panel.getByRole('button', { name: '记为桌面待办', exact: true }).click();
    await expect(panel.getByRole('status')).toHaveText('已记入专注页的待办。');
    const after = await page.evaluate(() => window.deskpet.tasks.list());
    assert.equal(after.length, 1);
    assert.equal(after[0].fromWeChat, true);
    assert(after[0].creationReceipt);
    assert.equal(after[0].status, 'todo');
    assert.equal(after[0].dueAt, dueTomorrow(promiseAt * 1000));
    await page.screenshot({ path: path.join(out, 'after-confirmation.png'), fullPage: true });
    const replay = await page.evaluate(async (id) => {
      const attempts = await Promise.allSettled([
        window.deskpet.wechatFollowup.act({ id, action: 'add-todo' }),
        window.deskpet.wechatFollowup.act({ id, action: 'add-todo' }),
      ]);
      return {
        attempts: attempts.map((row) => row.status),
        tasks: await window.deskpet.tasks.list(),
      };
    }, question);
    assert.equal(replay.tasks.length, 1);
    assert.equal(replay.tasks[0].id, after[0].id);
    assert.equal(replay.tasks[0].creationReceipt, after[0].creationReceipt);
    await page.evaluate(async (taskId) => {
      await window.deskpet.tasks.startFocus({ taskId, plannedSeconds: 1500 });
      await window.deskpet.tasks.stopFocus('completed');
    }, after[0].id);
    assert.equal((await page.evaluate(() => window.deskpet.tasks.list()))[0].status, 'todo');
    assert(!sinkFailure, sinkFailure);
    await expect
      .poll(() => sinkAudit.some((row) => row.status === 'sent'), { timeout: 10_000 })
      .toBe(true);
    privateJSON(path.join(out, 'ui-confirmation.json'), {
      beforeTodoCount: before.length,
      tasks: after,
      replay,
      promiseAt,
      expectedDueAt: dueTomorrow(promiseAt * 1000),
      originalIPCHandlersReplaced: false,
      originalPreloadUnmodified: true,
      environmentInjection: true,
      originalNormalBootstrap: true,
      runtime: first.identity,
    });
    await close(first);
    const second = await launch('reopen', false),
      persisted = await second.page.evaluate(() => window.deskpet.tasks.list());
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].id, after[0].id);
    assert.equal(persisted[0].creationReceipt, after[0].creationReceipt);
    assert.equal(persisted[0].dueAt, after[0].dueAt);
    assert.equal(persisted[0].status, 'todo');
    await delay(1500);
    assert.equal((await second.page.evaluate(() => window.deskpet.tasks.list())).length, 1);
    privateJSON(path.join(out, 'ui-reopen.json'), { tasks: persisted, runtime: second.identity });
    await close(second);
    assert(!sinkFailure, sinkFailure);
    if (fs.existsSync(path.join(root, 'sink.sqlite')))
      fs.copyFileSync(
        path.join(root, 'sink.sqlite'),
        path.join(out, 'synthetic-owner-ledger.sqlite'),
      );
    const report = {
      status: 'passed',
      asarSHA256: hash(archive),
      originalNormalBootstrap: true,
      originalIPCHandlersReplaced: false,
      beforeTodoCount: 0,
      afterTodoCount: 1,
      afterReopenCount: 1,
      dueAt: after[0].dueAt,
      repeatCreatesNoAdditionalTodo: true,
      completedFocusLeavesTodo: true,
      partialProgressLeavesPromise: true,
      ledgerSource,
      sinkAudit,
      modelRequests,
      realWechatSent: false,
      personalDataAccessed: false,
      environmentHOMEChanged: false,
      injectedAPIs: [
        'os.homedir',
        'os.tmpdir',
        'app paths',
        'app namespace',
        'Date.now',
        'physical worker spawn',
        'loopback-only fetch',
        'native side-effect guards',
        'IPC registration audit',
      ],
      testOnlyFlags: ['--use-mock-keychain', '--no-sandbox'],
      outerSeatbeltSandbox: true,
      exits,
      output: out,
    };
    privateJSON(path.join(out, 'acceptance.json'), report);
    return report;
  } catch (error) {
    if (active?.page) {
      try {
        privateJSON(
          path.join(out, 'failure-service-state.json'),
          await active.page.evaluate(async () => ({
            tasks: await window.deskpet.tasks.list(),
            settings: await window.deskpet.wechatFollowup.getSettings(),
            items: await window.deskpet.wechatFollowup.list(),
            diagnostics: await window.deskpet.app.getDiagnostics(),
          })),
        );
      } catch {
        /* Keep the original failure. */
      }
    }
    privateJSON(path.join(out, 'failure.json'), {
      error: String(error),
      stack: error.stack,
      output: out,
    });
    throw error;
  } finally {
    clearInterval(sinkInterval);
    await close(active);
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
module.exports = { runWechatRealServicesAcceptance };
