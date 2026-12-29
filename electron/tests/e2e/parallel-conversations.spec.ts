import { expect, test, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerHandover, handOverIn, isHandover } from './support/background-task';
import { answerRecentSummary, isRecentSummary } from './support/recent-summary';

interface Body { messages: Array<{ role: string; content?: unknown }>; tools?: Array<{ function: { name: string; description: string } }> }
const chunk = (response: ServerResponse, choice: object): void => { response.write(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`); };
const end = (response: ServerResponse, choice: object): void => { chunk(response, choice); response.end('data: [DONE]\n\n'); };

// eslint-disable-next-line no-empty-pattern
test('the owner can leave a reply, talk elsewhere, tidy up and come back to every word', async ({}, info) => {
  test.setTimeout(150_000);
  const profile = await mkdtemp(join(tmpdir(), 'deskpet-parallel-'));
  const held = new Map<string, ServerResponse>(), wires: string[] = [];
  const server = createServer((request, response) => {
    let raw = ''; request.on('data', (part: Buffer) => { raw += part.toString(); });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(request.url?.endsWith('/api/show') ? { model_info: {} } : { data: [{ id: 'fixture' }] })); return;
      }
      const body = JSON.parse(raw) as Body;
      if (isRecentSummary(body)) { answerRecentSummary(response); return; }
      if (isHandover(body)) { answerHandover(response, body); return; }
      const asked = String(body.messages.filter(message => message.role === 'user').at(-1)?.content ?? '');
      wires.push(asked);
      response.writeHead(200, { 'content-type': 'text/event-stream' }); response.flushHeaders();
      if (asked.startsWith('慢慢讲')) { held.set('slow', response); chunk(response, { delta: { content: '前半句，' } }); return; }
      if (asked.includes('TASK_GOAL')) { held.set('task', response); chunk(response, { delta: { content: '先找资料。' } }); return; }
      if (asked.startsWith('读个网页') && body.messages.at(-1)?.role !== 'tool') {
        const tool = body.tools!.find(item => item.function.description.startsWith('Read HTTPS page.'))!;
        end(response, { delta: { tool_calls: [{ index: 0, id: 'read', type: 'function', function: { name: tool.function.name, arguments: '{"url":"https://fixture.example/"}' } }] }, finish_reason: 'tool_calls' }); return;
      }
      end(response, { delta: { content: `答：${asked}` }, finish_reason: 'stop' });
    });
  });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    app = await electron.launch({ args: [join(process.cwd(), '.webpack', process.arch, 'main/index.js')], env: { ...process.env, NODE_ENV: 'test', DESKPET_E2E_USER_DATA: profile } });
    await expect.poll(() => app!.windows().some(item => item.url().includes('/main_window/'))).toBe(true);
    const page: Page = app.windows().find(item => item.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    const seeded = await page.evaluate(async baseUrl => {
      const id = crypto.randomUUID();
      await window.deskpet.providers.upsert({ id, kind: 'ollama', name: 'Fixture', baseUrl, model: 'fixture', enabled: true, supportsTools: true, localExecutionConfirmed: true, contextWindowTokens: 65536 });
      await window.deskpet.providers.select(id);
      await window.deskpet.app.setLocale('zh-CN');
      const make = (title: string) => window.deskpet.chat.createSession({ title, kind: 'normal' });
      const old = [];
      for (let index = 1; index <= 7; index += 1) old.push((await make(`旧对话${index}`)).id);
      await make('周末去哪儿玩比较好'); await make('周末去哪儿玩比较好');
      return { provider: id, old, web: (await make('网页')).id, fast: (await make('闲聊')).id, slow: (await make('长文')).id };
    }, `http://127.0.0.1:${address.port}/v1`);
    await page.reload(); await expect(page.locator('.app-shell')).toBeVisible();
    const row = (id: string) => page.locator(`[data-session-id="${id}"]`), box = page.locator('.composer textarea');
    const open = async (id: string): Promise<void> => { await row(id).locator('.session-item').click(); await expect(row(id).locator('.session-item')).toHaveClass(/current/u); };
    const say = async (text: string): Promise<void> => { await box.fill(text); await page.getByRole('button', { name: '发送', exact: true }).click(); };
    const answer = page.locator('.message.assistant');

    await open(seeded.slow); await say('慢慢讲一个故事');
    await expect(answer).toContainText('前半句，'); await expect(row(seeded.slow)).toHaveAttribute('data-run', 'running');
    await expect(row(seeded.slow).locator('.conversation-menu-trigger')).toBeDisabled();

    // Somewhere else: its own words, its own draft, its own answer.
    await box.fill('给长文的草稿'); await open(seeded.fast);
    await expect(answer).toHaveCount(0); await expect(box).toHaveValue(''); await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
    chunk(held.get('slow')!, { delta: { content: '后半句' } });
    await expect(page.locator('.message-list')).not.toContainText('后半句');
    // This model runs on this machine, which does one thing at a time, and the second reply says so.
    await say('你好'); await expect(answer).toContainText('轮到就开始'); await expect(row(seeded.fast)).toHaveAttribute('data-run', 'running');

    // Coming back shows every word, the draft, and a reply that is still going.
    await open(seeded.slow);
    await expect(answer).toContainText('前半句，后半句'); await expect(box).toHaveValue('给长文的草稿');
    await expect(page.getByRole('button', { name: '停止', exact: true })).toBeEnabled();
    end(held.get('slow')!, { delta: { content: '，完。' }, finish_reason: 'stop' });
    await expect(answer).toContainText('前半句，后半句，完。'); await expect(row(seeded.slow)).not.toHaveAttribute('data-run', /./u);
    // The other one took its turn meanwhile, and the list says there is something new.
    await expect(row(seeded.fast)).toHaveAttribute('data-run', 'unread');
    await open(seeded.fast); await expect(answer).toContainText('答：你好'); await expect(row(seeded.fast)).not.toHaveAttribute('data-run', /./u);

    // The owner asked to be asked before anything is looked up.
    await page.evaluate(() => window.deskpet.owner!.set({ setting: 'ask-before-web', value: 'on' }));
    // One waits for a yes and says so from the list, while another is being written.
    await open(seeded.web); await say('读个网页'); await expect(page.locator('.chat-approval')).toBeVisible();
    await open(seeded.slow); await box.fill(''); await say('慢慢讲第二个故事'); await expect(answer.last()).toContainText('前半句，');
    await open(seeded.fast);
    await expect(page.locator('.chat-approval')).toHaveCount(0);
    await expect(row(seeded.web)).toHaveAttribute('data-run', 'waiting'); await expect(row(seeded.web)).toContainText('等你确认');
    await page.screenshot({ path: info.outputPath('parallel.png'), animations: 'disabled' });

    // Tidying another conversation does not have to wait.
    await row(seeded.fast).hover(); await row(seeded.fast).locator('.conversation-menu-trigger').click();
    await page.getByRole('menuitem', { name: '重命名对话', exact: true }).click();
    await page.getByRole('dialog').getByRole('textbox', { name: '标题' }).fill('改过名的闲聊');
    await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
    await expect(row(seeded.fast)).toContainText('改过名的闲聊');

    end(held.get('slow')!, { delta: { content: '完。' }, finish_reason: 'stop' });
    await expect(row(seeded.slow)).toHaveAttribute('data-run', 'unread');
    await open(seeded.web); await page.locator('.chat-approval').getByRole('button', { name: '拒绝', exact: true }).click();
    await expect(row(seeded.web)).not.toHaveAttribute('data-run', /running|waiting/u);

    // A background task's steps open beside the list, not in it, and leave through the card.
    const task = await handOverIn(page, { goal: 'TASK_GOAL 比较两份资料', providerId: seeded.provider, model: 'fixture' });
    const origin = task.origin!.sessionId;
    await open(origin); await page.locator('.message .research-card').getByRole('button', { name: '看过程', exact: true }).click();
    const steered = page.locator('.composer-region > .research-card');
    await expect(steered).toBeVisible(); await expect(box).toHaveCount(0);
    await expect(row(task.sessionId!)).toHaveCount(0); await expect(row(origin).locator('.session-item')).toHaveClass(/current/u);
    await page.screenshot({ path: info.outputPath('task-steps.png'), animations: 'disabled' });
    await steered.getByRole('button', { name: '回到聊天', exact: true }).click(); await expect(box).toBeVisible();

    // Many at once, while the task still runs.
    await page.getByRole('button', { name: /^全部 \d+ 个对话$/u }).click();
    await expect(page.getByRole('heading', { name: '管理对话' })).toBeVisible();
    await expect(page.locator('.conversation-list')).not.toContainText('TASK_GOAL 比较');
    await page.getByRole('searchbox').fill('旧对话'); await expect(page.locator('.conversation-row')).toHaveCount(7);
    await page.getByRole('button', { name: '批量整理', exact: true }).click(); await page.getByRole('button', { name: '全选', exact: true }).click();
    await expect(page.getByText('已选 7 个', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('tidy.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '归档对话', exact: true }).click();
    await expect(page.locator('.conversation-row')).toHaveCount(0);
    expect((await page.evaluate(() => window.deskpet.chat.listSessions({ scope: 'archived' }))).map(item => item.id).sort()).toEqual([...seeded.old].sort());
    expect(wires.filter(item => item.startsWith('慢慢讲'))).toHaveLength(2);
  } finally { await app?.close(); server.closeAllConnections(); server.close(); await rm(profile, { recursive: true, force: true }); }
});

// eslint-disable-next-line no-empty-pattern
test('one conversation at a time uses her browser, and the other is told to wait', async ({}) => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(join(tmpdir(), 'deskpet-one-browser-')), told: Array<Record<string, unknown>> = [];
  const server = createServer((request, response) => {
    let raw = ''; request.on('data', (part: Buffer) => { raw += part.toString(); });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(request.url?.endsWith('/api/show') ? { model_info: {} } : { data: [{ id: 'fixture' }] })); return;
      }
      const body = JSON.parse(raw) as Body;
      if (isRecentSummary(body)) { answerRecentSummary(response); return; }
      const start = body.messages.map(message => message.role).lastIndexOf('user'), asked = String(body.messages[start]?.content ?? '');
      const results = body.messages.slice(start + 1).filter(message => message.role === 'tool');
      const go = (url: string) => ({ tool: 'Open a site in her browser.', input: { url } }), look = { tool: 'Look at the page.', input: {} };
      const step = [{ tool: 'Load more tools.', input: { group: 'browser' } }, ...(asked.startsWith('办事') ? [go('https://one.example.com/'), go('https://two.example.com/')] : [look])][results.length];
      if (!step && !asked.startsWith('办事')) told.push(JSON.parse(String(results.at(-1)!.content)) as Record<string, unknown>);
      const tool = step && body.tools!.find(item => item.function.description.startsWith(step.tool))!;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      end(response, step ? { delta: { tool_calls: [{ index: 0, id: `call-${results.length}`, type: 'function', function: { name: tool!.function.name, arguments: JSON.stringify(step.input) } }] }, finish_reason: 'tool_calls' }
        : { delta: { content: `答：${asked}` }, finish_reason: 'stop' });
    });
  });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    app = await electron.launch({ args: [join(process.cwd(), '.webpack', process.arch, 'main/index.js')], env: { ...process.env, NODE_ENV: 'test', DESKPET_E2E_USER_DATA: profile } });
    await app.evaluate(({ session }) => {
      const dns = process.getBuiltinModule('node:dns/promises') as unknown as { lookup: unknown }, original = dns.lookup as (...args: unknown[]) => unknown;
      dns.lookup = (name: string, ...rest: unknown[]) => name.endsWith('example.com') ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : original(name, ...rest);
      session.fromPartition('persist:companion-browser').protocol.handle('https', request => new Response(`<title>${new URL(request.url).hostname}</title><p>page</p>`, { headers: { 'content-type': 'text/html' } }));
    });
    await expect.poll(() => app!.windows().some(item => item.url().includes('/main_window/'))).toBe(true);
    const page = app.windows().find(item => item.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible();
    const ids = await page.evaluate(async baseUrl => {
      const id = crypto.randomUUID();
      await window.deskpet.providers.upsert({ id, kind: 'ollama', name: 'Fixture', baseUrl, model: 'fixture', enabled: true, supportsTools: true, localExecutionConfirmed: true, contextWindowTokens: 65536 });
      await window.deskpet.providers.select(id); await window.deskpet.app.setLocale('zh-CN');
      return { other: (await window.deskpet.chat.createSession({ title: '另一个', kind: 'normal' })).id, busy: (await window.deskpet.chat.createSession({ title: '办事', kind: 'normal' })).id };
    }, `http://127.0.0.1:${address.port}/v1`);
    await page.reload(); await expect(page.locator('.app-shell')).toBeVisible();
    const open = (id: string) => page.locator(`[data-session-id="${id}"] .session-item`).click();
    const say = async (text: string): Promise<void> => { await page.locator('.composer textarea').fill(text); await page.getByRole('button', { name: '发送', exact: true }).click(); };
    const allow = page.locator('.chat-approval').getByRole('button').first(), answer = page.locator('.message.assistant').last();
    await open(ids.busy); await say('办事：两个网站');
    await expect(page.locator('.chat-approval')).toContainText('one.example.com'); await allow.click();
    await expect(page.locator('.chat-approval')).toContainText('two.example.com');
    await open(ids.other); await say('看一眼网页'); await expect(answer).toContainText('答：看一眼网页');
    expect(told).toMatchObject([{ ok: false, reason: 'in-use' }]);
    await open(ids.busy); await allow.click(); await expect(answer).toContainText('答：办事');
    await open(ids.other); await say('再看一眼'); await expect(answer).toContainText('答：再看一眼');
    expect(told[1]).toMatchObject({ title: 'two.example.com' });
  } finally { await app?.close(); server.closeAllConnections(); server.close(); await rm(profile, { recursive: true, force: true }); }
});
