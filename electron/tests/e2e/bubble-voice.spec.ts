import { expect, test, _electron as electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Hardware, ASR and the local model are fixtures. The app handles each turn, writes history
// and delivers its reply through the same character IPC used in the daily app.
// eslint-disable-next-line no-empty-pattern
test('record, review and answer twice in the overlay without opening the console', async ({}) => {
  const profile = await mkdtemp(join(tmpdir(), 'deskpet-bubble-voice-'));
  const runtime = join(profile, 'fixture-asr');
  await mkdir(join(runtime, '.venv/bin'), { recursive: true });
  await mkdir(join(runtime, 'hf/hub/models--mlx-community--Qwen3-ASR-1.7B-8bit/snapshots'), { recursive: true });
  const recognizer = `#!${process.execPath}
const lines = require('node:readline').createInterface({ input: process.stdin });
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
lines.on('line', line => {
  const { id, pcm, rate } = JSON.parse(line);
  const valid = rate === 16000 && Buffer.from(pcm, 'base64').length >= 8000;
  process.stdout.write(JSON.stringify({ id, text: valid ? '刚才那杆打得好远' : '' }) + '\\n');
});`;
  await writeFile(join(runtime, '.venv/bin/python'), recognizer, { mode: 0o755 });
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      if (request.url?.endsWith('/chat/completions')) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '我听见了，球落在哪里啦？' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
      } else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(request.url?.endsWith('/api/show') ? { model_info: {} } : { data: [{ id: 'fixture' }] }));
      }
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
    const page = app.windows().find(page => page.url().includes('/main_window/'))!;
    const overlay = app.windows().find(page => page.url().includes('/overlay_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    await app.evaluate(({ dialog, systemPreferences }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      // Simulate the OS grant. The renderer uses a generated WebAudio stream below.
      systemPreferences.askForMediaAccess = async type => type === 'microphone';
    }, runtime);
    await page.evaluate(async baseUrl => {
      await window.deskpet.character.chooseVoiceFolder();
      const id = crypto.randomUUID();
      await window.deskpet.providers.upsert({ id, kind: 'ollama', name: 'Bubble fixture', baseUrl, model: 'fixture', enabled: true, supportsTools: false, localExecutionConfirmed: true, contextWindowTokens: 16384 });
      await window.deskpet.providers.select(id);
      await window.deskpet.app.setLocale('zh-CN');
      await window.deskpet.app.setOverlayVisible(true);
      await window.deskpet.character.setBubble('合成语音入口');
    }, `http://127.0.0.1:${address.port}/v1`);
    expect((await overlay.evaluate(() => window.deskpet.speech!.status())).autoSend).toBe(false);
    await expect(overlay.evaluate(() => window.deskpet.speech!.transcribe('AAAA'))).rejects.toThrow(/asr.cancelled/u);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/main_window/'))!.hide();
    });
    await overlay.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
        const context = new window.AudioContext();
        await context.resume();
        const oscillator = context.createOscillator(), output = context.createMediaStreamDestination();
        oscillator.connect(output); oscillator.start();
        return output.stream;
      } });
    });
    const record = async (text: string): Promise<void> => {
      const microphone = overlay.getByRole('button', { name: '按住说话' });
      const bounds = await microphone.boundingBox();
      if (!bounds) throw new Error('Microphone has no bounds');
      await overlay.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await overlay.mouse.down();
      await expect(overlay.getByRole('button', { name: /结束录音/u })).toBeVisible();
      // The other renderer can neither consume nor cancel the overlay's audio reservation.
      await expect(page.evaluate(() => window.deskpet.speech!.transcribe('AAAA'))).rejects.toThrow(/asr.cancelled/u);
      await page.evaluate(() => window.deskpet.speech!.cancel());
      // The WebAudio callback supplies an actual chunk before release.
      await overlay.waitForTimeout(550);
      await overlay.mouse.up();
      await expect(overlay.getByRole('textbox', { name: '语音草稿' })).toHaveValue(text);
    };
    await record('刚才那杆打得好远');
    expect(await page.evaluate(async () => (await window.deskpet.chat.listSessions()).filter(s => s.title === '桌面语音'))).toHaveLength(0);
    await overlay.getByRole('button', { name: '发送', exact: true }).click();
    await expect(overlay.locator('.speech-bubble-text')).toContainText('球落在哪里');
    await expect(overlay.getByRole('textbox', { name: '语音草稿' })).toHaveCount(0);
    const first = await overlay.evaluate(() => window.deskpet.character.getState());
    expect(first.bubbleSessionId).toBeTruthy();
    await record('刚才那杆打得好远');
    await overlay.getByRole('textbox', { name: '语音草稿' }).fill('/help');
    await overlay.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(async () => (await overlay.evaluate(() => window.deskpet.character.getState())).bubbleRevision).toBeGreaterThan(first.bubbleRevision!);
    const second = await overlay.evaluate(() => window.deskpet.character.getState());
    expect(second.bubbleSessionId).toBe(first.bubbleSessionId);
    const history = await page.evaluate(id => window.deskpet.chat.listMessages(id), first.bubbleSessionId!);
    expect(history.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/main_window/'))!.isVisible())).toBe(false);
    await expect(overlay.evaluate(revision => window.deskpet.character.replyToBubble(revision, '/help'), first.bubbleRevision!)).rejects.toThrow(/sessionUnavailable/u);
  } finally { await app?.close(); server.close(); await rm(profile, { recursive: true, force: true }); }
});
