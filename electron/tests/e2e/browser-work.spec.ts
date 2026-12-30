import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerRecentSummary, isRecentSummary } from './support/recent-summary';

type Part = { type: string; text?: string; image_url?: { url: string } };
type Seen = { at: string; args?: string[]; body?: { messages: Array<{ role: string; content: string | Part[] }>; grammar?: string } };

/** Stands in for llama-server. It does what a careful reader of the numbered page would do. */
const fakeEngine = (log: string): string => `
const fs = require('node:fs'), http = require('node:http');
const write = line => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(line) + '\\n');
write({ at: 'start', args: process.argv.slice(2) });
const words = message => typeof message.content === 'string' ? message.content : message.content.map(part => part.text ?? '').join('\\n');
const next = body => {
  const all = body.messages.map(words).join('\\n'), last = words(body.messages.at(-1));
  const at = name => (all.match(new RegExp('\\\\[(\\\\d+)\\\\][☐☑]?' + name, 'gu')) ?? []).at(-1)?.match(/\\d+/)[0];
  if (/先只看任务/u.test(last)) return /任务：约/u.test(last) ? '办事' : '查看';
  if (/什么图标/u.test(last)) return '图标：下一个';
  if (/任务的一步|无关？/u.test(last)) return '任务的一步';
  if (/告诉主人/u.test(last)) return '周日开到 18:00。';
  if (/给出来了吗/u.test(last)) return /18:00/u.test(all) ? '给出来了' : '没有给出来';
  if (/查周日/u.test(all)) return /18:00/u.test(all) ? '完成' : '点 ' + at('〔图标');
  if (!/＝小林/u.test(all)) return '写 ' + at('姓名') + ' 小林';
  if (!/＝下午/u.test(all)) return '选 ' + at('时段') + ' 下午';
  return '点 ' + at('提交预约');
};
http.createServer((request, response) => {
  let text = ''; request.on('data', part => { text += part; }); request.on('end', () => {
    const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.url === '/health') return json(200, { status: 'ok' });
    if (request.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) return json(401, {});
    if (request.url === '/props' || request.url.includes('/slots/')) { if (request.url.includes('save')) write({ at: 'save' }); return json(200, {}); }
    if (request.url === '/v1/models') return json(200, { data: [{ id: 'Fixture' }] });
    const body = JSON.parse(text); write({ at: 'chat', body });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: next(body) }, finish_reason: 'stop' }] }) + '\\n\\ndata: [DONE]\\n\\n');
  });
}).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
`;

const SITE = `<!doctype html><meta charset="utf-8"><title>合成预约</title><h1>城南练习场内部页</h1>
<p><button style="border:0" onclick="document.getElementById('hours').textContent='周日 9:00–18:00'"><svg width="20" height="20" viewBox="0 0 20 20" stroke="#333" fill="none"><path d="M7 3l7 7-7 7"/></svg></button></p><p id="hours">周六 9:00–21:00</p>
<p><label>姓名 <input id="who"></label> <label>时段 <select id="slot"><option>上午</option><option>下午</option></select></label></p>
<form method="post" onsubmit="event.preventDefault();fetch('/submit',{method:'POST'})"><button>提交预约</button></form>`;

