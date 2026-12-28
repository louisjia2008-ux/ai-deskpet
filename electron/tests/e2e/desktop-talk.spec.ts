import { expect, test, _electron as electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The model is a fixture that waits for the test. Windows, keyboard, chat history and the bubble are the app's own.
// eslint-disable-next-line no-empty-pattern
test('type to her on the desktop, watch the answer arrive, stop one and keep it all in one conversation', async ({}) => {
  const profile = await mkdtemp(join(tmpdir(), 'deskpet-desktop-talk-'));
  let reply: ServerResponse | undefined;
  const piece = (content: string): void => { reply!.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`); };
  const finish = (): void => { reply!.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); reply = undefined; };
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      if (request.url?.endsWith('/chat/completions')) { response.writeHead(200, { 'content-type': 'text/event-stream' }); reply = response; return; }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(request.url?.endsWith('/api/show') ? { model_info: {} } : { data: [{ id: 'fixture' }] }));
    });
  });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    app = await electron.launch({ args: [join(process.cwd(), '.webpack', process.arch, 'main/index.js')],
      env: { ...process.env, NODE_ENV: 'test', DESKPET_E2E_USER_DATA: profile } });
    await expect.poll(() => app!.windows().filter(page => /\/(main|overlay)_window\//u.test(page.url())).length).toBe(2);
    // She is not drawn behind a locked screen; the Mac running this test may lock halfway through.
    await app.evaluate(({ powerMonitor }) => { powerMonitor.removeAllListeners('lock-screen'); });
    const page = app.windows().find(item => item.url().includes('/main_window/'))!;
    const overlay = app.windows().find(item => item.url().includes('/overlay_window/'))!;
    const errors: string[] = [];
    overlay.on('pageerror', error => errors.push(error.message));
    await expect(page.locator('.app-shell')).toBeVisible();
    await page.evaluate(async baseUrl => {
      const id = crypto.randomUUID();
      await window.deskpet.providers.upsert({ id, kind: 'ollama', name: 'Talk fixture', baseUrl, model: 'fixture', enabled: true, supportsTools: false, localExecutionConfirmed: true, contextWindowTokens: 16384 });
      await window.deskpet.providers.select(id);
      await window.deskpet.app.setLocale('zh-CN');
      await window.deskpet.app.setOverlayVisible(true);
    }, `http://127.0.0.1:${address.port}/v1`);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/main_window/'))!.hide();
    });
    await overlay.evaluate(() => window.deskpet.character.setComposer(true));
    const box = overlay.getByRole('textbox', { name: '跟她说句话' }), bubble = overlay.locator('.speech-bubble'), said = overlay.locator('.speech-bubble-text');
    await expect(box).toBeFocused();

    await box.pressSequentially('今天练球好累');
    await box.press('Shift+Enter');
    await box.pressSequentially('你呢');
    await expect(box).toHaveValue('今天练球好累\n你呢');
    await box.press('Enter');
    await expect(box).toHaveValue('');
    await expect(overlay.getByLabel('她在想')).toBeVisible();
    await expect.poll(() => reply !== undefined).toBe(true);
    piece('辛苦啦，');
    await expect(said).toHaveText('辛苦啦，');
    piece('先喝口水。');
    await expect(said).toHaveText('辛苦啦，先喝口水。');
    finish();
    await expect(overlay.getByRole('button', { name: '停下' })).toHaveCount(0);
    await expect(bubble).toHaveClass(/is-settled/u);
    await expect(said).toHaveText('辛苦啦，先喝口水。');
    const first = await overlay.evaluate(() => window.deskpet.character.getState());
    expect(first.bubbleSessionId).toBeTruthy();

    // Stopping keeps what she had already said and lets the owner type again.
    await box.fill('讲个长故事'); await box.press('Enter');
    await expect.poll(() => reply !== undefined).toBe(true);
    piece('从前有座山');
    await expect(said).toHaveText('从前有座山');
    await overlay.getByRole('button', { name: '停下' }).click();
    await expect(overlay.getByRole('button', { name: '发送', exact: true })).toBeVisible();
    await expect(overlay.getByRole('alert')).toHaveCount(0);
    await expect(said).toHaveText('从前有座山');
    reply?.destroy(); reply = undefined;

    const second = await overlay.evaluate(() => window.deskpet.character.getState());
    expect(second.bubbleSessionId).toBe(first.bubbleSessionId);
    const history = await page.evaluate(id => window.deskpet.chat.listMessages(id), first.bubbleSessionId!);
    expect(history.map(message => [message.role, message.status])).toEqual([['user', 'complete'], ['assistant', 'complete'], ['user', 'complete'], ['assistant', 'cancelled']]);

    await box.press('Escape');
    await expect(overlay.locator('.desk-composer')).toHaveCount(0);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/main_window/'))!.isVisible())).toBe(false);
    expect(errors).toEqual([]);
  } finally { await app?.close(); server.closeAllConnections(); server.close(); await rm(profile, { recursive: true, force: true }); }
});
