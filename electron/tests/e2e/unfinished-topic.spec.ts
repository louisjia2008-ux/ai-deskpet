import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerRecentSummary, isRecentSummary } from './support/recent-summary';

// Synthetic encrypted profile, clock and loopback provider. Exercise the real chat IPC, host and React console.
// eslint-disable-next-line no-empty-pattern
test('asks about an explicit promise once in a later conversation and keeps the local card out of its provider request', async ({}) => {
  const dir = await mkdtemp(join(tmpdir(), 'deskpet-topic-e2e-'));
  const entry = join(dir, 'boot.cjs');
  const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const server = createServer((request, response) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"data":[{"id":"fixture"}]}'); return;
    }
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof requests[number];
      if (isRecentSummary(body)) { answerRecentSummary(response); return; }
      requests.push(body);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: {"choices":[{"delta":{"content":"合成回答。"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
  });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing fixture address');
    await writeFile(entry, [
      "const { safeStorage } = require('electron'); safeStorage.isEncryptionAvailable=()=>true; safeStorage.encryptString=s=>Buffer.from(s); safeStorage.decryptString=b=>b.toString();",
      "const RealDate=Date; let time=RealDate.parse('2026-12-03T04:00:00Z'); global.__setTopicTime=at=>time=RealDate.parse(at);",
      "global.Date=new Proxy(RealDate,{construct:(t,args)=>Reflect.construct(t,args.length?args:[time]),get:(t,k)=>k==='now'?()=>time:Reflect.get(t,k)});",
      'require(' + JSON.stringify(join(process.cwd(), '.webpack', process.arch, 'main/index.js')) + ');',
    ].join('\n'));
    app = await electron.launch({ args: [entry], env: { ...process.env, TZ: 'Asia/Shanghai', NODE_ENV: 'test', DESKPET_E2E_USER_DATA: join(dir, 'profile') } });
    await expect.poll(() => app!.windows().some(page => page.url().includes('/main_window/'))).toBe(true);
    const page = app.windows().find(page => page.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    await page.evaluate(async baseUrl => {
      await window.deskpet.app.setLocale('zh-CN');
      await window.deskpet.providers.upsert({ id: crypto.randomUUID(), kind: 'lm-studio', name: 'Synthetic topic fixture',
        baseUrl, model: 'fixture', enabled: true, supportsTools: false, localExecutionConfirmed: true, contextWindowTokens: 16384 });
    }, `http://127.0.0.1:${address.port}/v1`);
    const startChat = () => page.locator('nav').getByRole('button', { name: '新建对话', exact: true }).click();
    const send = async (text: string, count: number) => {
      const field = page.locator('.composer textarea');
      await field.fill(text); await field.press('Enter');
      await expect(page.locator('.message.assistant[data-status="complete"]')).toHaveCount(count);
    };
    await startChat();
    await send('我周六打完球回来和你讲', 1);
    await app.evaluate(({ BrowserWindow }) => {
      (globalThis as unknown as { __setTopicTime(at: string): void }).__setTopicTime('2026-12-05T12:00:00Z');
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/main_window/'))!.focus();
    });
    // A completed greeting while the chat view is closed cannot spend the single follow-up.
    await page.locator('nav').getByRole('button', { name: '设置', exact: true }).click();
    const hiddenSession = await page.evaluate(async () => {
      const session = (await window.deskpet.chat.listSessions()).find(item => item.title.includes('周六打完球'))!;
      const providers = await window.deskpet.providers.list();
      await window.deskpet.chat.send({ sessionId: session.id, providerId: providers.find(item => item.name === 'Synthetic topic fixture')!.id, content: '晚上好' });
      return session.id;
    });
    await expect.poll(() => page.evaluate(async id => (await window.deskpet.chat.listMessages(id)).at(-1)?.status, hiddenSession)).toBe('complete');
    await startChat();
    await send('我回来了', 1);
    const card = page.getByText('上回你说「我周六打完球」，后来怎么样啦？', { exact: true });
    await expect(card).toBeVisible();
    const greeting = requests.find(body => body.messages.at(-1)?.content === '我回来了');
    expect(greeting).toBeDefined();
    expect(JSON.stringify(greeting)).not.toContain('打完球');
    await page.getByRole('button', { name: '接着讲' }).click();
    await expect(page.locator('.composer textarea')).toHaveValue('说到上次那件事（我周六打完球），');
    expect(requests.some(body => body.messages.at(-1)?.content.startsWith('说到上次那件事'))).toBe(false);
    await send('你好呀', 2);
    await expect(card).toHaveCount(0);
  } finally {
    await app?.close();
    server.closeAllConnections(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
