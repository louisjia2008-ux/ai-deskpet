/* global HTMLImageElement, Event, performance, ResizeObserverCallback */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { inspect, loadOpticsFixture, mediaFeatures, snapshot } from '../support/glass-optics/fixture';

// Real Chromium observers/decode and production CSS, without the application
// entry or any Electron/IPC/account/model. These are lifecycle checks; actual
// optical displacement needs an independent screenshot-coordinate oracle.
const ready = async (page: Page, count = 3): Promise<void> => {
  await expect.poll(async () => { const state = await snapshot(page); return [state.ready, state.pending]; }).toEqual([count, 0]);
};
const sameMaps = (state: Awaited<ReturnType<typeof inspect>>) => state.resources.map(row => [row.id, row.mapSHA256]).sort();
const disabled = async (page: Page): Promise<void> => {
  await expect.poll(async () => { const state = await inspect(page); return state.snapshot.ready === 0
    && state.surfaces.every(row => row.filter === 'none' && row.backdrop === 'none' && !row.caustics); }).toBe(true);
};
test.beforeEach(async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: mediaFeatures });
  await loadOpticsFixture(page);
});
test.afterEach(async ({ page }) => { await page.evaluate(() => window.controllerFixture?.controller.dispose()); });

test('shared optics update parameters without rebaking and stop at zero or accessibility preferences', async ({ page }) => {
  await ready(page); const initial = await inspect(page);
  expect(initial.resources).toHaveLength(3); expect(initial.defs).toBe(1);
  expect(initial.snapshot.geometry.every(row => row.pixels <= 250000)).toBe(true);
  await page.evaluate(() => window.controllerFixture.setPercent(100));
  await expect.poll(async () => (await inspect(page)).resources.every(row => row.scale === -44)).toBe(true);
  await page.evaluate(() => { window.controllerFixture.root.dataset.theme = 'dark'; });
  await expect.poll(async () => (await inspect(page)).resources.every(row => row.tone === '.54')).toBe(true);
  for (const marker of ['true', 'false', null]) {
    await page.evaluate(value => { const root = window.controllerFixture.root;
      if (value === null) root.removeAttribute('data-macos-material'); else root.setAttribute('data-macos-material', value);
    }, marker);
    const state = await inspect(page);
    expect(state.snapshot.ready).toBe(3); expect(state.snapshot.builds).toBe(initial.snapshot.builds);
    expect(sameMaps(state)).toEqual(sameMaps(initial));
    expect(state.surfaces.every(row => row.backdrop.includes('url(') && row.foreground.every(filter => filter === 'none'))).toBe(true);
  }
  await page.evaluate(() => window.controllerFixture.setPercent(0)); await disabled(page);
  await page.evaluate(() => window.controllerFixture.setPercent(55)); await ready(page);
  const cdp = await page.context().newCDPSession(page);
  for (const [name, value] of [['prefers-reduced-transparency', 'reduce'], ['prefers-contrast', 'more'], ['forced-colors', 'active']] as const) {
    await cdp.send('Emulation.setEmulatedMedia', { features: mediaFeatures.map(row => row.name === name ? { name, value } : row) });
    await disabled(page); expect((await snapshot(page)).builds).toBe(initial.snapshot.builds);
    await cdp.send('Emulation.setEmulatedMedia', { features: mediaFeatures }); await ready(page);
  }
});

