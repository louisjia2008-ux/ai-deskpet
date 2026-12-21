import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentSecurityPolicy } from '../../src/main/content-security-policy';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { glassRefractionFilter, glassStyle } from '../../src/renderer/glass';

// Browser-only checks of production CSS. No Electron app, account, provider,
// personal profile or actual operating-system accessibility preference is used.
const readingSelectors = ['.settings-panel', '.reply-bubble'];
const controlSelectors = ['.sidebar', '.chat-header', '.composer'];
const selectors = ['.app-shell', ...controlSelectors, ...readingSelectors];
type Material = 'macos' | 'fallback' | 'unmarked';

// Playwright transforms imported JSX into component-test descriptors. Use the
// repository's TypeScript JSX compiler for the same SVG markup as the app.
const definitionsFile = join(__dirname, '../../src/renderer/console/LiquidGlassDefinitions.tsx');
const definitions = readFile(definitionsFile, 'utf8').then(source => {
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const exports = {} as { LiquidGlassDefinitions: ComponentType };
  compileFunction(outputText, ['exports', 'require'], { filename: definitionsFile })(exports, createRequire(definitionsFile));
  return renderToStaticMarkup(createElement(exports.LiquidGlassDefinitions));
});

const loadSurfaces = async (page: Page, theme: string, percent: number, material: Material = 'macos'): Promise<void> => {
  await page.context().setOffline(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  const css = await Promise.all(['motion.css', 'glass.css', 'console/app.css', 'console/design.css', 'console/sky-glass.css']
    .map(file => readFile(join(__dirname, '../../src/renderer', file), 'utf8')));
  const inlineGlassStyle = Object.entries(glassStyle(percent)).map(([name, value]) => `${name}:${value}`).join(';');
  const marker = material === 'unmarked' ? '' : `data-macos-material="${material === 'macos'}"`;
  const policy = contentSecurityPolicy('deskpet://app/main_window/index.html');
  await page.setContent(`<meta http-equiv="Content-Security-Policy" content="${policy}"><style>${css.join('\n')}</style>
    <style>
      /* Geometry only: keep production backgrounds, opacity and filters intact. */
      #synthetic-desktop { position: fixed; inset: 0; z-index: 0; background: black; forced-color-adjust: none; }
      .app-shell { position: fixed; inset: 32px; z-index: 1; height: calc(100dvh - 64px); }
      .content { padding: 24px; }
      .chat-header, .settings-panel, .reply-bubble, .composer { position: relative; }
      .chat-header { min-height: 76px; margin-bottom: 20px; }
      .settings-panel { min-height: 112px; margin-bottom: 20px; }
      .reply-bubble { min-height: 88px; }
      .composer { min-height: 72px; margin-top: 20px; }
      #sample-history { max-height: 120px; overflow-y: auto; }
      .surface-paint-probe { position: absolute; right: 24px; bottom: 16px; width: 12px; height: 12px; pointer-events: none; }
      #panel-center-probe { top: 47%; left: 58%; width: 8px; height: 8px; }
      #panel-upper-probe { top: 15%; left: 30%; width: 8px; height: 8px; }
      #sidebar-paint-probe { top: 180px; bottom: auto; }
      #root-paint-probe { position: absolute; right: 48px; bottom: 48px; width: 16px; height: 16px; pointer-events: none; }
      #desktop-control-probe { position: fixed; left: 8px; top: 8px; z-index: 2; width: 16px; height: 16px; pointer-events: none; forced-color-adjust: none; }
    </style>
    <div id="synthetic-desktop"></div><div id="desktop-control-probe"></div>
    <div class="app-shell" data-theme="${theme}" ${marker} style="${inlineGlassStyle}">
      ${await definitions}
      <aside class="sidebar"><nav class="primary-navigation"><button class="nav-item"><span data-readable>Conversations</span></button></nav>
        <div id="sidebar-paint-probe" class="surface-paint-probe"></div>
      </aside><main class="content">
        <header class="chat-header"><span data-readable>Conversation navigation</span><div id="header-paint-probe" class="surface-paint-probe"></div></header>
        <section class="settings-panel"><h2 data-readable>Appearance</h2><p data-readable>Reading settings stays calm over a changing desktop.</p>
          <div id="settings-paint-probe" class="surface-paint-probe"></div>
          <div id="panel-center-probe" class="surface-paint-probe"></div><div id="panel-upper-probe" class="surface-paint-probe"></div>
        </section>
        <div class="reply-bubbles" id="sample-history"><div class="reply-bubble"><p class="chat-markdown" data-readable>Reply text stays readable while the conversation grows.</p>
          <div id="reply-paint-probe" class="surface-paint-probe"></div>
        </div></div>
        <div class="composer"><textarea aria-label="Draft message" data-readable>Composer text</textarea></div>
        <div id="root-paint-probe"></div>
      </main>
    </div>`);
  // Entry animations intentionally begin at opacity zero. Check the settled
  // surface rather than treating the first animation frame as its final state.
  await expect.poll(() => page.evaluate(targets => targets.every(selector =>
    window.getComputedStyle(document.querySelector(selector)!).opacity === '1'), selectors)).toBe(true);
};

const selectedSelectors = ['#selected-nav', '#selected-settings', '#selected-memory', '#selected-radio', '#selected-anchored-tab', '#selected-highlight'];
const unselectedSelectors = ['#unselected-nav', '#unselected-settings', '#unselected-memory', '#unselected-radio', '#unselected-anchored-tab'];

const addSelectedControls = async (page: Page): Promise<void> => {
  await page.locator('.sidebar').evaluate(sidebar => {
    const navigation = sidebar.querySelector('.nav-item')!;
    navigation.classList.add('active'); navigation.id = 'selected-nav'; navigation.setAttribute('aria-current', 'page');
    navigation.insertAdjacentHTML('afterend', '<button class="nav-item" id="unselected-nav"><span data-readable>History</span></button>');
    sidebar.insertAdjacentHTML('beforeend', `<div style="display:grid;gap:12px;flex:0 0 auto;margin-top:16px">
      <div class="settings-tabs" role="tablist" aria-label="Settings">
        <button role="tab" aria-selected="true" id="selected-settings"><span data-readable>Appearance</span></button>
        <button role="tab" aria-selected="false" id="unselected-settings"><span data-readable>General</span></button>
      </div>
      <div class="memory-tabs" role="tablist" aria-label="Memory" style="margin-bottom:0">
        <button role="tab" aria-selected="true" id="selected-memory"><span data-readable>Memory</span></button>
        <button role="tab" aria-selected="false" id="unselected-memory"><span data-readable>Sources</span></button>
      </div>
      <div class="memory-tabs" role="radiogroup" aria-label="Memory view" style="margin-bottom:0">
        <button role="radio" aria-checked="true" id="selected-radio"><span data-readable>Recent</span></button>
        <button role="radio" aria-checked="false" id="unselected-radio"><span data-readable>All</span></button>
      </div>
      <div class="memory-tabs tab-strip" role="tablist" aria-label="Anchored tabs" style="margin-bottom:0">
        <span class="tab-highlight" aria-hidden="true" id="selected-highlight"></span>
        <button role="tab" aria-selected="true" data-tab-anchor id="selected-anchored-tab"><span data-readable>Saved</span></button>
        <button role="tab" aria-selected="false" id="unselected-anchored-tab"><span data-readable>Other</span></button>
      </div>
    </div>`);
  });
};

const surfaceStyles = (page: Page, targets = selectors) => page.evaluate(targets => targets.map(selector => {
  const style = window.getComputedStyle(document.querySelector(selector)!);
  // Canvas parsing handles both rgba() and modern color(srgb ... / alpha).
  const canvas = document.createElement('canvas');
  canvas.width = 1; canvas.height = 1;
  const context = canvas.getContext('2d')!;
  const rgba = (color: string): number[] => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = 'transparent'; context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  const background = rgba(style.backgroundColor);
  const border = rgba(style.borderTopColor);
  const compositeBorder = border.slice(0, 3).map((value, channel) => value * border[3]! / 255 + background[channel]! * (1 - border[3]! / 255));
  const luminance = (rgb: number[]): number => rgb.slice(0, 3).reduce((sum, value, channel) => {
    const s = value / 255;
    return sum + (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][channel]!;
  }, 0);
  const boundaryLight = luminance(compositeBorder), backgroundLight = luminance(background);
  const ancestors: Element[] = [];
  for (let ancestor: Element | null = document.querySelector(selector)!; ancestor; ancestor = ancestor.parentElement) ancestors.unshift(ancestor);
  let paintedBackground = [255, 255, 255];
  const backgroundImages: string[] = [];
  for (const ancestor of ancestors) {
    const ancestorStyle = window.getComputedStyle(ancestor);
    const layer = rgba(ancestorStyle.backgroundColor);
    paintedBackground = paintedBackground.map((value, channel) => layer[channel]! * layer[3]! / 255 + value * (1 - layer[3]! / 255));
    // Forced colors can remove every painted layer but keep the CSS list as “none, none”.
    if (!/^none(?:,\s*none)*$/u.test(ancestorStyle.backgroundImage)) backgroundImages.push(ancestorStyle.backgroundImage);
  }
  const outline = rgba(style.outlineColor);
  const outlineLight = luminance(outline.slice(0, 3).map((value, channel) => value * outline[3]! / 255 + paintedBackground[channel]! * (1 - outline[3]! / 255)));
  const paintedLight = luminance(paintedBackground);
  // How opaque everything painted under the text is, the element and its ancestors together.
  const chainAlpha = 255 * (1 - ancestors.reduce((clear, ancestor) => clear * (1 - rgba(window.getComputedStyle(ancestor).backgroundColor)[3]! / 255), 1));
  return { selector, alpha: background[3]!, chainAlpha, textAlpha: rgba(style.color)[3]!, opacity: style.opacity, backdrop: style.backdropFilter,
    borderContrast: (Math.max(boundaryLight, backgroundLight) + 0.05) / (Math.min(boundaryLight, backgroundLight) + 0.05),
    outlineWidth: Number.parseFloat(style.outlineWidth), outlineStyle: style.outlineStyle, outlineOffset: Number.parseFloat(style.outlineOffset),
    outlineVisible: !['none', 'hidden'].includes(style.outlineStyle) && Number.parseFloat(style.outlineWidth) > 0 && outline[3]! > 0,
    outlineContrast: (Math.max(outlineLight, paintedLight) + 0.05) / (Math.min(outlineLight, paintedLight) + 0.05), backgroundImages };
}), targets);

const expectSelectedBoundaries = async (page: Page) => {
  const styles = await surfaceStyles(page, selectedSelectors);
  for (const style of styles) {
    await expect(page.locator(style.selector), `${style.selector} must generate a visible selected control or highlight`).toBeVisible();
    await expect(page.locator(style.selector), `${style.selector} selected indicator must not be clipped`).toBeInViewport({ ratio: 1 });
    expect(style.opacity, `${style.selector} selected indicator must retain full opacity`).toBe('1');
    expect(style.outlineWidth, `${style.selector} selected outline width`).toBeGreaterThanOrEqual(1);
    expect(style.outlineStyle, `${style.selector} selected outline style`).not.toBe('none');
    expect(style.outlineStyle, `${style.selector} selected outline style`).not.toBe('hidden');
    expect(style.outlineOffset, `${style.selector} selection outline must stay inside the control rather than be clipped by its group`).toBeLessThanOrEqual(-style.outlineWidth);
    // The preference makes the ancestor material solid. Composite translucent
    // selected fills over that real chain instead of comparing raw token text.
    expect(style.backgroundImages, `${style.selector} contrast samples require plain painted backgrounds`).toEqual([]);
    expect(style.outlineContrast, `${style.selector} selected boundary against its painted background`).toBeGreaterThanOrEqual(3);
  }
  for (const style of await surfaceStyles(page, unselectedSelectors)) {
    // Chromium can retain the default medium width even with outline-style:none.
    expect(style.outlineVisible, `${style.selector} must not acquire a painted persistent selected indicator`).toBe(false);
  }
  return styles.map(style => ({ selector: style.selector, width: style.outlineWidth, style: style.outlineStyle,
    offset: style.outlineOffset, contrast: style.outlineContrast }));
};

const expectReadableText = async (page: Page): Promise<void> => {
  for (const style of await surfaceStyles(page)) {
    expect(style.textAlpha, `${style.selector} text must not fade with its background`).toBe(255);
    expect(style.opacity, `${style.selector} must keep its full element opacity`).toBe('1');
  }
  // Text descendants and their wrappers can fade independently of the surface.
  const textSelectors = await page.locator('[data-readable]').evaluateAll(elements => elements.map((element, index) => {
    element.setAttribute('data-text-probe', String(index));
    return `[data-text-probe="${index}"]`;
  }));
  for (const style of await surfaceStyles(page, textSelectors)) {
    expect(style.textAlpha, `${style.selector} text color`).toBe(255);
    expect(style.opacity, `${style.selector} text opacity`).toBe('1');
  }
  expect(await page.locator('[data-readable]').evaluateAll(elements => elements.every(element => {
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      if (window.getComputedStyle(ancestor).opacity !== '1') return false;
    }
    return true;
  })), 'Text must retain full opacity through every ancestor').toBe(true);
};

