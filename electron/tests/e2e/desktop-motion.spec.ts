import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import console from 'node:console';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DomainRepository } from '../../src/main/domain/repository';

const executable = process.env.DESKPET_PACKAGED_APP;
const baseline = process.env.DESKPET_MOTION_BASELINE === '1';
const entry = join(process.cwd(), '.webpack', process.arch, 'main/index.js');
test.beforeAll(async () => {
  if (!executable) return;
  const asar = resolve(dirname(await realpath(executable)), '../Resources/app.asar');
  expect(createHash('sha256').update(await readFile(asar)).digest('hex')).toBe(process.env.DESKPET_EXPECTED_ASAR_SHA256);
});

async function launch(root: string): Promise<ElectronApplication> {
  await writeFile(join(root, 'isolated-candidate.json'), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate' }), { mode: 0o600 });
  const args = [`--deskpet-isolated-profile=${root}`, '--use-mock-keychain'];
  // Keep the development fixture portable to desktops without an OS keyring.
  if (!executable) {
    const fixture = join(root, 'fixture.cjs');
    await writeFile(fixture, `const {safeStorage}=require('electron');
safeStorage.isEncryptionAvailable=()=>true;
safeStorage.encryptString=text=>Buffer.from(text);
safeStorage.decryptString=bytes=>bytes.toString();
require(${JSON.stringify(entry)});`);
    args.unshift(fixture);
  }
  const env: Record<string, string> = {};
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'DISPLAY', 'XAUTHORITY']) if (process.env[name]) env[name] = process.env[name]!;
  const application = await electron.launch({ ...(executable ? { executablePath: executable } : {}), args, env });
  try {
    expect(await application.evaluate(({ app }) => [app.isPackaged, app.getPath('userData')])).toEqual([Boolean(executable), join(await realpath(root), 'profile')]);
    await expect.poll(() => application.windows().some(page => page.url().includes('/main_window/'))).toBe(true);
    return application;
  } catch (error) { await application.close(); throw error; }
}
const mainPage = (app: ElectronApplication): Page => app.windows().find(window => window.url().includes('/main_window/'))!;
const resize = async (app: ElectronApplication, page: Page, width: number, height: number): Promise<void> => {
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/main_window/'))!.setContentSize(size.width, size.height);
  }, { width, height });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
};

