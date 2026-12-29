import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Seen = { at: string; body?: { messages: Array<{ role: string; content: string }>; tools?: unknown[]; max_tokens?: number; add_generation_prompt?: boolean; reasoning_effort?: string; stream?: boolean } };

// Stands in for llama-server: logs each request, answers with a numbered reply, and writes what it read when asked to save.
const fakeEngine = (log: string): string => `
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const write = (line) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(line) + '\\n');
write({ at: 'start', pid: process.pid, host: arg('--host'), secrets: Object.keys(process.env).filter(key => /TOKEN|SECRET|OPENAI|DESKPET/u.test(key)) });
let read = 'nothing', replies = 0;
http.createServer((request, response) => {
  let text = ''; request.on('data', part => { text += part; }); request.on('end', () => {
    const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.url === '/health') return json(200, { status: 'ok' });
    if (request.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) return json(401, {});
    if (request.url === '/props') return json(200, {});
    if (request.url === '/v1/models') return json(200, { data: [{ id: 'Fixture' }] });
    const body = JSON.parse(text);
    const slot = body.filename && path.join(arg('--slot-save-path'), body.filename);
    if (request.url.endsWith('action=save')) { fs.writeFileSync(slot, read); write({ at: 'save' }); return json(200, {}); }
    if (request.url.endsWith('action=restore')) { read = fs.readFileSync(slot, 'utf8'); write({ at: 'restore', read }); return json(200, {}); }
    read = JSON.stringify(body.messages);
    if (body.max_tokens === 0) { write({ at: 'ahead', body }); return json(200, {}); }
    write({ at: 'chat', body });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    replies += 1;
    response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '第' + replies + '次回答。' }, finish_reason: 'stop' }] }) + '\\n\\ndata: [DONE]\\n\\n');
  });
}).listen(Number(arg('--port')), '127.0.0.1');
process.on('SIGTERM', () => { write({ at: 'stop' }); process.exit(0); });
`;

// eslint-disable-next-line no-empty-pattern
test('her own model wakes for a message, reads the next one ahead word for word, and leaves nothing readable behind', async ({}) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'deskpet-engine-e2e-'));
  const profile = join(root, 'profile'), folder = join(root, 'my model'), log = join(root, 'engine.log');
  await mkdir(join(folder, 'engine'), { recursive: true }); await mkdir(join(folder, 'model'));
  await writeFile(join(folder, 'model', 'Fixture-Q4.gguf'), 'weights');
  await writeFile(join(root, 'engine.cjs'), fakeEngine(log));
  await writeFile(join(folder, 'engine', 'llama-server'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, 'engine.cjs'))} "$@"\n`);
  await chmod(join(folder, 'engine', 'llama-server'), 0o755);
  const seen = async (): Promise<Seen[]> => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Seen);
  const count = async (at: string): Promise<number> => (await seen()).filter(item => item.at === at).length;
  let application: ElectronApplication | undefined;
  try {
    application = await electron.launch({ args: [join(process.cwd(), '.webpack', process.arch, 'main/index.js')], env: { ...process.env, NODE_ENV: 'test', DESKPET_E2E_USER_DATA: profile } });
    await expect.poll(() => application!.windows().some((window) => window.url().includes('/main_window/'))).toBe(true);
    const page: Page = application.windows().find((window) => window.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    await application.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] }); }, folder);
    await page.evaluate(() => window.deskpet.app.setLocale('zh-CN'));
    await page.reload(); await expect(page.locator('.app-shell')).toBeVisible();
    await page.locator('nav').getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '模型服务', exact: true }).click();
    const panel = page.getByRole('region', { name: '她自己的本机模型' });
    await expect(panel.getByText('请选择文件夹，或接上它所在的硬盘。')).toBeVisible();
    await panel.getByRole('button', { name: '选择文件夹' }).click();
    await expect(panel.getByText('准备好了，现在不占内存')).toBeVisible();
    await expect(panel.getByText('模型: Fixture-Q4')).toBeVisible();
    await panel.screenshot({ path: test.info().outputPath('local-engine.png') });
    expect(await count('start')).toBe(0);
    await page.evaluate(async () => {
      const own = (await window.deskpet.providers.list()).find(item => item.name === '她自己的本机模型')!;
      await window.deskpet.providers.select(own.id);
    });
    await page.reload(); await expect(page.locator('.app-shell')).toBeVisible();

    const composer = page.locator('.composer textarea');
    for (const [index, words] of ['今天过得怎么样', '我刚吃完饭', '晚点想去散步', '你觉得去哪里好', '好，那就去江边'].entries()) {
      await composer.fill(words); await composer.press('Enter');
      await expect(page.locator('.chat-reply').last()).toContainText(`第${index + 1}次回答。`);
      await expect.poll(() => count('ahead')).toBe(index + 1);
    }
    const all = await seen(), chats = all.filter(item => item.at === 'chat').map(item => item.body!), ahead = all.filter(item => item.at === 'ahead').map(item => item.body!);
    expect(all.filter(item => item.at === 'start')).toEqual([expect.objectContaining({ host: '127.0.0.1', secrets: [] })]);
    expect(chats[0]).toMatchObject({ stream: true });
    for (const [index, start] of ahead.slice(0, -1).entries()) {
      expect(start).toMatchObject({ max_tokens: 0, add_generation_prompt: false });
      expect([start.reasoning_effort, start.tools]).toEqual([chats[index + 1]!.reasoning_effort, chats[index + 1]!.tools]);
      expect(start.messages.at(-1)).toMatchObject({ role: 'assistant' });
      // The whole point: the next real request begins with exactly what was read ahead.
      expect(chats[index + 1]!.messages.slice(0, start.messages.length)).toEqual(start.messages);
      expect(chats[index + 1]!.tools).toEqual(start.tools);
    }
    const pid = (all[0] as unknown as { pid: number }).pid;
    await application.close(); application = undefined;
    expect((await seen()).slice(-2).map(item => item.at)).toEqual(['save', 'stop']);
    expect(() => process.kill(pid, 0)).toThrow();
    const files = await readdir(join(profile, 'local-engine', 'states'));
    expect(files).toEqual([expect.stringMatching(/^[0-9a-f]{32}\.sealed$/u)]);
    expect((await readFile(join(profile, 'local-engine', 'states', files[0]!))).includes('江边')).toBe(false);

    // The next day she picks up where she stopped.
    application = await electron.launch({ args: [join(process.cwd(), '.webpack', process.arch, 'main/index.js')], env: { ...process.env, NODE_ENV: 'test', DESKPET_E2E_USER_DATA: profile } });
    await expect.poll(() => application!.windows().some((window) => window.url().includes('/main_window/'))).toBe(true);
    const again: Page = application.windows().find((window) => window.url().includes('/main_window/'))!;
    await expect(again.locator('.app-shell')).toBeVisible();
    await again.locator('.composer textarea').fill('我回来了'); await again.locator('.composer textarea').press('Enter');
    await expect.poll(() => count('chat')).toBe(6);
    const later = await seen(), restored = later.find(item => item.at === 'restore') as unknown as { read: string };
    expect(restored.read).toContain('江边');
  } finally { await application?.close(); await rm(root, { recursive: true, force: true }); }
});