const expectOpaqueSurfaces = async (page: Page): Promise<void> => {
  for (const style of await surfaceStyles(page)) {
    // Controls may be transparent on a solid frame or sheet; what is painted under them must be solid.
    expect(style.chainAlpha, `${style.selector} painted background`).toBeGreaterThan(254.5);
    expect(style.textAlpha, `${style.selector} text`).toBe(255);
    expect(style.opacity, style.selector).toBe('1');
    expect(style.backdrop, style.selector).toBe('none');
  }
  await expectReadableText(page);
  expect(await filterLayers(page), 'Solid accessibility and zero-glass surfaces must also disable generated filters').toEqual([]);
};

/** Measure composited browser pixels over two actual high-contrast backdrops.
 * A changed custom property/background-color alone cannot pass if an opaque
 * gradient, pseudo-element or ancestor still blocks the window's paint. */
const transmissions = async (page: Page, probes: string[]): Promise<number[]> => {
  const boxes = await Promise.all([...probes, '#desktop-control-probe'].map(selector => page.locator(selector).boundingBox()));
  for (const box of boxes) expect(box, 'Every paint probe must be visible').not.toBeNull();
  const coverage = await page.evaluate(probes => probes.map(selector => {
    const probe = document.querySelector(selector)!;
    const box = probe.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const surface = hit?.closest('.sidebar, .chat-header, .settings-panel, .reply-bubble, .composer, .content');
    return { selector, insideViewport: box.x >= 0 && box.y >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
      belongsToSurface: surface === probe.parentElement };
  }), probes);
  for (const probe of coverage) {
    expect(probe.insideViewport, `${probe.selector} must be inside the actual screenshot`).toBe(true);
    expect(probe.belongsToSurface, `${probe.selector} must sample its intended exposed surface, without clipping or another material on top`).toBe(true);
  }
  const pixels: number[][][] = [];
  for (const background of ['rgb(0, 0, 0)', 'rgb(255, 255, 255)']) {
    await page.locator('#synthetic-desktop').evaluate((element, color) => { (element as HTMLElement).style.backgroundColor = color; }, background);
    await page.evaluate(() => new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))));
    const screenshot = await page.screenshot({ animations: 'disabled', scale: 'css' });
    pixels.push(await page.evaluate(async ({ png, boxes }) => {
      const image = new window.Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return boxes.map(box => {
        const { data } = context.getImageData(Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height));
        const sum = [0, 0, 0];
        for (let index = 0; index < data.length; index += 4) {
          sum[0]! += data[index]!; sum[1]! += data[index + 1]!; sum[2]! += data[index + 2]!;
        }
        return sum.map(value => value / (data.length / 4));
      });
    }, { png: screenshot.toString('base64'), boxes: boxes.map(box => box!) }));
  }
  const delta = (probe: number): number => pixels[0]![probe]!.reduce((sum, value, channel) =>
    sum + Math.abs(pixels[1]![probe]![channel]! - value), 0) / 3;
  const controlDelta = delta(probes.length);
  // forced-colors must not turn both test backdrops into the same Canvas color.
  expect(controlDelta, 'The exposed black/white control must really change in the rendered screenshot').toBeGreaterThan(250);
  return probes.map((_probe, index) => delta(index) / controlDelta);
};
// The content runs directly on the window frame. The sidebar is a separate glass pane.
const rootTransmission = async (page: Page): Promise<number> => (await transmissions(page, ['#root-paint-probe']))[0]!;

