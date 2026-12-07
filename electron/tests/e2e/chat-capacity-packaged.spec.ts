import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DomainRepository } from '../../src/main/domain/repository';
import { answerRecentSummary, isRecentSummary } from './support/recent-summary';

// Seed only a stopped synthetic profile. The exact package must perform the
// capacity transition through its ordinary composer, IPC, runtime and repository.
// eslint-disable-next-line no-empty-pattern
test('an exact package continues beyond 1000 recent tasks and retains authorized archived files after restart', async ({}, info) => {
  test.skip(!process.env.DESKPET_PACKAGED_APP, 'Requires an exact packaged candidate.');
  test.setTimeout(120_000);
  const executable = await realpath(process.env.DESKPET_PACKAGED_APP!);
  const asar = resolve(dirname(executable), '../Resources/app.asar');
  const expectedSHA = process.env.DESKPET_EXPECTED_ASAR_SHA256;
  expect(expectedSHA).toMatch(/^[a-f0-9]{64}$/u);
  expect(createHash('sha256').update(await readFile(asar)).digest('hex')).toBe(expectedSHA);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deskpet-capacity-packaged-')));
  const profile = join(root, 'profile');
  const key = randomBytes(32);
  const oldSession = randomUUID(), oldTask = randomUUID();
  const body = '# Preserved synthetic report\nOnly fixture data.\n';
  const artifact = { path: 'reports/capacity-old.md', bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') };
  const goal = '继续这段对话，确认容量边界之后仍可回复。';
  const reply = 'CAPACITY_NEW_TURN_OK';
  let app: ElectronApplication | undefined;
  const env: Record<string, string> = {};
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL']) if (process.env[name]) env[name] = process.env[name]!;
  const launch = async (isolatedRoot = root) => {
    await writeFile(join(isolatedRoot, 'isolated-candidate.json'), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate' }), { mode: 0o600 });
    app = await electron.launch({ executablePath: executable, args: [`--deskpet-isolated-profile=${isolatedRoot}`, '--use-mock-keychain'], env });
    expect(await app.evaluate(({ app }) => ({ packaged: app.isPackaged, path: app.getAppPath(), profile: app.getPath('userData') })))
      .toEqual({ packaged: true, path: asar, profile: join(isolatedRoot, 'profile') });
    await expect.poll(() => app!.windows().some(page => page.url().includes('/main_window/')), { timeout: 30_000 }).toBe(true);
    const page = app.windows().find(page => page.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    return page;
  };
  const close = async () => { if (app) { const owned = app; app = undefined; await owned.close(); } };
  let modelCalls = 0;
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/models')) { response.end('{"data":[{"id":"capacity-fixture"}]}'); return; }
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const input = JSON.parse(Buffer.concat(chunks).toString());
      if (isRecentSummary(input)) { answerRecentSummary(response); return; }
      modelCalls++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  try {
    // Wrap a fresh fixture key with this package's mock keychain. No personal key
    // or profile is opened, and the seed is written only after this process exits.
    const bootstrap = await realpath(await mkdtemp(join(root, 'bootstrap-')));
    await launch(bootstrap);
    const wrapped = await app!.evaluate(({ safeStorage }, value) => safeStorage.encryptString(value).toString('base64'), key.toString('base64'));
    await close();
    await mkdir(join(profile, 'vault'), { recursive: true, mode: 0o700 });
    await writeFile(join(profile, 'vault/vault-key.safe'), Buffer.from(wrapped, 'base64'), { mode: 0o600 });
    await mkdir(join(profile, 'workspace/reports'), { recursive: true, mode: 0o700 });
    await writeFile(join(profile, 'workspace', artifact.path), body, { mode: 0o600 });
    const repositoryPath = join(profile, 'profile.enc.json');
    const seed = new DomainRepository(repositoryPath, { getVaultKey: async () => key });
    await seed.initialize();
    await seed.transaction(state => {
      const stamp = '2026-01-01T00:00:00.000Z';
      state.chatSessions.push({ id: oldSession, kind: 'normal', title: 'Synthetic prior work', createdAt: stamp, updatedAt: stamp, archivedAt: stamp, historyPrivacy: 'local-only' });
      for (let n = 0; n < 1000; n++) {
        const messageId = randomUUID();
        state.chatMessages.push({ id: messageId, sessionId: oldSession, role: 'assistant', status: 'complete', content: `Synthetic old answer ${n}`, createdAt: stamp, errorCode: null,
          contextTrace: { version: 1, memoryReferences: [], historyMessageIds: [], scope: { kind: 'session', sessionId: oldSession }, privacy: 'local-only', lineage: 'complete' } });
        state.chatWorkTasks.push({ id: n === 0 ? oldTask : randomUUID(), sessionId: oldSession, runId: randomUUID(), assistantMessageId: messageId,
          goal: `Synthetic prior task ${n}`, privacy: 'local-only', status: 'completed', plan: [], notes: '', nextStep: '', summary: `Saved ${n}`,
          sources: [], artifacts: n === 0 ? [artifact] : [], evidenceTruncated: false, historyLookupReferences: [], createdAt: stamp, updatedAt: stamp });
      }
    });
    expect(seed.read('chatWorkTasks')).toHaveLength(1000);
    await new Promise<void>((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const address = server.address(); if (!address || typeof address === 'string') throw Error('No fixture port.');
    let page = await launch();
    await page.evaluate(async port => {
      await window.deskpet.app.setLocale('en');
      await window.deskpet.autoMemory.configure({ enabled: false });
      const id = crypto.randomUUID();
      await window.deskpet.providers.upsert({ id, kind: 'lm-studio', name: 'Synthetic capacity model', model: 'capacity-fixture',
        baseUrl: `http://127.0.0.1:${port}/v1`, enabled: true, supportsTools: true, localExecutionConfirmed: true, contextWindowTokens: 32768 });
      await window.deskpet.providers.select(id);
    }, address.port);
    const session = await page.evaluate(() => window.deskpet.chat.createSession({ title: 'Capacity continuation', kind: 'normal' }));
    await page.locator('.session-control select').selectOption(session.id);
    const composer = page.locator('.composer textarea');
    await composer.fill(goal); await composer.press('Enter');
    await expect(page.locator('.message.assistant')).toContainText(reply, { timeout: 30_000 });
    await expect.poll(async () => (await page.evaluate(id => window.deskpet.chatWork.list(id), session.id)).find(item => item.goal === goal)?.status).toBe('completed');
    const reference = { sessionId: oldSession, taskId: oldTask, path: artifact.path, sha256: artifact.sha256 };
    const verifyOld = async () => {
      expect(await page.evaluate(({ sessionId, taskId }) => window.deskpet.chatWork.get(sessionId, taskId), reference))
        .toMatchObject({ id: oldTask, artifacts: [artifact] });
      expect(await page.evaluate(input => window.deskpet.chatWork.previewArtifact(input), reference)).toMatchObject({ kind: 'markdown', text: body });
      expect(await page.evaluate(async input => {
        try { await window.deskpet.chatWork.previewArtifact(input); return false; } catch { return true; }
      }, { ...reference, sessionId: session.id })).toBe(true);
      expect(await page.evaluate(async input => {
        try { await window.deskpet.chatWork.previewArtifact(input); return false; } catch { return true; }
      }, { ...reference, sha256: '0'.repeat(64) })).toBe(true);
    };
    await verifyOld();
    await close();
    const readStopped = async () => {
      const repository = new DomainRepository(repositoryPath, { getVaultKey: async () => key });
      await repository.initialize();
      expect(repository.read('archivedChatWork')).toHaveLength(100);
      expect(repository.read('chatWorkTasks')).toHaveLength(901);
      expect(repository.read('archivedChatWork')?.[0]?.id).toBe(oldTask);
      return { recent: repository.read('chatWorkTasks').length, archived: repository.read('archivedChatWork')?.length };
    };
    const beforeRestart = await readStopped();
    page = await launch(); await verifyOld();
    expect((await page.evaluate(id => window.deskpet.chat.listMessages(id), session.id)).some(message => message.content === reply && message.status === 'complete')).toBe(true);
    await close();
    const afterRestart = await readStopped();
    expect(await readFile(join(profile, 'workspace', artifact.path), 'utf8')).toBe(body);
    expect(modelCalls).toBe(1);
    expect(createHash('sha256').update(await readFile(asar)).digest('hex')).toBe(expectedSHA);
    await info.attach('capacity-boundary.json', { body: JSON.stringify({ asar: expectedSHA, seededRecent: 1000, beforeRestart, afterRestart,
      modelCalls, uiSend: true, oldArtifactPreserved: true, wrongSessionDenied: true, wrongHashDenied: true }), contentType: 'application/json' });
  } finally {
    await close(); server.closeAllConnections();
    if (server.listening) await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
