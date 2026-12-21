import { _electron as electron, chromium, expect, test } from '@playwright/test';
import type { Browser, ElectronApplication, Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MinecraftWorldRequest } from '../../src/shared/minecraft-world';
import { MAP_HTML, minecraftWorldBrowserBackend, prepareMinecraftWorldFixture } from '../support/minecraft-world/fixture';

interface Metrics { requests: MinecraftWorldRequest[]; pauses: boolean[]; getState: number }
declare global {
  interface Window {
    minecraftWorldFixture: {
      inspect(): Promise<Metrics>; setOwnerOnline(online: boolean): Promise<void>; setHerOnline(online: boolean): Promise<void>; emptyEvents(): Promise<void>;
    };
  }
}

// This uses the production React panel and production glass CSS in a real, isolated Electron window.
// Only server replies, local map content, and events are synthetic. It never launches a Minecraft server or model.
// eslint-disable-next-line no-empty-pattern
test(`${process.env.MINECRAFT_WORLD_E2E_BROWSER === '1' ? 'browser component' : 'Electron'} her world reveals the map, confirms changes, keeps a real-day timeline and pauses safely without model requests`, async ({}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await prepareMinecraftWorldFixture();
  const artifacts = resolve(process.env.MINECRAFT_WORLD_E2E_OUTPUT ?? testInfo.outputPath('screenshots'));
  await mkdir(artifacts, { recursive: true });
  let app: ElectronApplication | undefined;
  let browser: Browser | undefined;
  const modelRequests: string[] = [], unexpectedNetwork: string[] = [], errors: string[] = [];
  try {
    const env: Record<string, string> = { MINECRAFT_WORLD_E2E_ROOT: fixture.root };
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'DISPLAY']) if (process.env[key]) env[key] = process.env[key]!;
    let page: Page;
    const browserMode = process.env.MINECRAFT_WORLD_E2E_BROWSER === '1';
    if (browserMode) {
      browser = await chromium.launch({ headless: true });
      page = await browser.newPage({ viewport: { width: 1260, height: 1000 }, timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone });
      const backend = minecraftWorldBrowserBackend(fixture.state);
      await page.exposeFunction('__minecraftWorldFixtureCall', (method: string, input?: unknown) => backend.call(method, input));
      await page.addInitScript(() => {
        const call = (method: string, input?: unknown): Promise<unknown> => (window as unknown as {
          __minecraftWorldFixtureCall(method: string, input?: unknown): Promise<unknown>;
        }).__minecraftWorldFixtureCall(method, input);
        Object.defineProperty(window, 'deskpet', { value: { minecraftWorld: { mapReady: async () => true, getState: () => call('getState'),
          request: (input: unknown) => call('request', input), setPaused: (paused: boolean) => call('setPaused', paused) } } });
        Object.defineProperty(window, 'minecraftWorldFixture', { value: { inspect: () => call('inspect'),
          setOwnerOnline: (online: boolean) => call('setOwnerOnline', online), setHerOnline: (online: boolean) => call('setHerOnline', online), emptyEvents: () => call('emptyEvents') } });
      });
    } else {
      app = await electron.launch({ args: [fixture.main], env });
      page = await app.firstWindow();
      expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(join(fixture.root, 'profile'));
    }
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith('http://127.0.0.1:38271/')) { await route.fulfill({ contentType: 'text/html; charset=utf-8', body: MAP_HTML }); return; }
      if (url.startsWith('file:') || url.startsWith('data:')) { await route.continue(); return; }
      if (/\/chat\/completions|\/responses(?:\?|$)/u.test(url)) modelRequests.push(url);
      unexpectedNetwork.push(url); await route.abort('blockedbyclient');
    });
    if (browserMode) await page.goto(pathToFileURL(join(fixture.root, 'index.html')).href);
    await expect(page.getByRole('complementary', { name: '她的近况' })).toBeVisible();
    await expect(page.getByText('15:20 · 第 31 天')).toBeVisible();
    await expect(page.getByText('15:21 · 第 32 天')).toBeVisible();
    await expect(page.getByText('采集了原木（共 8 次）')).toBeVisible();
    const photo = page.getByRole('img', { name: '上次看到的世界地图' });
    await expect(photo).toHaveCSS('filter', 'none');
    await expect(page.locator('iframe')).toHaveCount(0);
    await page.screenshot({ path: join(artifacts, 'world-01-saved.png'), fullPage: true });
    await page.getByRole('button', { name: '看看她的世界', exact: true }).click();
    const map = page.frameLocator('iframe[title="她的世界地图"]');
    await expect(map.getByRole('button', { name: '放大测试地图' })).toBeVisible();
    await map.getByRole('button', { name: '放大测试地图' }).click();
    await expect(map.getByRole('button', { name: '放大测试地图' })).toHaveText('已放大');
    await page.screenshot({ path: join(artifacts, 'world-02-revealed.png'), fullPage: true });
    await page.getByRole('button', { name: '收起', exact: true }).click();
    await expect(photo).toBeVisible(); await expect(page.locator('iframe')).toHaveCount(0);

    for (const label of ['在她附近打雷', '给她食物', '在她附近放一个村庄']) {
      const before = await page.evaluate(() => window.minecraftWorldFixture.inspect());
      await page.getByRole('button', { name: label, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '确认这次改变' });
      await expect(dialog).toBeVisible();
      let requests = (await page.evaluate(() => window.minecraftWorldFixture.inspect())).requests;
      expect(requests.slice(before.requests.length).map(request => request.action)).toEqual(['prepare']);
      await dialog.getByRole('button', { name: '算了', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      requests = (await page.evaluate(() => window.minecraftWorldFixture.inspect())).requests;
      expect(requests.slice(before.requests.length).map(request => request.action)).toEqual(['prepare']);
      await page.getByRole('button', { name: label, exact: true }).click();
      await expect(dialog).toBeVisible();
      if (label.includes('村庄')) await page.screenshot({ path: join(artifacts, 'world-03-confirmation.png'), fullPage: true });
      await dialog.getByRole('button', { name: '确认', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      requests = (await page.evaluate(() => window.minecraftWorldFixture.inspect())).requests;
      expect(requests.slice(before.requests.length).map(request => request.action)).toEqual(['prepare', 'prepare', 'confirm']);
    }
    await page.getByRole('button', { name: '看她', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.minecraftWorldFixture.inspect())).requests.at(-1)?.action).toBe('watch');

    const pause = page.getByRole('switch', { name: '暂停她的世界' });
    // 看她 keeps the page busy until its state refresh lands. The switch shows paused only after the world is saved,
    // so click and wait for the saved state rather than expecting an instant toggle.
    await expect(pause).toBeEnabled(); await pause.click(); await expect(pause).toBeChecked();
    await expect(page.getByText('世界已暂停，保留着上次的画面。')).toBeVisible();
    await expect(page.getByRole('button', { name: '看看她的世界', exact: true })).toBeDisabled();
    await expect(photo).toBeVisible();
    await expect(page.locator('.minecraft-world-map time')).toHaveAttribute('datetime', fixture.state.mapImage!.at);
    await page.screenshot({ path: join(artifacts, 'world-04-paused.png'), fullPage: true });
    await expect(pause).toBeEnabled(); await pause.click(); await expect(pause).not.toBeChecked();
    await expect(page.getByRole('button', { name: '看看她的世界', exact: true })).toBeEnabled();

    await page.evaluate(() => window.minecraftWorldFixture.setOwnerOnline(false)); await page.reload();
    await expect(page.getByRole('button', { name: '看她', exact: true })).toBeDisabled();
    await expect(page.getByText('先用主人的名字进入游戏，就能跟着她看。')).toBeVisible();
    await page.screenshot({ path: join(artifacts, 'world-05-owner-offline.png'), fullPage: true });
    await page.evaluate(async () => { await window.minecraftWorldFixture.setHerOnline(false); await window.minecraftWorldFixture.emptyEvents(); });
    await page.reload();
    await expect(photo).toBeVisible();
    await expect(page.getByText('她暂时不在线，回来后就能继续看。')).toBeVisible();
    await expect(page.getByText('今天的故事还没开始。她经历的小事会慢慢出现在这里。')).toBeVisible();
    const metrics = await page.evaluate(() => window.minecraftWorldFixture.inspect());
    expect(metrics.pauses).toEqual([true, false]);
    expect(metrics.requests.filter(request => request.action === 'prepare')).toHaveLength(6);
    expect(metrics.requests.filter(request => request.action === 'confirm')).toHaveLength(3);
    expect(modelRequests).toEqual([]); expect(unexpectedNetwork).toEqual([]); expect(errors).toEqual([]);
    const evidence = { fixture: 'production panel and CSS; synthetic server replies/events/map', runtime: browserMode ? 'Chromium browser component fixture' : 'isolated Electron profile',
      modelRequests: modelRequests.length, unexpectedNetwork, errors, ...metrics };
    await writeFile(join(artifacts, 'world-e2e-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    await testInfo.attach('world-e2e-evidence', { body: JSON.stringify(evidence), contentType: 'application/json' });
  } finally { await app?.close(); await browser?.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

// eslint-disable-next-line no-empty-pattern
test('Electron draws live terrain and pins, handles keyboard navigation and retains the paused frame', async ({}, testInfo) => {
  test.skip(process.env.MINECRAFT_WORLD_E2E_BROWSER === '1', 'This case checks the Electron canvas and IPC.');
  const fixture = await prepareMinecraftWorldFixture();
  const artifacts = resolve(process.env.MINECRAFT_WORLD_E2E_OUTPUT ?? testInfo.outputPath('screenshots'));
  let app: ElectronApplication | undefined;
  try {
    await mkdir(artifacts, { recursive: true });
    const status = fixture.state.status!;
    status.ownerPosition = { x: 24, y: 65, z: 44 };
    status.home = { dimension: status.dimension, position: { x: 42, y: 65, z: 54 } };
    status.surface = { at: new Date().toISOString(), weather: 'rain',
      tiles: Buffer.from([...Array(12).fill([255, 1, 127]).flat(), 200, 2, 126,
        ...Array(12).fill([255, 1, 127]).flat(), 241, 1, 127]).toString('base64') };
    fixture.state.mapImage = null;
    await writeFile(join(fixture.root, 'state.json'), JSON.stringify(fixture.state));
    const env: Record<string, string> = { MINECRAFT_WORLD_E2E_ROOT: fixture.root };
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'DISPLAY']) if (process.env[key]) env[key] = process.env[key]!;
    app = await electron.launch({ args: [fixture.main], env });
    const page = await app.firstWindow();
    const canvas = page.getByRole('img', { name: /实时地表/u });
    await expect(canvas).toBeVisible();
    await expect(page.getByRole('img', { name: '她的位置' })).toBeVisible();
    await expect(page.getByRole('img', { name: '你的位置' })).toBeVisible();
    await expect(page.getByRole('img', { name: '她的床' })).toBeVisible();
    await expect(page.locator('iframe')).toHaveCount(0);
    const colors = await page.locator('canvas').evaluate(el => {
      if (!(el instanceof window.HTMLCanvasElement)) throw new Error('Missing surface canvas');
      const c = el.getContext('2d')!;
      return [c.getImageData(10, 10, 1, 1).data.join(), c.getImageData(300, 316, 1, 1).data.join()];
    });
    expect(colors[0]).not.toBe(colors[1]);
    await page.getByRole('button', { name: '放大地图' }).click();
    await canvas.press('ArrowRight');
    await expect(page.getByText('自由查看')).toBeVisible();
    await page.getByRole('button', { name: '回到她的位置' }).click();
    await expect(page.getByText('自由查看')).toHaveCount(0);
    await page.screenshot({ path: join(artifacts, 'world-06-native.png'), fullPage: true });
    await page.getByRole('switch', { name: '暂停她的世界' }).click();
    await expect(page.getByRole('img', { name: '上次看到的地表' })).toBeVisible();
    await expect(page.getByRole('img', { name: '你的位置' })).toHaveCount(0);
    await expect(page.locator('.minecraft-world-map time')).toHaveAttribute('datetime', status.surface.at);
  } finally { await app?.close(); await rm(fixture.root, { recursive: true, force: true }); }
});