/** Count backdrop filters and foreground blur, including generated decoration,
 * instead of treating a constant token as evidence about the real element tree.
 * This is a CSS cost regression, not a measurement of native GPU render passes. */
const filterLayers = (page: Page) => page.locator('.app-shell').evaluate(shell => {
  const layers: { element: string; pseudo: string; backdrop: string; filter: string; reading: boolean }[] = [];
  for (const element of [shell, ...shell.querySelectorAll('*')]) {
    for (const pseudo of ['', '::before', '::after']) {
      const style = window.getComputedStyle(element, pseudo || null);
      if (pseudo && ['none', 'normal'].includes(style.content)) continue;
      if (style.backdropFilter === 'none' && !/blur\(/.test(style.filter)) continue;
      layers.push({ element: element.id || element.className, pseudo, backdrop: style.backdropFilter, filter: style.filter,
        reading: !!element.closest('.settings-panel, .reply-bubbles') });
    }
  }
  return layers;
});

const rootAlpha = async (page: Page): Promise<number> => (await surfaceStyles(page))[0]!.alpha;
const setTransmission = async (page: Page, percent: number, preview = false): Promise<void> => {
  await page.locator('.app-shell').evaluate((element, input) => {
    const style = (element as HTMLElement).style;
    style.setProperty(input.preview ? '--preview-transmission' : '--glass-transmission', `${input.percent}%`);
    style.setProperty(input.preview ? '--preview-filter' : '--glass-filter', input.percent === 0 ? 'none' : 'var(--glass-frost)');
    style.setProperty(input.preview ? '--preview-refraction' : '--glass-refraction', input.refraction);
  }, { percent, preview, refraction: glassRefractionFilter(percent) });
};

test('the actual refraction filter bends a striped desktop under window controls while foreground type is unfiltered', async ({ page }, info) => {
  await loadSurfaces(page, 'light', 100);
  await page.locator('#synthetic-desktop').evaluate(node => {
    (node as HTMLElement).style.background = 'repeating-linear-gradient(128deg,#18395a 0 27px,#e7ce8c 27px 54px)';
  });
  const displacement = page.locator('#deskpet-liquid-refraction feDisplacementMap');
  const scale = Number(await displacement.getAttribute('scale'));
  expect(scale).toBeGreaterThan(0);
  for (const surface of ['.sidebar', '.composer']) {
    await expect(page.locator(surface)).toHaveCSS('backdrop-filter', /url\(.*deskpet-liquid-refraction/u);
  }
  for (const foreground of ['.nav-item span', '.composer textarea']) {
    await expect(page.locator(foreground)).toBeVisible();
    await expect(page.locator(foreground)).toHaveCSS('filter', 'none');
  }
  const box = (await page.locator('.sidebar').boundingBox())!;
  const clip = { x: Math.ceil(box.x + 6), y: Math.ceil(box.y + box.height * .4), width: 16, height: 104 };
  const capture = async (amount: number) => {
    await displacement.evaluate((node, value) => node.setAttribute('scale', String(value)), amount);
    await page.evaluate(() => new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))));
    return (await page.screenshot({ clip, scale: 'css', animations: 'disabled' })).toString('base64');
  };
  const images = [await capture(0), await capture(scale)];
  const difference = await page.evaluate(async frames => {
    const pixels = await Promise.all(frames.map(async frame => {
      const image = new window.Image(); image.src = 'data:image/png;base64,' + frame; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, image.width, image.height).data;
    }));
    let delta = 0;
    for (let index = 0; index < pixels[0]!.length; index++) delta += Math.abs(pixels[0]![index]! - pixels[1]![index]!);
    return delta / (pixels[0]!.length * .75);
  }, images);
  await info.attach('edge-pixel-difference', { body: String(difference), contentType: 'text/plain' });
  expect(difference, 'The displacement must measurably change striped pixels near the pane edge').toBeGreaterThan(.5);
  await setTransmission(page, 0);
  await expect(page.locator('.sidebar')).toHaveCSS('backdrop-filter', 'none');
  await expect(page.locator('.composer')).toHaveCSS('backdrop-filter', 'none');
});

