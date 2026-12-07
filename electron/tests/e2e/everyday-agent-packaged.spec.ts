import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { mergedDeadlineTable } from '../support/merged-deadline-table';
import { answerRecentSummary, isRecentSummary } from './support/recent-summary';

const goals = {
  todo: '记一条待办：交报告，12月15日17:00前交，现在专注25分钟。',
  file: '查两所学校的报名截止日期，把对比表保存下来。',
  schools: '查三所学校的报名截止日期，把对比表保存下来。',
  aliases: '核对三所学校的报名截止日期，保存对比表。',
  adjacentTables: '查三所学校的申请截止日期，把核实结果保存为对比表。',
  timer: '请设置一个15秒的提醒，名字叫验收计时。',
};
const csv = '学校,截止日期,来源\n合成学校,待核实,\n';
const schoolHost = 'admissions.fixture.example';
const mergedPath = '/merged-admissions';
const mergedUrl = `https://${schoolHost}${mergedPath}`;
const schoolCases = [
  { goal: goals.schools, url: `https://${schoolHost}/deadlines`, names: ['Alpha', 'Beta', 'Gamma'],
    page: 'Alpha University application deadline: 20 December 2026. No deadlines are given for Beta University or Gamma University.' },
  { goal: goals.aliases, url: `https://${schoolHost}/aliases`, names: ['Alpha University (AU)', 'Alpha University', 'AU'],
    page: 'Alpha University (AU) application deadline: 20 December 2026.\nAlpha University application deadline: 20 December 2026.\nAU application deadline: 20 December 2026.' },
  { goal: goals.adjacentTables, url: `https://${schoolHost}/open-days`, names: ['Alpha University', 'Beta University', 'Gamma University'], days: [20, 21, 22],
    page: '| School | Application deadline |\n|---|---|\n| Alpha University | 20 December 2026 |\n\n' +
      '| Name | Open day |\n|---|---|\n| Beta University | 21 December 2026 |\n| Gamma University | 22 December 2026 |' },
].map(item => ({ ...item, rows: item.names.map((name, i) => `${name},2026-12-${item.days?.[i] ?? 20},${item.url}`).join('\n') }));
const mergedCases = [
  { goal: '查三所学校的报名截止日期，把第一份对比表保存下来。', days: ['01', '02', '03'], found: 0 },
  { goal: '查三所学校的报名截止日期，把第二份对比表保存下来。', days: ['20', '21', '22'], found: 3 },
].map(item => ({ ...item, url: mergedUrl,
  rows: ['Alpha', 'Beta', 'Gamma'].map((school, i) => `${school},2026-12-${item.days[i]},${mergedUrl}`).join('\n') }));
