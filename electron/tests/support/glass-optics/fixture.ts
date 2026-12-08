/* global HTMLImageElement, getComputedStyle */
import type { Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { GlassOpticsInstallation, GlassOpticsSnapshot } from '../../../src/renderer/glass-optics';

declare global {
  interface Window {
    OpticsTestModule: { installGlassOptics(root: HTMLElement): GlassOpticsInstallation };
    controllerFixture: {
      root: HTMLElement; controller: GlassOpticsInstallation; setPercent(percent: number): void;
      decodeOriginal?: typeof HTMLImageElement.prototype.decode;
      decodeReleases?: Array<() => void>;
    };
  }
}

// Transpile only the two renderer modules. No application entry, Electron,
// provider, account, model or bridge is imported by this browser fixture.
const renderer = join(__dirname, '../../../src/renderer');
const names = ['glass-optics-map', 'glass-optics'];
const modules = names.map(name => {
  const source = readFileSync(join(renderer, name + '.ts'), 'utf8');
  const result = ts.transpileModule(source, { fileName: name + '.ts', reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  if (result.diagnostics?.length) throw new Error('Optics fixture transpilation failed: ' + name);
  return JSON.stringify('./' + name) + ':function(module,exports,require){\n' + result.outputText + '\n}';
});
const bundle = `(function(global){const modules={${modules.join(',')}};const cache={};function load(id){
  if(cache[id])return cache[id].exports;if(!modules[id])throw Error('Unexpected fixture dependency');
  const module={exports:{}};cache[id]=module;modules[id](module,module.exports,load);return module.exports;
}global.OpticsTestModule=load('./glass-optics');})(globalThis);`;
const ssr = runInNewContext(bundle + 'OpticsTestModule.installGlassOptics(undefined).snapshot()') as GlassOpticsSnapshot;
if (ssr.surfaces !== 0 || ssr.builds !== 0) throw new Error('Optics SSR import must stay inert');
const productionCSS = ['motion.css', 'glass.css', 'console/app.css', 'console/design.css', 'glass-optics.css']
  .map(name => readFileSync(join(renderer, name), 'utf8')).join('\n');
const geometryCSS = `html,body{min-height:100%}.app-shell{height:100dvh}
  .chat-header h1{font-size:16px;margin:0;white-space:nowrap}.composer textarea{height:34px}
  .message-list{min-height:180px}.reply-bubble{max-width:560px}
  .conversation-popup.fixture-menu{left:520px;top:180px;min-height:150px}`;

export type Fault = 'missing-resize-observer' | 'no-canvas' | 'decode-rejection';
export const loadOpticsFixture = async (page: Page, fault?: Fault): Promise<void> => {
  await page.context().setOffline(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(`<style>${productionCSS}\n${geometryCSS}</style>
    <div class="app-shell" id="fixture-root" data-theme="light" data-macos-material="false">
      <aside class="sidebar"><div class="brand"><strong>Synthetic sidebar</strong></div>
        <nav><button class="nav-item active">Local control</button></nav></aside>
      <main class="content"><section class="chat-layout"><div class="chat-pane">
        <header class="chat-header" id="fixture-header"><h1>Optics controller fixture</h1><button>+</button></header>
        <div class="message-list"><div class="transcript-inner"><div class="reply-bubbles" id="fixture-history">
          <div class="reply-bubble"><p>Synthetic local content only.</p></div></div></div></div>
        <div class="composer-region"><form class="composer"><textarea aria-label="Synthetic draft">No account or send handler.</textarea>
          <div class="composer-tools"><button disabled>Local fixture</button></div></form></div>
      </div></section></main></div>`);
  if (fault) await page.evaluate(name => {
    if (name === 'missing-resize-observer') Object.defineProperty(window, 'ResizeObserver', { value: undefined, configurable: true });
    if (name === 'no-canvas') HTMLCanvasElement.prototype.getContext = () => null;
    if (name === 'decode-rejection') HTMLImageElement.prototype.decode = () => Promise.reject(new Error('Synthetic decoder failure'));
  }, fault);
  await page.evaluate(bundle);
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('#fixture-root')!;
    const setPercent = (percent: number): void => {
      root.style.setProperty('--glass-transmission', percent + '%');
      root.style.setProperty('--glass-filter', percent === 0 ? 'none' : 'var(--glass-frost)');
    };
    setPercent(55);
    const header = root.querySelector<HTMLElement>('.chat-header')!;
    header.style.setProperty('--glass-optical-filter', 'blur(1px)', 'important');
    header.setAttribute('data-glass-optics', 'fixture-original');
    window.controllerFixture = { root, setPercent, controller: window.OpticsTestModule.installGlassOptics(root) };
  });
};

export const mediaFeatures = [
  { name: 'prefers-reduced-transparency', value: 'no-preference' }, { name: 'prefers-contrast', value: 'no-preference' },
  { name: 'forced-colors', value: 'none' }, { name: 'prefers-color-scheme', value: 'light' },
];
export const snapshot = (page: Page): Promise<GlassOpticsSnapshot> => page.evaluate(() => window.controllerFixture.controller.snapshot());
export const inspect = async (page: Page) => {
  const state = await page.evaluate(() => ({ snapshot: window.controllerFixture.controller.snapshot(),
    resources: [...document.querySelectorAll('svg[data-glass-optics-definitions] filter')].map(filter => ({
      id: filter.id, map: filter.querySelector('feImage')!.getAttribute('href')!,
      scale: Number(filter.querySelector('feDisplacementMap')!.getAttribute('scale')),
      blur: Number(filter.querySelector('feGaussianBlur')!.getAttribute('stdDeviation')),
      tone: filter.querySelector('feComponentTransfer feFuncR')!.getAttribute('slope'),
    })),
    surfaces: [...window.controllerFixture.root.querySelectorAll<HTMLElement>('.sidebar,.chat-header,.composer,.conversation-popup')].map(element => ({
      filter: element.style.getPropertyValue('--glass-optical-filter'), backdrop: getComputedStyle(element).backdropFilter,
      caustics: getComputedStyle(element).backgroundImage.includes('data:image'),
      foreground: [...element.querySelectorAll('strong,h1,textarea,button')].map(child => getComputedStyle(child).filter),
    })), defs: document.querySelectorAll('[data-glass-optics-definitions]').length,
  }));
  return { ...state, resources: state.resources.map(({ map, ...resource }) => ({ ...resource,
    mapSHA256: createHash('sha256').update(map).digest('hex') })) };
};