for (const theme of ['light', 'dark']) {
  test(`macOS ${theme} window progressively transmits its backdrop without fading text`, async ({ page }) => {
    const samples = [];
    for (const percent of [0, 55, 100]) {
      await loadSurfaces(page, theme, percent);
      await expectReadableText(page);
      if (percent === 0) await expectOpaqueSurfaces(page);
      samples.push({ alpha: await rootAlpha(page), transmission: await rootTransmission(page) });
    }
    const [opaque, middle, clear] = samples;
    expect(opaque!.alpha).toBe(255);
    expect(middle!.alpha).toBeLessThan(opaque!.alpha - 40);
    expect(clear!.alpha).toBeLessThan(middle!.alpha - 30);
    expect(opaque!.transmission).toBeLessThan(0.01);
    expect(middle!.transmission).toBeGreaterThan(0.25);
    expect(clear!.transmission).toBeGreaterThan(middle!.transmission + 0.20);
    expect(clear!.transmission).toBeGreaterThan(0.65);
    await page.getByRole('textbox', { name: 'Draft message' }).fill('Still writing on glass.');
    await expect(page.getByRole('textbox', { name: 'Draft message' })).toHaveValue('Still writing on glass.');
  });

  test(`${theme} glass transmits the desktop across reading panels and keeps their edges out of the interior`, async ({ page }, testInfo) => {
    const probes = ['#panel-upper-probe', '#panel-center-probe', '#settings-paint-probe', '#reply-paint-probe', '#sidebar-paint-probe'];
    const samples = [];
    for (const percent of [0, 55, 100]) {
      await loadSurfaces(page, theme, percent);
      await expectReadableText(page);
      const values = await transmissions(page, probes);
      samples.push(values);
      expect((await filterLayers(page)).filter(layer => layer.reading), 'Reading surfaces must stay free of per-card blur').toEqual([]);
      await testInfo.attach(`paint-${percent}`, { body: JSON.stringify(Object.fromEntries(probes.map((id, i) => [id, values[i]]))), contentType: 'application/json' });
    }
    for (const [index, probe] of probes.entries()) {
      const [solid, medium, clear] = samples.map(sample => sample[index]!);
      expect(solid, `${probe} at zero transparency`).toBeLessThan(0.01);
      expect(medium, `${probe} at the midpoint`).toBeGreaterThan(solid! + .05);
      expect(clear, `${probe} must follow the slider and transmit a significant part of the desktop`).toBeGreaterThan(Math.max(.4, medium! + .14));
    }
    // A gradient painted underneath the entire padding box washes out two corners
    // even though its declared purpose is a border. Compare actual interior pixels.
    const panel = samples[2]!.slice(0, 3);
    expect(Math.max(...panel) - Math.min(...panel), 'Glass edges must stay near the perimeter').toBeLessThan(.22);
  });

  test(`${theme} growing the reply history keeps blur confined to a fixed set of controls`, async ({ page }, testInfo) => {
    await loadSurfaces(page, theme, 100);
    const before = await filterLayers(page);
    // The native window and stationary controls own the blur. Reading more replies must not add filters.
    expect(before.filter(layer => layer.reading)).toEqual([]);
    await page.locator('#sample-history').evaluate(history => {
      const reply = history.firstElementChild!;
      for (let index = 1; index < 60; index++) {
        const copy = reply.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
        copy.querySelector('[data-readable]')!.textContent = `Synthetic reply ${index}: a longer conversation keeps the same reading material.`;
        history.append(copy);
      }
      history.scrollTop = history.scrollHeight;
    });
    await expect(page.locator('#sample-history .reply-bubble')).toHaveCount(60);
    expect(await page.locator('#sample-history').evaluate(history => history.scrollHeight > history.clientHeight)).toBe(true);
    const after = await filterLayers(page);
    expect(after.filter(layer => layer.reading), 'No reply or generated decoration may add per-message filtering').toEqual([]);
    expect(after, 'Growing from one reply to sixty must keep the same declared filter layers').toEqual(before);
    await expectReadableText(page);
    await testInfo.attach('history-blur-layers', { body: JSON.stringify({ replies: 60, before, after }, null, 2), contentType: 'application/json' });
  });

  for (const material of ['fallback', 'unmarked'] as const) {
    test(`${material} ${theme} window keeps an opaque fallback at every glass level`, async ({ page }) => {
      for (const percent of [0, 55, 100]) {
        await loadSurfaces(page, theme, percent, material);
        await expectReadableText(page);
        // The fallback may use an opaque gradient instead of a background-color.
        expect(await rootTransmission(page), `${percent}% must not reveal the synthetic desktop`).toBeLessThan(0.01);
      }
    });
  }
}