test('history and idle do not schedule work, and continuous resize bakes once after settling', async ({ page }) => {
  await ready(page); await page.waitForTimeout(100); const before = await snapshot(page);
  await page.evaluate(() => {
    const history = document.querySelector('#fixture-history')!;
    for (let i = 0; i < 60; i++) { const message = document.createElement('article'); message.className = 'message';
      message.innerHTML = '<div class="reply-bubble"><p>Synthetic reply</p></div>'; history.append(message); }
    for (let i = 0; i < 60; i++) history.lastElementChild!.firstElementChild!.textContent = 'Synthetic stream ' + i;
  });
  await page.waitForTimeout(350); const after = await snapshot(page);
  for (const key of ['scans', 'builds', 'framesScheduled'] as const) expect(after[key]).toBe(before[key]);
  // Real layout changes and RO run with resize scans together. Keeping input
  // in the page avoids a host RPC pause masquerading as continuous geometry.
  const inputs = await page.evaluate(async () => {
    const element = document.querySelector<HTMLElement>('.chat-header')!, width = element.getBoundingClientRect().width;
    const rows: Array<{ at: number; width: number; builds: number; observed: unknown }> = [];
    for (let i = 1; i <= 12; i++) {
      await new Promise(resolve => setTimeout(resolve, 25)); element.style.width = width + i * 2 + 'px';
      window.dispatchEvent(new Event('resize')); const at = performance.now();
      // Let the actual rendering step deliver scan/RO for this geometry.
      await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
      const observed = window.controllerFixture.controller.snapshot();
      rows.push({ at, width: element.getBoundingClientRect().width, builds: observed.builds, observed });
    }
    return rows;
  });
  await test.info().attach('continuous-geometry-inputs', { body: JSON.stringify(inputs), contentType: 'application/json' });
  let windowBuilds = before.builds, gaps = 0, consecutive = 0, longest = 0;
  for (let i = 0; i < inputs.length; i++) {
    // A real scheduler pause >=100ms ends a continuous input window and
    // legitimately permits its trailing build. Keep that evidence explicit.
    if (i && inputs[i]!.at - inputs[i - 1]!.at >= 100) { gaps++; windowBuilds = inputs[i]!.builds; consecutive = 0; }
    expect(inputs[i]!.builds).toBe(windowBuilds); longest = Math.max(longest, ++consecutive);
  }
  expect(longest).toBeGreaterThanOrEqual(3);
  await ready(page); const resized = await snapshot(page);
  expect(resized.builds).toBe(inputs.at(-1)!.builds + 1);
  expect(resized.builds).toBeLessThanOrEqual(before.builds + gaps + 1);
  expect(resized.geometry[0]!.builds).toBe(1); expect(resized.geometry[2]!.builds).toBe(1);
  await page.waitForTimeout(150); const idle = await snapshot(page); await page.waitForTimeout(350);
  expect(await snapshot(page)).toEqual(idle);
  // Deterministically recreate the observed race: real ResizeObserver delivery
  // and scan frames are held after the second DOM resize, while timers keep
  // running. The due timer itself must notice the latest actual geometry.
  const race = await page.evaluate(async () => {
    window.controllerFixture.controller.dispose();
    const NativeRO = window.ResizeObserver, nativeRAF = window.requestAnimationFrame.bind(window), nativeCancel = window.cancelAnimationFrame.bind(window);
    let held = false, next = -1;
    const observerWork: Array<() => void> = [], frameWork = new Map<number, (time: number) => void>();
    window.ResizeObserver = class extends NativeRO {
      constructor(callback: ResizeObserverCallback) { super((records, observer) => {
        const deliver = (): void => callback(records, observer); if (held) observerWork.push(deliver); else deliver();
      }); }
    };
    window.requestAnimationFrame = callback => { if (!held) return nativeRAF(callback); const id = next--; frameWork.set(id, callback); return id; };
    window.cancelAnimationFrame = id => { if (!frameWork.delete(id)) nativeCancel(id); };
    const installation = window.OpticsTestModule.installGlassOptics(window.controllerFixture.root);
    window.controllerFixture.controller = installation;
    const tick = (): Promise<void> => new Promise(resolve => nativeRAF(() => resolve()));
    const waitReady = async (): Promise<void> => { const until = performance.now() + 4000;
      while (performance.now() < until) { const value = installation.snapshot(); if (value.ready === 3 && value.pending === 0) return; await tick(); }
      throw new Error('Controlled resize fixture did not settle');
    };
    const release = (): void => { held = false; observerWork.splice(0).forEach(callback => callback());
      for (const [id, callback] of frameWork) { frameWork.delete(id); nativeRAF(callback); }
    };
    try {
      await waitReady(); const element = document.querySelector<HTMLElement>('.chat-header')!, width = element.getBoundingClientRect().width;
      const before = installation.snapshot();
      element.style.width = width + 10 + 'px'; window.dispatchEvent(new Event('resize')); await tick();
      const first = installation.snapshot(), firstAt = performance.now(); held = true;
      await new Promise(resolve => setTimeout(resolve, 25)); element.style.width = width + 12 + 'px';
      window.dispatchEvent(new Event('resize')); const domAt = performance.now(), actualWidth = element.getBoundingClientRect().width;
      await new Promise(resolve => setTimeout(resolve, 110));
      const due = installation.snapshot(), dueAt = performance.now();
      release(); await waitReady();
      return { before, first, firstAt, domAt, actualWidth, due, dueAt, settled: installation.snapshot() };
    } finally { release(); window.ResizeObserver = NativeRO; window.requestAnimationFrame = nativeRAF; window.cancelAnimationFrame = nativeCancel; }
  });
  await test.info().attach('old-timer-before-observer', { body: JSON.stringify(race), contentType: 'application/json' });
  expect(race.first.geometry[1]!.width).toBe(race.actualWidth - 2);
  expect(race.domAt - race.firstAt).toBeLessThan(100);
  expect(race.due.builds).toBe(race.before.builds);
  expect(race.due.geometry[1]!.width).toBe(race.actualWidth);
  expect(race.settled.builds).toBe(race.before.builds + 1);
});

