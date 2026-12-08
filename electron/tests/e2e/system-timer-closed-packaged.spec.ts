import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { answerRecentSummary, isRecentSummary } from './support/recent-summary';
import { VALIDATION_BUNDLE_ID, assertNoDeskPetProcesses, assertOwnedRuntime, assertSyntheticAcceptanceRoot,
  createOwnedLifecycle, createSyntheticAcceptanceRoot, prepareValidationCandidate, sampleDeskPetProcesses } from '../support/acceptance-isolation';

test.describe.configure({ retries: 0 });
const execute = promisify(execFile);
const seconds = 120, sampleIntervalMs = 350, maxSampleGapMs = 1500;
const settingFields = ['authorizationStatus', 'alertSetting', 'soundSetting', 'badgeSetting', 'notificationCenterSetting', 'lockScreenSetting', 'alertStyle'] as const;
interface Observation {
  bundleIdentifier: string; bundlePath: string; identifier: string; authorizationStatus: number;
  alertSetting: number; soundSetting: number; badgeSetting: number; notificationCenterSetting: number; lockScreenSetting: number; alertStyle: number;
  pending: boolean; pendingCount: number; delivered: boolean; deliveredCount: number; deliveredAtEpochMs?: number; title?: string;
  process: { pid: number; executable: string; runAsNode: boolean; loadedApplicationCode: boolean; mainIsObserver: boolean; startedAt: string };
}
const required = (name: string): string => {
  const value = process.env[name]; if (!value) throw Error(`UNVERIFIED: ${name} is required for the explicitly enabled closed-app system timer test.`);
  return value;
};
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const cleanEnvironment = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL']) if (process.env[key]) env[key] = process.env[key]!;
  return env;
};
const nativeStatus = (instance: ElectronApplication, action: 'access' | 'inspect', id: string): Promise<string> => instance.evaluate(async (_, input) => {
  const load = process.getBuiltinModule('node:module').createRequire(process.execPath);
  const native = load(`${process.resourcesPath}/deskpet-timer.node`) as {
    run(action: string, id: string, title: string, body: string, at: number, reply: (status: string) => void): void;
  };
  return new Promise<string>(done => native.run(input.action, input.id, '', '', 0, done));
}, { action, id });