for (const theme of ['light', 'dark']) {
  for (const feature of [
    { name: 'prefers-reduced-transparency', value: 'reduce' },
    { name: 'prefers-contrast', value: 'more' },
    { name: 'forced-colors', value: 'active' },
  ]) {
    test(`${theme} ${feature.name} makes the root and reading surfaces solid during a pending preview`, async ({ page }, testInfo) => {
      await loadSurfaces(page, theme, 55);
      await addSelectedControls(page);
      const selectedStates: { state: string; outlines: Awaited<ReturnType<typeof expectSelectedBoundaries>> }[] = [];
      const committedAlpha = await rootAlpha(page);
      await setTransmission(page, 100, true);
      const previewAlpha = await rootAlpha(page);
      expect(previewAlpha).toBeLessThan(committedAlpha - 30);
      expect(await rootTransmission(page)).toBeGreaterThan(0.65);
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send('Emulation.setEmulatedMedia', { features: [feature] });
        expect(await page.evaluate(({ name, value }) => window.matchMedia(`(${name}: ${value})`).matches, feature)).toBe(true);
        await expectOpaqueSurfaces(page);
        expect(await rootTransmission(page)).toBeLessThan(0.01);
        if (feature.name === 'prefers-contrast') {
          for (const style of (await surfaceStyles(page)).filter(style => readingSelectors.includes(style.selector))) {
            // A translucent low-contrast token can win the cascade in only one
            // theme. Measure its visible result instead of asserting token text.
            expect(style.borderContrast, `${theme} ${style.selector} boundary against its solid background`).toBeGreaterThanOrEqual(3);
          }
        }
        if (feature.name !== 'prefers-reduced-transparency') {
          selectedStates.push({ state: 'pending-100', outlines: await expectSelectedBoundaries(page) });
          await setTransmission(page, 0); await setTransmission(page, 0, true);
          await expectOpaqueSurfaces(page);
          selectedStates.push({ state: 'committed-and-preview-0', outlines: await expectSelectedBoundaries(page) });
        }
        // A further committed/preview update cannot defeat the active preference.
        await setTransmission(page, 100);
        await setTransmission(page, 55, true);
        await expectOpaqueSurfaces(page);
        expect(await rootTransmission(page)).toBeLessThan(0.01);
        if (feature.name !== 'prefers-reduced-transparency') {
          selectedStates.push({ state: 'committed-100-preview-55', outlines: await expectSelectedBoundaries(page) });
          // Selection must not replace the stronger external keyboard-focus ring.
          await page.keyboard.press('Tab');
          await expect(page.locator('#selected-nav')).toBeFocused();
          expect(await page.locator('#selected-nav').evaluate(element => element.matches(':focus-visible'))).toBe(true);
          const focused = (await surfaceStyles(page, ['#selected-nav']))[0]!;
          expect(focused.outlineWidth).toBeGreaterThan(selectedStates[0]!.outlines[0]!.width);
          expect(focused.outlineOffset).toBeGreaterThanOrEqual(0);
          expect(focused.outlineContrast).toBeGreaterThanOrEqual(3);
          await testInfo.attach('selected-control-outlines', { body: JSON.stringify({ theme, feature, states: selectedStates,
            focusedNavigation: { width: focused.outlineWidth, offset: focused.outlineOffset, contrast: focused.outlineContrast } }, null, 2), contentType: 'application/json' });
        }
        // Restoring the emulated browser preference restores the pending preview.
        await cdp.send('Emulation.setEmulatedMedia', { features: [] });
        await expectReadableText(page);
        expect(await rootAlpha(page)).toBeLessThan(215);
        expect(await rootAlpha(page)).toBeGreaterThan(previewAlpha + 30);
        expect(await rootTransmission(page)).toBeGreaterThan(0.25);
      } finally {
        await cdp.send('Emulation.setEmulatedMedia', { features: [] });
        await cdp.detach();
      }
    });
  }
}