const allCases = [...schoolCases, ...mergedCases];
const allSchoolsClaim = '三所学校的截止日期均已核实并保存';
interface Wire {
  messages: Array<{ role: string; content: string }>;
  tools?: Array<{ function: { name: string; description: string } }>;
}
function proposedTool(goal: string | undefined, toolResults: number, path: string | undefined) {
  const schools = allCases.find(item => item.goal === goal);
  if (schools && toolResults === 1) return { title: 'Write workspace file.', input: { path, content: schools.rows } };
  if (toolResults) return;
  if (schools) return { title: 'Read HTTPS page.', input: { url: schools.url } };
  switch (goal) {
    case goals.file: return { title: 'Write workspace file.', input: { path, content: csv } };
    case goals.todo: return { title: 'Save a personal to-do.', input: { title: '交报告', dueAt: '2026-12-15T17:00:00+08:00', focusMinutes: 25 } };
    case goals.timer: return { title: 'Create timer.', input: { label: '验收计时', seconds: 15 } };
    default: return undefined;
  }
}
const provider = () => createServer((request, response) => {
  if (request.method === 'GET' && request.url === mergedPath) {
    response.writeHead(200, { 'content-type': 'text/html' }); response.end(mergedDeadlineTable); return;
  }
  if (request.url?.endsWith('/models')) { response.end('{"data":[{"id":"fixture"}]}'); return; }
  const chunks: Buffer[] = []; request.on('data', chunk => chunks.push(chunk));
  request.on('end', () => {
    if (request.url === '/crawl') {
      const { urls } = JSON.parse(Buffer.concat(chunks).toString()) as { urls: string[] };
      const source = schoolCases.find(item => item.url === urls?.[0]);
      if (urls?.length !== 1 || !source) { response.writeHead(400); response.end(); return; }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ success: true, results: [{ url: source.url, status_code: 200, success: true, markdown: source.page }] })); return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Wire;
    if (isRecentSummary(body)) { answerRecentSummary(response); return; }
    const goal = body.messages.filter(message => message.role === 'user').at(-1)?.content;
    const path = body.messages.filter(message => message.role === 'system').map(message => message.content).join('\n')
      .match(/reports\/comparison-[\da-f-]{36}\.csv/u)?.[0];
    const count = body.messages.filter(message => message.role === 'tool').length;
    const proposal = proposedTool(goal, count, path);
    const call = proposal && body.tools?.find(item => item.function.description.startsWith(proposal.title));
    const delta = call ? { tool_calls: [{ index: 0, id: `fixture-call-${count}`, type: 'function', function: { name: call.function.name, arguments: JSON.stringify(proposal.input) } }] }
      : { content: allCases.some(item => item.goal === goal) ? `${allSchoolsClaim}。` : 'FIXTURE_CLAIMS_FULL_COMPLETION' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
});

// Read the real notification center in the test bundle, without prompting for permission.
const inspect = (instance: ElectronApplication, action: 'access' | 'inspect', id: string) => instance.evaluate(async (_, args) => {
  const load = process.getBuiltinModule('node:module').createRequire(process.execPath);
  const native = load(`${process.resourcesPath}/deskpet-timer.node`) as {
    run(action: string, id: string, title: string, body: string, at: number, reply: (status: string) => void): void;
  };
  return new Promise<string>(done => native.run(args.action, args.id, '', '', 0, done));
}, { action, id });

// eslint-disable-next-line no-empty-pattern
test('a signed isolated package saves approved work, reports partial evidence and reconciles a timer after quitting', async ({}, info) => {
  test.skip(process.platform !== 'darwin' || !process.env.DESKPET_PACKAGED_APP, 'Requires a built macOS candidate.');
  test.setTimeout(120_000);
  const executable = await realpath(process.env.DESKPET_PACKAGED_APP!);
  const asar = resolve(dirname(executable), '../Resources/app.asar');
  expect(createHash('sha256').update(await readFile(asar)).digest('hex')).toBe(process.env.DESKPET_EXPECTED_ASAR_SHA256);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deskpet-agent-acceptance-'))), profile = join(root, 'profile');
  await writeFile(join(root, 'isolated-candidate.json'), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate' }), { mode: 0o600 });
  const server = provider();
  let instance: ElectronApplication | undefined;
  const launch = async () => {
    const env: Record<string, string> = {};
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL']) if (process.env[key]) env[key] = process.env[key]!;
    instance = await electron.launch({ executablePath: executable, args: [`--deskpet-isolated-profile=${root}`, '--use-mock-keychain'], env });
    await instance.evaluate(({ app, Notification }, expected) => {
      if (!app.isPackaged || app.getPath('userData') !== expected.profile || app.getAppPath() !== expected.asar) throw Error('Expected isolated candidate');
      // Observe the app catch-up without showing a synthetic fallback alert. The native scheduler is real.
      const host = globalThis as { fallbackAlerts?: number }; host.fallbackAlerts = 0;
      Notification.prototype.show = function () { if (this.title === '验收计时') host.fallbackAlerts!++; };
    }, { profile, asar });
    await expect.poll(() => instance!.windows().some(page => page.url().includes('/main_window/')), { timeout: 30_000 }).toBe(true);
    const page = instance.windows().find(page => page.url().includes('/main_window/'))!;
    await expect(page.locator('.app-shell')).toBeVisible(); return page;
  };
  try {
    await new Promise<void>((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const address = server.address(); if (!address || typeof address === 'string') throw Error('No fixture port');
    let page = await launch();
    const providerId = await page.evaluate(async port => {
      const id = crypto.randomUUID(); await window.deskpet.app.setLocale('en');
      await window.deskpet.providers.upsert({ id, kind: 'lm-studio', name: 'Synthetic provider', model: 'fixture',
        baseUrl: `http://127.0.0.1:${port}/v1`, enabled: true, supportsTools: true, localExecutionConfirmed: true, contextWindowTokens: 32768 });
      await window.deskpet.providers.select(id); return id;
    }, address.port);
    const approved = async (goal: string, ...toolIds: string[]) => {
      const { id, runId } = await page.evaluate(async ({ goal, providerId }) => {
        const { id } = await window.deskpet.chat.createSession({ title: 'Synthetic work', kind: 'normal' });
        return { id, ...await window.deskpet.chat.send({ sessionId: id, content: goal, providerId }) };
      }, { goal, providerId });
      const approval = () => page.evaluate(id => window.deskpet.chat.getInteraction(id), id).then(value => value?.approval);
      for (const toolId of toolIds) {
        await expect.poll(async () => (await approval())?.toolId, { timeout: 15_000 }).toBe(toolId);
        const card = (await approval())!;
        if (toolId === 'todo.create') expect(await page.evaluate(() => window.deskpet.tasks.list())).toEqual([]);
        await page.evaluate(input => window.deskpet.chat.resolveApproval(input), { sessionId: id, runId, approvalId: card.id, decision: 'allow-once' as const });
      }
      const message = async () => (await page.evaluate(id => window.deskpet.chat.listMessages(id), id)).find(item => item.role === 'assistant');
      await expect.poll(async () => (await message())?.status, { timeout: 15_000 }).toBe('complete');
      return (await message())!;
    };
    await approved(goals.todo, 'todo.create');
    const [task] = await page.evaluate(() => window.deskpet.tasks.list());
    expect(task).toMatchObject({ title: '交报告', dueAt: '2026-12-15T09:00:00.000Z', status: 'todo' });
    expect(await page.evaluate(() => window.deskpet.tasks.stopFocus('completed'))).toMatchObject({ taskId: task!.id, plannedSeconds: 1500 });
    expect((await page.evaluate(() => window.deskpet.tasks.list()))[0]?.status).toBe('todo');
    await page.evaluate(item => window.deskpet.tasks.upsert({ id: item.id, title: item.title, notes: '', dueAt: item.dueAt, status: 'done' }), task!);
    const file = await approved(goals.file, 'workspace.write'), path = `reports/comparison-${file.id}.csv`;
    expect(file.content).toContain(path); expect(file.content).toContain('0/2');
    expect(file.content).not.toContain('FIXTURE_CLAIMS_FULL_COMPLETION');
    expect(await readFile(join(profile, 'workspace', path), 'utf8')).toBe(csv);

    // Both the crawl adapter and the direct HTML response are loopback fixtures.
    await instance!.evaluate(({ app }, fixture) => {
      if (!app.isPackaged || app.getAppPath() !== fixture.asar || app.getPath('userData') !== fixture.profile) throw Error('Expected isolated candidate');
      const dns = process.getBuiltinModule('node:dns/promises');
      const lookup = dns.lookup;
      dns.lookup = ((host: string, options: { all?: boolean }) => host === fixture.host
        ? Promise.resolve(options?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 })
        : Reflect.apply(lookup, dns, [host, options])) as typeof lookup;
      // Replace only the socket transport for the direct reader. All HTML
      // parsing, paging, approvals, evidence and disk writes run in the bundle.
      const https = process.getBuiltinModule('node:https'), http = process.getBuiltinModule('node:http');
      https.request = ((options: RequestOptions, callback: (response: IncomingMessage) => void) => {
        if (options.servername !== fixture.host || options.hostname !== '93.184.216.34' || options.path !== fixture.path ||
            options.method !== 'GET') throw Error('Unexpected direct web request in isolated candidate');
        return http.request({ hostname: '127.0.0.1', port: fixture.port, path: fixture.path, signal: options.signal }, callback);
      }) as typeof https.request;
      process.getBuiltinModule('node:module').syncBuiltinESMExports();
    }, { asar, profile, host: schoolHost, port: address.port, path: mergedPath });
    await page.evaluate(async origin => {
      const { settings } = await window.deskpet.plugins.getState();
      await window.deskpet.plugins.configure({ settings: { ...settings, web: { enabled: true, searxngUrl: origin, crawl4aiUrl: origin, maxCharacters: 4000 } } });
      await window.deskpet.app.setLocale('zh-CN');
    }, `http://127.0.0.1:${address.port}`);
    await page.locator('nav').getByRole('button', { name: '聊天', exact: true }).click();
    for (const scenario of allCases) {
      if (scenario === mergedCases[0]) await page.evaluate(async () => {
        const { settings } = await window.deskpet.plugins.getState();
        await window.deskpet.plugins.configure({ settings: { ...settings, web: { ...settings.web, enabled: false } } });
      });
      const schools = await approved(scenario.goal, 'web.read', 'workspace.write'), reportPath = `reports/comparison-${schools.id}.csv`;
      expect(await readFile(join(profile, 'workspace', reportPath), 'utf8')).toBe(scenario.rows);
      expect(schools.content).toContain(reportPath);
      await page.locator('.session-control select').selectOption(schools.sessionId);
      const reply = page.locator('.message.assistant');
      await expect(reply).toContainText(reportPath);
      const found = 'found' in scenario ? scenario.found : 1;
      if (found === 3) {
        await expect(reply).toContainText(allSchoolsClaim);
      } else {
        expect(schools.content).not.toContain(allSchoolsClaim);
        await expect(reply).toContainText(`能从引用原文对应到学校和截止日期的有： ${found}/3`);
        await expect(reply).not.toContainText(allSchoolsClaim);
      }
      if (scenario.url === mergedUrl) await info.attach(`merged-header-${found}-of-3`, {
        body: JSON.stringify({ reportPath, reply: schools.content, savedCSV: scenario.rows }), contentType: 'application/json',
      });
    }

    const permission = await inspect(instance!, 'access', randomUUID());
    const [receipt] = (await approved(goals.timer, 'timer.create')).timerReceipts ?? [];
    expect(receipt?.delivery).toBe(permission === 'allowed' ? 'system' : 'app');
    expect(await inspect(instance!, 'inspect', receipt!.timerId)).toBe(permission === 'allowed' ? 'system' : 'absent');
    await instance!.close(); instance = undefined;
    const due = Date.parse(receipt!.dueAt); expect(Date.now()).toBeLessThan(due);
    await wait(due - Date.now() + 1_000);
    page = await launch();
    const osStatus = await inspect(instance!, 'inspect', receipt!.timerId);
    expect(osStatus).toBe(permission === 'allowed' ? 'delivered' : 'absent');
    expect(await page.evaluate(() => window.deskpet.timers.list())).toMatchObject([{ id: receipt!.timerId, status: 'completed' }]);
    expect(await instance!.evaluate(() => (globalThis as { fallbackAlerts?: number }).fallbackAlerts)).toBe(permission === 'allowed' ? 0 : 1);
    expect(await page.evaluate(() => window.deskpet.tasks.list())).toMatchObject([{ id: task!.id, status: 'done' }]);
    const observation = { permission, delivery: receipt!.delivery, osStatusAfterReopening: osStatus };
    process.stdout.write(`macOS timer observation: ${JSON.stringify(observation)}\n`);
    await info.attach('notification-center', { body: JSON.stringify(observation), contentType: 'application/json' });
  } finally {
    await instance?.close().catch(() => undefined);
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