test('scrolls a long conversation without replaying history or moving the composer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-motion-'));
  const profile = join(root, 'profile');
  const key = randomBytes(32);
  const sessionId = randomUUID();
  const readingId = randomUUID();
  const longTitle = '这是一个需要截断的桌面对话标题。'.repeat(14);
  let app: ElectronApplication | undefined;
  try {
    const vault = join(profile, 'vault');
    await mkdir(vault, { recursive: true });
    let wrapped = key;
    if (executable) {
      // Wrap a fresh fixture key with the exact package and mock keychain. The
      // measured launch starts with the finished transcript and no live writer.
      app = await launch(await mkdtemp(join(root, 'bootstrap-')));
      wrapped = Buffer.from(await app.evaluate(({ safeStorage }, value) => safeStorage.encryptString(value).toString('base64'), key.toString('base64')), 'base64');
      await app.close(); app = undefined;
    }
    await writeFile(join(vault, 'vault-key.safe'), executable ? wrapped : key.toString('base64'), { mode: 0o600 });
    const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const imageId = createHash('sha256').update(image).digest('hex');
    const imageDirectory = join(profile, 'managed', 'reply-images');
    await mkdir(imageDirectory, { recursive: true }); await writeFile(join(imageDirectory, `${imageId}.gif`), image);
    const store = new DomainRepository(join(profile, 'profile.enc.json'), { getVaultKey: async () => key });
    await store.initialize();
    await store.transaction(state => {
      const stamp = new Date().toISOString();
      state.chatSessions.push({ id: sessionId, kind: 'normal', title: 'Layout fixture', createdAt: stamp, updatedAt: stamp });
      for (let i = 0; i < 360; i++) {
        state.chatMessages.push({ id: randomUUID(), sessionId, role: i % 2 ? 'assistant' : 'user', status: 'complete',
          content: i % 2 ? `Reply **${i}**.\n\n- A second paragraph with some detail.\n- A final item.` : `Question ${i}`,
          createdAt: new Date(Date.parse(stamp) + i).toISOString(), errorCode: null });
      }
      const earlier = '2025-01-02T12:00:00.000Z';
      state.chatSessions.push({ id: readingId, kind: 'normal', title: longTitle, createdAt: earlier, updatedAt: earlier });
      state.mediaLibrary.assets.push({ id: imageId, sha256: imageId, title: '合成图片', extension: 'gif', mime: 'image/gif',
        bytes: image.length, width: 1, height: 1, source: { kind: 'imported', name: 'fixture.gif' }, enabled: false, allowQq: false,
        tags: [], createdAt: earlier, updatedAt: earlier, deletedAt: null, lastUsedAt: null, useCount: 0 });
      state.chatMessages.push({ id: randomUUID(), sessionId: readingId, role: 'assistant', status: 'complete', errorCode: null, createdAt: earlier,
        attachments: [{ assetId: imageId, alt: '合成图片' }],
        content: `${'长段落，需要连续阅读。'.repeat(240)}\n\n| First | Second |\n|---|---|\n| ${'column'.repeat(120)} | text |\n\n\`\`\`\n${'longLine'.repeat(180)}\n\`\`\`` });
    });
    app = await launch(root);
    const page = mainPage(app);
    await expect(page.locator('.message')).toHaveCount(360);
    await expect(page.locator('.message.is-arriving')).toHaveCount(0);
    await page.bringToFront();
    const measure = () => page.evaluate(async () => {
      const list = document.querySelector<HTMLElement>('.message-list')!;
      const composer = document.querySelector<HTMLElement>('.composer')!;
      const top = composer.getBoundingClientRect().top;
      const distance = list.scrollHeight - list.clientHeight;
      const delta: number[] = [];
      let previous = 0;
      for (let i = 0; i <= 240; i++) {
        const now = await new Promise<number>(resolve => window.requestAnimationFrame(resolve));
        if (i > 0) delta.push(now - previous);
        previous = now;
        list.scrollTop = distance * (1 - Math.abs(1 - i / 120));
      }
      const sorted = [...delta].sort((a, b) => a - b);
      return { samples: delta.length, p50: sorted[119], p95: sorted[227], worst: sorted.at(-1),
        over25ms: delta.filter(ms => ms > 25).length, fps: 1000 * delta.length / delta.reduce((a, b) => a + b),
        blurredReplies: Array.from(list.querySelectorAll('.reply-bubble')).filter(el => window.getComputedStyle(el).backdropFilter !== 'none').length,
        distance, composerShift: composer.getBoundingClientRect().top - top, overflow: list.scrollWidth - list.clientWidth };
    });
    const frames = { first: await measure(), repeat: await measure() };
    await test.info().attach('scroll-frames.json', { body: JSON.stringify({ asar: process.env.DESKPET_EXPECTED_ASAR_SHA256, ...frames }), contentType: 'application/json' });
    console.log('Desktop transcript frames:', frames);
    for (const sample of Object.values(frames)) {
      expect(sample.distance).toBeGreaterThan(10_000);
      expect(sample.composerShift).toBe(0);
      expect(sample.overflow).toBeLessThanOrEqual(1);
      if (!baseline) expect(sample.blurredReplies).toBe(0);
    }
    if (!baseline) {
      const trigger = page.locator('.chat-header .conversation-menu-trigger');
      // The header settles after the scroll measurements; open the menu only once its trigger is enabled and focused.
      await expect(trigger).toBeEnabled(); await trigger.focus(); await expect(trigger).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('menuitem').first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await trigger.press('ArrowDown'); await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await page.screenshot({ path: test.info().outputPath('transcript.png'), scale: 'css' });
      await resize(app, page, 820, 620);
      await page.locator('.session-control select').selectOption(readingId);
      await expect(page.locator('.conversation-heading h1')).toHaveText(longTitle);
      await expect(page.locator('.message')).toHaveCount(1);
      for (const selector of ['.chat-markdown-table', '.chat-markdown pre']) {
        expect(await page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      }
      expect(await page.locator('.message-list').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      const thumbnail = page.getByRole('button', { name: '放大图片：合成图片' });
      await thumbnail.click();
      await expect(page.locator('dialog[open]').getByRole('button')).toBeFocused();
      await page.keyboard.press('Escape'); await expect(thumbnail).toBeFocused();
      await thumbnail.press('Enter'); await expect(page.getByRole('dialog')).toBeVisible();
      await page.locator('dialog[open]').getByRole('button').click(); await expect(thumbnail).toBeFocused();
    }
  } finally {
    await app?.close();
    key.fill(0); await rm(root, { recursive: true, force: true });
  }
});