// eslint-disable-next-line no-empty-pattern
test('the model on this Mac does a whole task in her browser; the chat model only hears how it went', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'deskpet-browser-work-')), folder = join(root, 'my model'), log = join(root, 'engine.log');
  await mkdir(join(folder, 'engine'), { recursive: true }); await mkdir(join(folder, 'model'));
  await writeFile(join(folder, 'model', 'Fixture-Q4.gguf'), 'weights'); await writeFile(join(folder, 'model', 'mmproj-Fixture.gguf'), 'eyes');
  await writeFile(join(root, 'engine.cjs'), fakeEngine(log));
  await writeFile(join(folder, 'engine', 'llama-server'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, 'engine.cjs'))} "$@"\n`);
  await chmod(join(folder, 'engine', 'llama-server'), 0o755);
  const seen = async (): Promise<Seen[]> => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Seen);

  // The chat model lives elsewhere. Whatever it is sent has left this Mac.
  const sent: string[] = [], results: Array<Record<string, unknown>> = [], steps: Array<{ tool: string; input: object } | string> = [], offered: string[][] = [];
  const cloud = createServer((request, response) => {
    let raw = ''; request.on('data', (part: Buffer) => { raw += part.toString(); });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(request.url?.endsWith('/api/show') ? { model_info: {} } : { data: [{ id: 'fixture' }] })); return; }
      const body = JSON.parse(raw) as { messages: Array<{ role: string; content?: unknown }>; tools?: Array<{ function: { name: string; description: string } }> };
      if (isRecentSummary(body)) { answerRecentSummary(response); return; }
      sent.push(raw); offered.push((body.tools ?? []).map(tool => tool.function.description));
      const last = body.messages.at(-1);
      if (last?.role === 'tool') results.push(JSON.parse(String(last.content)) as Record<string, unknown>);
      const step = steps.shift() ?? 'NO_STEP', tool = typeof step === 'string' ? undefined : body.tools?.find(item => item.function.description.startsWith(step.tool));
      const choice = typeof step === 'string' || !tool ? { delta: { content: typeof step === 'string' ? step : `NOT_OFFERED ${step.tool}` }, finish_reason: 'stop' }
        : { delta: { tool_calls: [{ index: 0, id: `call-${sent.length}`, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify(step.input) } }] }, finish_reason: 'tool_calls' };
      response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>(resolve => cloud.listen(0, '127.0.0.1', resolve));
  const address = cloud.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [join(process.cwd(), '.webpack', process.arch, 'main/index.js')], env: { ...process.env, NODE_ENV: 'test', DESKPET_E2E_USER_DATA: join(root, 'profile') } });
    await app.evaluate(({ session, dialog }, [home, chosen]) => {
      const host = globalThis as { siteCalls?: string[] }; host.siteCalls = [];
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen!] });
      const dns = process.getBuiltinModule('node:dns/promises') as unknown as { lookup: unknown }, original = dns.lookup as (...args: unknown[]) => unknown;
      dns.lookup = (name: string, ...rest: unknown[]) => name.endsWith('example.com') ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : original(name, ...rest);
      session.fromPartition('persist:companion-browser').protocol.handle('https', request => { host.siteCalls!.push(`${request.method} ${new URL(request.url).pathname}`);
        return new Response(home, { headers: { 'content-type': 'text/html; charset=utf-8' } }); });
    }, [SITE, folder]);
    await expect.poll(() => app!.windows().some(item => item.url().includes('/main_window/'))).toBe(true);
    const page = app.windows().find(item => item.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    await page.evaluate(async baseUrl => {
      const id = crypto.randomUUID();
      await window.deskpet.providers.upsert({ id, kind: 'ollama', name: 'Fixture', baseUrl, model: 'fixture', enabled: true, supportsTools: true, localExecutionConfirmed: true, contextWindowTokens: 65536 });
      await window.deskpet.providers.select(id); await window.deskpet.app.setLocale('zh-CN');
    }, `http://127.0.0.1:${address.port}/v1`);
    await page.reload(); await expect(page.locator('.app-shell')).toBeVisible();
    await page.locator('nav').getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('tab', { name: '模型服务', exact: true }).click();
    const panel = page.getByRole('region', { name: '她自己的本机模型' });
    await panel.getByRole('button', { name: '选择文件夹' }).click();
    await expect(panel.getByRole('checkbox', { name: /让它操作她的浏览器/u })).toBeChecked(); await expect(panel.getByText('这个模型也能看图。', { exact: false })).toBeVisible();
    await panel.screenshot({ path: info.outputPath('local-engine-browser.png') });

    const say = async (text: string): Promise<void> => { await page.locator('.composer textarea').fill(text); await page.getByRole('button', { name: '发送', exact: true }).click(); };
    const said = (text: string) => page.locator('.message.assistant').getByText(text, { exact: true });
    await page.locator('nav').getByRole('button', { name: '聊天', exact: true }).click();
    const discover = { tool: 'Load more tools.', input: { group: 'browser' } }, work = (input: object) => ({ tool: 'Do something in her browser.', input });
    steps.push(discover, work({ task: '查周日开到几点', url: 'https://range.example.com/' }), '周日开到六点。');
    await say('帮我看看 range.example.com 周日开到几点');
    const approval = page.locator('.chat-approval');
    await expect(approval).toContainText('查周日开到几点'); await expect(approval).toContainText('网页只由本机模型看');
    await page.screenshot({ path: info.outputPath('browser-work-approval.png'), animations: 'disabled' });
    await approval.getByRole('button').first().click();
    await expect(said('周日开到六点。')).toBeVisible({ timeout: 60_000 });
    expect(results.at(-1)).toMatchObject({ done: true, found: '周日开到 18:00。', did: ['点了「下一个」'], url: 'https://range.example.com/' });
    expect(offered[1]!.some(text => text.startsWith('Click on the page.'))).toBe(false);

    // The same site needs no second yes. The last click stays the owner's, and the window shows which one it is.
    steps.push(discover, work({ task: '约周日下午，姓名小林' }), '填好了，“提交预约”留给你点。');
    await say('那帮我约周日下午，写小林'); await expect(said('填好了，“提交预约”留给你点。')).toBeVisible({ timeout: 60_000 });
    expect(results.at(-1)).toMatchObject({ done: false, reason: 'owner-step', step: 'commit', name: '提交预约', did: ['姓名填了「小林」', '时段选了「下午」'] });
    const site = app.windows().find(item => item.url().startsWith('https://range.example.com'))!;
    expect(await site.evaluate(() => ['who', 'slot'].map(id => (document.getElementById(id) as HTMLInputElement).value))).toEqual(['小林', '下午']);
    await site.screenshot({ path: info.outputPath('browser-work-window.png') });
    expect(await app.evaluate(() => (globalThis as { siteCalls?: string[] }).siteCalls!.filter(call => call.startsWith('POST')))).toEqual([]);

    // Pages and pictures went to the engine alone, each answer in a fixed form, and none of it was kept.
    const engine = await seen(), chats = engine.filter(item => item.at === 'chat');
    expect(sent.join('')).not.toContain('城南练习场内部页'); expect(sent.join('')).not.toContain('image_url');
    expect(JSON.stringify(chats)).toContain('城南练习场内部页'); expect(chats.some(item => item.body!.messages.some(message => Array.isArray(message.content)))).toBe(true);
    expect(chats.filter(item => !item.body!.grammar)).toHaveLength(1);
    expect(engine[0]!.args).toContain('--mmproj'); expect(engine.some(item => item.at === 'save')).toBe(false);
    expect(await readdir(join(root, 'profile', 'local-engine', 'states')).catch(() => [])).toEqual([]);

    // Turned off, the chat model takes the steps itself, as before.
    await page.locator('nav').getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('tab', { name: '模型服务', exact: true }).click();
    await panel.getByRole('checkbox', { name: /让它操作她的浏览器/u }).click(); await expect(panel.getByRole('checkbox', { name: /让它操作她的浏览器/u })).not.toBeChecked();
    await page.locator('nav').getByRole('button', { name: '聊天', exact: true }).click();
    steps.push(discover, '好的，换我来看。'); await say('现在呢'); await expect(said('好的，换我来看。')).toBeVisible();
    expect(offered.at(-1)!.some(text => text.startsWith('Click on the page.'))).toBe(true); expect(offered.at(-1)!.some(text => text.startsWith('Do something in her browser.'))).toBe(false);
  } finally { await app?.close(); cloud.closeAllConnections(); cloud.close(); await rm(root, { recursive: true, force: true }); }
});