// eslint-disable-next-line no-empty-pattern
test('OS delivers an isolated validation timer while supported DeskPet and Electron runtimes are absent', async ({}, info) => {
  test.skip(process.env.DESKPET_RUN_SYSTEM_TIMER_CLOSED !== '1', 'UNVERIFIED: explicit closed-app system-notification acceptance opt-in required; a skip is not a pass.');
  test.setTimeout(300_000);
  expect(process.platform, 'UNVERIFIED: real macOS notification center required').toBe('darwin');
  const evidence: Record<string, unknown> = { pass: false, startedAt: new Date().toISOString(), bannerVisibilityVerified: false,
    permissionRequests: false, personalProfileAccess: false, operatorDailyLifecycleControlledByTest: false,
    requiredAcceptanceEnvironment: 'independent-test-session-or-host', independentEnvironmentProvenanceVerified: false,
    processDetectionCoverage: ['known-DeskPet-identities', 'exact-candidate-bundle-contents', 'generic-Electron-fail-closed'],
    arbitraryRenamedThirdPartyRuntimeIdentityVerified: false, candidateArtifactMode: 'validation-candidate', requiredBundleIdentifier: VALIDATION_BUNDLE_ID,
    historicalDailyIdentityEvidenceAccepted: false };
  let instance: ElectronApplication | undefined, page: Page | undefined;
  let lifecycle: ReturnType<typeof createOwnedLifecycle<ElectronApplication>> | undefined;
  const closeOwned = async (): Promise<void> => {
    if (lifecycle) {
      await lifecycle.close();
      instance = lifecycle.current(); page = undefined;
    }
  };
  let fixtureError: string | undefined;
  const label = `验收系统直达${randomUUID().slice(0, 8)}`, goal = `请设置一个${seconds}秒的计时器，名字叫${label}`;
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/models')) { response.end('{"data":[{"id":"closed-timer-fixture"}]}'); return; }
    const chunks: Buffer[] = []; request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      try {
        const input = JSON.parse(Buffer.concat(chunks).toString()) as {
          messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string; description: string } }>;
        };
        if (isRecentSummary(input)) { answerRecentSummary(response); return; }
        expect(input.messages.filter(message => message.role === 'user').at(-1)?.content).toBe(goal);
        const tool = input.messages.some(message => message.role === 'tool') ? undefined
          : input.tools?.find(item => item.function.description.startsWith('Create timer.'));
        const delta = tool ? { tool_calls: [{ index: 0, id: 'closed-system-timer-fixture', type: 'function', function: {
          name: tool.function.name, arguments: JSON.stringify({ seconds, label }),
        } }] } : { content: '已收到合成系统计时器回执。' };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
      } catch (error) { fixtureError = String(error); response.writeHead(500); response.end('{"error":"synthetic fixture rejected"}'); }
    });
  });
  try {
    // A live daily app is an unavailable test environment, never a request to stop it.
    const candidateExecutable = required('DESKPET_PACKAGED_APP');
    const sampleProcesses = () => sampleDeskPetProcesses(candidateExecutable);
    const preflight = sampleProcesses(); evidence.preflight = preflight; assertNoDeskPetProcesses(preflight);
    const candidate = await prepareValidationCandidate(candidateExecutable, required('DESKPET_EXPECTED_ASAR_SHA256'));
    const bundleIdentifier = VALIDATION_BUNDLE_ID;
    const addon = await realpath(required('DESKPET_SYSTEM_TIMER_OBSERVER'));
    expect(addon.endsWith('.node')).toBe(true);
    expect(addon.startsWith(candidate.bundle + '/'), 'The observer must remain outside the validation app bundle').toBe(false);
    const observerSource = join(__dirname, '../support/system-timer-closed/read-system-timer.mm');
    const observerBuild = JSON.parse(await readFile(addon + '.json', 'utf8')) as { readOnly: boolean; sourceSHA256: string; addonSHA256: string };
    expect(observerBuild).toMatchObject({ readOnly: true, sourceSHA256: digest(await readFile(observerSource)), addonSHA256: digest(await readFile(addon)) });
    const observer = join(__dirname, '../support/system-timer-closed/observe-readonly.cjs');
    evidence.packages = { candidate }; evidence.observerAddonSHA256 = digest(await readFile(addon));
    const readOS = async (id: string): Promise<Observation> => {
      expect(digest(await readFile(candidate.asar))).toBe(candidate.sha256);
      const { stdout } = await execute(candidate.executable, [observer, id, addon], {
        env: { ...cleanEnvironment(), ELECTRON_RUN_AS_NODE: '1' }, timeout: 15_000, maxBuffer: 64 * 1024,
      });
      const value = JSON.parse(stdout) as Observation;
      expect(value.process).toMatchObject({ executable: candidate.executable, runAsNode: true, loadedApplicationCode: false, mainIsObserver: true });
      expect(value.bundleIdentifier).toBe(bundleIdentifier); expect(value.bundlePath).toBe(candidate.bundle);
      expect(value.identifier).toBe(`deskpet.timer.${id}`);
      return value;
    };
    const permission = await readOS(randomUUID()); evidence.permissionBefore = permission;
    expect([2, 3], 'UNVERIFIED: OS permission must already be authorized/provisional; this test never requests it.').toContain(permission.authorizationStatus);
    assertNoDeskPetProcesses(sampleProcesses());
    const synthetic = await createSyntheticAcceptanceRoot('deskpet-closed-system-timer-');
    const { root, profile } = synthetic;
    evidence.isolatedRoot = root;
    const launches: Array<{ requestedAt: string; pid: number }> = []; evidence.launches = launches;
    let launchRequestedAt = '';
    lifecycle = createOwnedLifecycle<ElectronApplication>({
      launch: async () => {
        await assertSyntheticAcceptanceRoot(root);
        await prepareValidationCandidate(candidate.executable, candidate.sha256);
        launchRequestedAt = new Date().toISOString();
        return electron.launch({ executablePath: candidate.executable, args: [...synthetic.args], env: cleanEnvironment(), timeout: 45_000 });
      },
      validate: async owned => {
        instance = owned;
        const observed = await owned.evaluate(({ app, Notification, dialog }, expected) => {
          if (!app.isPackaged || app.getAppPath() !== expected.asar || app.getPath('userData') !== expected.profile ||
            !process.argv.includes(`--deskpet-isolated-profile=${expected.root}`) || !process.argv.includes('--use-mock-keychain')) throw Error('Exact isolated packaged app required');
          const host = globalThis as { timerShows?: string[] }; host.timerShows = [];
          const original = Notification.prototype.show;
          Notification.prototype.show = function (...args) {
            if (this.title === expected.label) host.timerShows!.push(new Date().toISOString());
            return Reflect.apply(original, this, args);
          };
          // Synthetic profile dialogs only; native notification authorization is never invoked.
          dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
          return { pid: process.pid, isPackaged: app.isPackaged, appPath: app.getAppPath(), executablePath: process.execPath,
            dataDirectory: app.getPath('userData'), argv: [...process.argv] };
        }, { asar: candidate.asar, profile, root, label });
        await assertOwnedRuntime(candidate, root, observed);
        launches.push({ requestedAt: launchRequestedAt, pid: observed.pid });
        await expect.poll(() => owned.windows().some(window => window.url().includes('/main_window/')), { timeout: 30_000 }).toBe(true);
        page = owned.windows().find(window => window.url().includes('/main_window/'))!;
        await expect(page.locator('.app-shell')).toBeVisible();
      },
      isExited: async owned => {
        await expect.poll(() => { const child = owned.process(); return child.exitCode !== null || child.signalCode !== null; },
          { timeout: 5_000, message: 'UNVERIFIED: owned validation process did not exit; no other app will be stopped' }).toBe(true);
        return true;
      },
    });
    const launch = async (): Promise<void> => { instance = await lifecycle!.launch(); };
    await new Promise<void>((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const address = server.address(); if (!address || typeof address === 'string') throw Error('Loopback fixture unavailable');
    await launch();
    expect(await nativeStatus(instance!, 'access', randomUUID())).toBe('allowed');
    const providerId = randomUUID();
    await page!.evaluate(async ({ port, providerId }) => {
      await window.deskpet.app.setLocale('zh-CN'); await window.deskpet.autoMemory.configure({ enabled: false });
      await window.deskpet.providers.upsert({ id: providerId, kind: 'lm-studio', name: 'Synthetic closed timer', model: 'closed-timer-fixture',
        baseUrl: `http://127.0.0.1:${port}/v1`, enabled: true, supportsTools: true, localExecutionConfirmed: true, contextWindowTokens: 32768 });
      await window.deskpet.providers.select(providerId);
    }, { port: address.port, providerId });
    const sent = await page!.evaluate(async ({ providerId, label, goal }) => {
      const session = await window.deskpet.chat.createSession({ title: label, kind: 'normal' });
      return { sessionId: session.id, ...await window.deskpet.chat.send({ sessionId: session.id, content: goal, providerId }) };
    }, { providerId, label, goal });
    const approval = () => page!.evaluate(id => window.deskpet.chat.getInteraction(id), sent.sessionId).then(value => value?.approval);
    await expect.poll(async () => (await approval())?.toolId, { timeout: 20_000 }).toBe('timer.create');
    await page!.evaluate(input => window.deskpet.chat.resolveApproval(input), {
      sessionId: sent.sessionId, runId: sent.runId, approvalId: (await approval())!.id, decision: 'allow-once' as const,
    });
    const reply = () => page!.evaluate(id => window.deskpet.chat.listMessages(id), sent.sessionId).then(items => items.find(item => item.role === 'assistant'));
    await expect.poll(async () => (await reply())?.status, { timeout: 15_000 }).toBe('complete');
    const receipt = (await reply())?.timerReceipts?.[0]; expect(receipt).toBeDefined(); expect(receipt!.delivery).toBe('system');
    const timerId = receipt!.timerId, due = Date.parse(receipt!.dueAt);
    expect(Number.isFinite(due)).toBe(true); expect(await nativeStatus(instance!, 'inspect', timerId)).toBe('system');
    const pending = await readOS(timerId); expect(pending).toMatchObject({ pending: true, pendingCount: 1, delivered: false, deliveredCount: 0 });
    evidence.pending = { label, timerId, receipt, readOnly: pending, recordedAt: new Date().toISOString() };
    await writeFile(info.outputPath('pending.json'), JSON.stringify(evidence.pending, null, 2));
    await closeOwned();
    expect(due - Date.now(), 'UNVERIFIED: need at least 20 seconds fully closed before the deadline').toBeGreaterThanOrEqual(20_000);
    const samples: Array<ReturnType<typeof sampleDeskPetProcesses>> = []; evidence.processSamples = samples;
    const observerNotBefore = due + 6500;
    while (Date.now() < observerNotBefore) {
      const sample = sampleProcesses(); samples.push(sample); assertNoDeskPetProcesses(sample);
      if (samples.length > 1) expect(Date.parse(sample.at) - Date.parse(samples.at(-2)!.at), 'UNVERIFIED: closed-window process sampling gap').toBeLessThanOrEqual(maxSampleGapMs);
      await wait(Math.min(sampleIntervalMs, Math.max(1, observerNotBefore - Date.now())));
    }
    const last = sampleProcesses(); samples.push(last); assertNoDeskPetProcesses(last);
    expect(Date.parse(last.at) - Date.parse(samples.at(-2)!.at)).toBeLessThanOrEqual(maxSampleGapMs);
    const closedFrom = Date.parse(samples[0]!.at); expect(closedFrom).toBeLessThan(due);
    evidence.closedWindow = { from: samples[0]!.at, to: last.at, targetSampleIntervalMs: sampleIntervalMs, maximumSampleGapMs: maxSampleGapMs };
    const observerStartedAt = Date.now(), delivered = await readOS(timerId);
    evidence.independentDeliveryBeforeBusinessReopen = { ...delivered, observerRequestedAt: new Date(observerStartedAt).toISOString() };
    expect(delivered).toMatchObject({ pending: false, pendingCount: 0, delivered: true, deliveredCount: 1, title: label });
    const deliveredAt = delivered.deliveredAtEpochMs; expect(typeof deliveredAt).toBe('number');
    expect(deliveredAt!).toBeGreaterThanOrEqual(closedFrom); expect(deliveredAt!).toBeLessThan(observerStartedAt);
    expect(deliveredAt!).toBeLessThan(Date.parse(delivered.process.startedAt));
    expect(deliveredAt! - due).toBeGreaterThanOrEqual(-1000); expect(deliveredAt! - due).toBeLessThanOrEqual(5000);
    assertNoDeskPetProcesses(sampleProcesses());
    // No AppController launch is permitted above this point after the closed window.
    const afterReopen = async () => {
      await launch();
      await expect.poll(async () => (await page!.evaluate(() => window.deskpet.timers.list())).find(timer => timer.id === timerId)?.status, { timeout: 10_000 }).toBe('completed');
      const timer = (await page!.evaluate(() => window.deskpet.timers.list())).find(item => item.id === timerId)!;
      expect(timer.delivery).toBe('system'); expect(timer.completedAt).toBeTruthy();
      expect(await nativeStatus(instance!, 'inspect', timerId)).toBe('delivered');
      // Bubble duration is 60s; inspect promptly so an early startup fallback cannot expire unseen.
      expect(Date.now() - Date.parse(launches.at(-1)!.requestedAt)).toBeLessThan(30_000);
      const bubble = (await page!.evaluate(() => window.deskpet.character.getState())).bubble;
      expect(bubble ?? '').not.toContain(label);
      const shows = await instance!.evaluate(() => (globalThis as { timerShows?: string[] }).timerShows);
      expect(shows).toEqual([]);
      const os = await readOS(timerId);
      expect(os).toMatchObject({ pending: false, pendingCount: 0, delivered: true, deliveredCount: 1, deliveredAtEpochMs: deliveredAt, title: label });
      await closeOwned(); assertNoDeskPetProcesses(sampleProcesses());
      return { timer, os, bubble, notificationShowsSinceInstrumentation: shows };
    };
    const first = await afterReopen(), second = await afterReopen();
    evidence.afterFirstReopen = first; evidence.afterSecondReopen = second;
    expect(second.timer).toEqual(first.timer);
    for (const field of settingFields) expect(second.os[field], `Notification setting must remain unchanged: ${field}`).toBe(permission[field]);
    expect(fixtureError).toBeUndefined();
    await prepareValidationCandidate(candidate.executable, candidate.sha256);
    evidence.pass = true;
  } catch (error) { evidence.error = String(error); throw error; }
  finally {
    try { await closeOwned(); } catch (error) {
      evidence.cleanupError = String(error); evidence.pass = false;
      expect.soft(String(error), 'Owned isolated app cleanup failed').toBeUndefined();
    }
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    evidence.finishedAt = new Date().toISOString();
    await writeFile(info.outputPath('system-timer-evidence.json'), JSON.stringify(evidence, null, 2));
    await info.attach('system-timer-evidence', { path: info.outputPath('system-timer-evidence.json'), contentType: 'application/json' });
  }
});