test('previews glass before saving, keeps it across restarts, and follows desktop accessibility settings', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'deskpet-glass-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await launch(profile);
    await expect.poll(() => app!.windows().filter(page => page.url().startsWith('deskpet://app/')).length).toBe(2);
    let page = mainPage(app);
    const overlay = app.windows().find(window => window.url().includes('/overlay_window/'))!;
    await page.locator('.app-shell').waitFor();
    await page.evaluate(async () => { await window.deskpet.app.setLocale('en'); await window.deskpet.app.setTheme('light'); });
    const settings = () => page.locator('nav').getByRole('button', { name: 'Settings', exact: true });
    await settings().click();
    let range = page.getByRole('slider', { name: 'Glass transparency' });
    const rect = (await range.boundingBox())!;
    const start = await page.evaluate(async () => (await window.deskpet.app.getState()).glassTransparency);
    await page.mouse.move(rect.x + rect.width * start / 100, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x, rect.y + rect.height / 2, { steps: 6 });
    await expect(range).toHaveValue('0');
    await expect(page.locator('.sidebar')).toHaveCSS('backdrop-filter', 'none');
    expect(await page.evaluate(async () => (await window.deskpet.app.getState()).glassTransparency)).toBe(start);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(async () => (await window.deskpet.app.getState()).glassTransparency)).toBe(0);
    await expect(overlay.locator('.setup-card')).toHaveCSS('backdrop-filter', 'none');
    await range.press('End');
    await expect.poll(() => page.evaluate(async () => (await window.deskpet.app.getState()).glassTransparency)).toBe(100);
    await expect(overlay.locator('.setup-card')).not.toHaveCSS('backdrop-filter', 'none');
    await expect(overlay.evaluate(() => window.deskpet.app.setGlassTransparency(10))).rejects.toThrow();
    await app.close(); app = await launch(profile); page = mainPage(app); await settings().click();
    range = page.getByRole('slider', { name: 'Glass transparency' });
    await expect(range).toHaveValue('100');
    await expect(page.locator('.sidebar')).not.toHaveCSS('backdrop-filter', 'none');
    // Only the disposable profile is made unwritable at the settings-file
    // location. A real failed commit must restore both thumb and material.
    const settingsFile = join(profile, 'profile', 'settings.json');
    const savedFile = join(profile, 'saved-settings.json');
    await rename(settingsFile, savedFile); await mkdir(settingsFile);
    try {
      await range.press('Home');
      await expect(page.locator('.glass-setting [role=alert]')).toBeVisible();
      await expect(range).toHaveValue('100');
      await expect(page.locator('.sidebar')).not.toHaveCSS('backdrop-filter', 'none');
    } finally { await rmdir(settingsFile); await rename(savedFile, settingsFile); }
    await range.press('ArrowLeft'); await expect(range).toHaveValue('99');
    await expect(page.locator('.glass-setting [role=alert]')).toHaveCount(0);
    await range.press('End');
    for (const [width, height] of [[820, 620], [1180, 780], [1440, 900]] as const) {
      await resize(app, page, width, height);
      for (const theme of ['light', 'dark'] as const) {
        await page.locator('#theme').selectOption(theme);
        await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', theme);
        const fit = await page.locator('.page-scroll').evaluate(el => el.scrollWidth - el.clientWidth);
        expect(fit).toBeLessThanOrEqual(1);
        await page.screenshot({ path: test.info().outputPath(`settings-${width}-${theme}.png`), scale: 'css' });
      }
    }
    await page.locator('nav').getByRole('button', { name: 'Chat', exact: true }).click();
    const toggle = page.locator('[aria-controls="chat-companion"]');
    await toggle.click(); await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.locator('#chat-companion').getByRole('button', { name: 'Hide companion panel' }).click();
    await expect(toggle).toBeFocused(); await expect(page.locator('#chat-companion')).toHaveAttribute('inert', '');
    await resize(app, page, 820, 620); await toggle.click();
    await expect(page.locator('#chat-companion')).toHaveJSProperty('open', true);
    await page.keyboard.press('Escape'); await expect(toggle).toBeFocused();
    await toggle.press('Enter'); await expect(page.locator('#chat-companion')).toHaveJSProperty('open', true);
    await page.keyboard.press('Escape'); await settings().click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-reduced-transparency', value: 'reduce' }] });
    await expect(page.locator('.sidebar')).toHaveCSS('backdrop-filter', 'none');
    await expect(page.locator('.glass-system-note')).toBeVisible();
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-contrast', value: 'more' }] });
    await expect(page.locator('.sidebar')).toHaveCSS('backdrop-filter', 'none');
    await page.locator('nav').getByRole('button', { name: 'Tools', exact: true }).click();
    await page.getByRole('tab', { name: 'Artifacts', exact: true }).click();
    await expect(page.locator('.tab-highlight').first()).toBeHidden();
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const strip = page.locator('.page-tabs');
    await strip.evaluate(async el => {
      const tabs = el.querySelectorAll('button');
      for (const index of [0, 1, 0]) {
        tabs[index]!.click();
        await new Promise(resolve => window.requestAnimationFrame(resolve));
      }
    });
    await expect.poll(() => strip.evaluate(el => {
      const tab = el.querySelector('[aria-selected=true]')!.getBoundingClientRect(), marker = el.querySelector('.tab-highlight')!.getBoundingClientRect();
      return Math.abs(marker.x - tab.x) + Math.abs(marker.y - tab.y) + Math.abs(marker.width - tab.width);
    })).toBeLessThan(1);
  } finally {
    await app?.close(); await rm(profile, { recursive: true, force: true });
  }
});
