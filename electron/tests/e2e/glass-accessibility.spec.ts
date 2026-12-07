import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Browser-only checks of production CSS. No Electron app, account, provider,
// personal profile or actual operating-system accessibility preference is used.
const selectors = ['.sidebar', '.settings-panel', '.reply-bubble', '.composer'];
const loadSurfaces = async (page: Page, theme: string, percent: number): Promise<void> => {
  await page.context().setOffline(true);
  const css = await Promise.all(['motion.css', 'glass.css', 'console/app.css', 'console/design.css']
    .map(file => readFile(join(__dirname, '../../src/renderer', file), 'utf8')));
  await page.setContent(`<style>${css.join('\n')}</style>
    <div class="app-shell" data-theme="${theme}" style="--glass-transmission:${percent}%;--glass-filter:${percent === 0 ? 'none' : 'var(--glass-frost)'}">
      <aside class="sidebar">Sidebar text</aside><main class="content">
        <div class="settings-panel">Panel text</div>
        <div class="reply-bubbles"><div class="reply-bubble">Reply text</div></div>
        <div class="composer">Composer text</div>
      </main>
    </div>`);
  // Entry animations intentionally begin at opacity zero. Check the settled
  // surface rather than treating the first animation frame as its final state.
  await expect.poll(() => page.evaluate(targets => targets.every(selector =>
    window.getComputedStyle(document.querySelector(selector)!).opacity === '1'), selectors)).toBe(true);
};
const expectOpaqueSurfaces = async (page: Page): Promise<void> => {
  const styles = await page.evaluate(targets => targets.map(selector => {
    const style = window.getComputedStyle(document.querySelector(selector)!);
    // Canvas parsing handles both rgba() and modern color(srgb ... / alpha).
    const canvas = document.createElement('canvas');
    canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.fillStyle = style.backgroundColor; context.fillRect(0, 0, 1, 1);
    const alpha = context.getImageData(0, 0, 1, 1).data[3];
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = style.color; context.fillRect(0, 0, 1, 1);
    return { selector, alpha, textAlpha: context.getImageData(0, 0, 1, 1).data[3], opacity: style.opacity, backdrop: style.backdropFilter };
  }), selectors);
  for (const style of styles) {
    expect(style.alpha, style.selector).toBe(255);
    expect(style.textAlpha, style.selector).toBe(255);
    expect(style.opacity, style.selector).toBe('1');
    expect(style.backdrop, style.selector).toBe('none');
  }
};

for (const theme of ['light', 'dark']) {
  test(`zero transmission keeps ${theme} reading surfaces opaque and unblurred`, async ({ page }) => {
    await loadSurfaces(page, theme, 0);
    await expectOpaqueSurfaces(page);
  });
}

for (const feature of [
  { name: 'prefers-reduced-transparency', value: 'reduce' },
  { name: 'prefers-contrast', value: 'more' },
  { name: 'forced-colors', value: 'active' },
]) {
  test(`${feature.name} overrides both committed and in-flight glass styles`, async ({ page }) => {
    await loadSurfaces(page, 'dark', 100);
    await page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>('.app-shell')!;
      shell.style.setProperty('--preview-transmission', '100%');
      shell.style.setProperty('--preview-filter', 'var(--glass-frost)');
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [feature] });
    expect(await page.evaluate(({ name, value }) => window.matchMedia(`(${name}: ${value})`).matches, feature)).toBe(true);
    await expectOpaqueSurfaces(page);
    // Turning off the emulated preference restores the still-pending preview.
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await expect.poll(() => page.locator('.sidebar').evaluate(element => window.getComputedStyle(element).backdropFilter)).toContain('blur(');
  });
}