test('a real decoded surface hidden before commit recovers and route removal releases it', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const original = HTMLImageElement.prototype.decode; window.controllerFixture.decodeOriginal = original;
    window.controllerFixture.decodeReleases = [];
    HTMLImageElement.prototype.decode = function () { return original.call(this).then(() => new Promise<void>(resolve => window.controllerFixture.decodeReleases!.push(resolve))); };
    const menu = document.createElement('div'); menu.className = 'conversation-popup fixture-menu'; menu.id = 'pending-menu';
    menu.textContent = 'Synthetic local menu'; window.controllerFixture.root.append(menu);
  });
  await expect.poll(() => page.evaluate(() => [window.controllerFixture.controller.snapshot().pending, window.controllerFixture.decodeReleases!.length])).toEqual([1, 2]);
  await page.evaluate(() => { document.querySelector<HTMLElement>('#pending-menu')!.style.visibility = 'hidden';
    window.controllerFixture.decodeReleases!.splice(0).forEach(release => release()); });
  await expect.poll(async () => (await snapshot(page)).pending).toBe(0);
  await page.evaluate(() => { HTMLImageElement.prototype.decode = window.controllerFixture.decodeOriginal!;
    document.querySelector<HTMLElement>('#pending-menu')!.style.visibility = 'visible'; window.controllerFixture.setPercent(99); });
  await ready(page, 4);
  await page.evaluate(() => { document.querySelector<HTMLElement>('#pending-menu')!.hidden = true; }); await ready(page);
  await page.evaluate(() => { document.querySelector<HTMLElement>('#pending-menu')!.hidden = false; }); await ready(page, 4);
  await page.evaluate(() => document.querySelector('#pending-menu')!.remove()); await ready(page);
  const before = await snapshot(page);
  await page.evaluate(() => { document.querySelector<HTMLElement>('.chat-header')!.style.setProperty('--glass-optical-softness', '0'); window.controllerFixture.setPercent(98); });
  await expect.poll(async () => (await inspect(page)).resources.some(row => row.blur === 0)).toBe(true);
  expect((await snapshot(page)).builds).toBe(before.builds);
});

test('dispose restores owned styles and keeps later external writes with no active listeners', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.composer')!.style.setProperty('--glass-optical-filter', 'blur(2px)');
    document.querySelector('.sidebar')!.setAttribute('data-glass-optics', 'external-owner'); window.controllerFixture.controller.dispose();
  });
  const restored = await page.evaluate(() => { const header = document.querySelector<HTMLElement>('.chat-header')!; return {
    value: header.style.getPropertyValue('--glass-optical-filter'), priority: header.style.getPropertyPriority('--glass-optical-filter'),
    attr: header.getAttribute('data-glass-optics'), composer: document.querySelector<HTMLElement>('.composer')!.style.getPropertyValue('--glass-optical-filter'),
    sidebar: document.querySelector('.sidebar')!.getAttribute('data-glass-optics'), defs: document.querySelectorAll('[data-glass-optics-definitions]').length,
  }; });
  expect(restored).toEqual({ value: 'blur(1px)', priority: 'important', attr: 'fixture-original', composer: 'blur(2px)', sidebar: 'external-owner', defs: 0 });
  const before = await snapshot(page); expect([before.surfaces, before.pending, before.retainedPixels]).toEqual([0, 0, 0]);
  await page.evaluate(() => { window.controllerFixture.setPercent(100); window.controllerFixture.root.dataset.theme = 'dark';
    window.dispatchEvent(new Event('resize')); const menu = document.createElement('div'); menu.className = 'conversation-popup'; window.controllerFixture.root.append(menu); });
  await page.waitForTimeout(350); expect(await snapshot(page)).toEqual(before);
});

test('missing APIs, canvas or decoder use a stable CSS fallback without retry storms', async ({ context }) => {
  for (const [fault, expectedFailures] of [['missing-resize-observer', 0], ['no-canvas', 3], ['decode-rejection', 3]] as const) {
    const page = await context.newPage(); const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: mediaFeatures }); await loadOpticsFixture(page, fault);
    await expect.poll(async () => { const state = await snapshot(page); return [state.ready, state.pending, state.failures]; }).toEqual([0, 0, expectedFailures]);
    const before = await snapshot(page);
    await page.evaluate(() => { window.controllerFixture.setPercent(100); window.controllerFixture.root.dataset.theme = 'dark'; });
    await page.waitForTimeout(350); const state = await inspect(page);
    expect([state.snapshot.failures, state.snapshot.builds]).toEqual([before.failures, before.builds]);
    expect(state.surfaces.some(row => row.backdrop.includes('url('))).toBe(false);
    await page.evaluate(() => window.controllerFixture.controller.dispose()); await page.close();
  }
});
