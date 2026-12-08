/* global MediaQueryList, Node, SVGElement, SVGElementTagNameMap, SVGFilterElement, Window */
import { createGlassOpticsMaps } from './glass-optics-map';
import type { GlassOpticsGeometry, GlassOpticsMaps } from './glass-optics-map';

export interface GlassOpticsSnapshot {
  surfaces: number;
  ready: number;
  pending: number;
  fallback: number;
  scans: number;
  builds: number;
  pixelsBuilt: number;
  retainedPixels: number;
  failures: number;
  framesScheduled: number;
  limited: number;
  geometry: Array<GlassOpticsGeometry & { pixelWidth: number; pixelHeight: number; pixels: number; builds: number }>;
}
export interface GlassOpticsInstallation { dispose(): void; snapshot(): GlassOpticsSnapshot }

const SURFACES = ['.conversation-popup', '.conversation-dialog', '.companion-drawer', '.sidebar', '.chat-header', '.composer', '.memory-tabs', '.settings-tabs'];
const SURFACE_SELECTOR = SURFACES.join(',');
const HISTORY = '.message-list, .transcript-inner, .message, .reply-bubbles, .reply-bubble, .chat-markdown';
const FILTER = '--glass-optical-filter', CAUSTICS = '--glass-optical-caustics', ATTRIBUTE = 'data-glass-optics';
const SVG = 'http://www.w3.org/2000/svg', MAX_SURFACES = 8;
let installationSequence = 0;
interface StyleValue { value: string; priority: string }
interface OwnedStyle { before: StyleValue; last: StyleValue | null }
interface FilterResource {
  node: SVGFilterElement;
  displacement: SVGElement;
  blur: SVGElement;
  tones: SVGElement[];
  maps: GlassOpticsMaps;
  key: string;
  id: string;
}
interface Decoder { promise: Promise<void>; cancel(): void }
interface PendingBuild { revision: number; decoders: Decoder[]; maps: GlassOpticsMaps; resource: FilterResource | null; frames: Set<number> }
interface Surface {
  element: HTMLElement;
  styles: Map<string, OwnedStyle>;
  beforeAttribute: string | null;
  lastAttribute: string | null;
  touchedAttribute: boolean;
  geometry: GlassOpticsGeometry;
  key: string;
  failedKey: string | null;
  revision: number;
  timer: number | null;
  pending: PendingBuild | null;
  resource: FilterResource | null;
  ready: boolean;
  builds: number;
}
const emptySnapshot = (): GlassOpticsSnapshot => ({ surfaces: 0, ready: 0, pending: 0, fallback: 0, scans: 0, builds: 0, pixelsBuilt: 0, retainedPixels: 0, failures: 0, framesScheduled: 0, limited: 0, geometry: [] });

/** Shared renderer optics. No platform, IPC, content capture or business API. */
export const installGlassOptics = (root: HTMLElement): GlassOpticsInstallation => {
  const document = root?.ownerDocument;
  const view = document?.defaultView as (Window & typeof globalThis) | null;
  if (!document || !view) return { dispose: () => undefined, snapshot: emptySnapshot };
  let disposed = false, scanningFrame: number | null = null, filterSequence = 0;
  const counts = { scans: 0, builds: 0, pixelsBuilt: 0, failures: 0, framesScheduled: 0, limited: 0 };
  const surfaces = new Map<HTMLElement, Surface>(), frames = new Set<number>(), retiring = new Set<FilterResource>();
  let supported = false;
  try { supported = Boolean(typeof view.matchMedia === 'function' && typeof view.requestAnimationFrame === 'function' && typeof view.cancelAnimationFrame === 'function' && view.CSS?.supports?.('backdrop-filter', 'url("#deskpet-optics-probe")') && view.SVGFEDisplacementMapElement && typeof view.Image === 'function' && typeof view.ResizeObserver === 'function' && typeof view.MutationObserver === 'function'); } catch { supported = false; }
  if (!supported) return { dispose: () => undefined, snapshot: emptySnapshot };
  const opaqueQueries = ['(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)', '(forced-colors: active)'].map(query => view.matchMedia(query));
  const darkQuery = view.matchMedia('(prefers-color-scheme: dark)');
  const narrowQuery = view.matchMedia('(max-width: 1100px)');
  let resolutionQuery: MediaQueryList | null = null;
  const svg = document.createElementNS(SVG, 'svg'), definitions = document.createElementNS(SVG, 'defs');
  svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); svg.setAttribute('data-glass-optics-definitions', '');
  svg.style.position = 'absolute'; svg.style.overflow = 'hidden'; svg.style.pointerEvents = 'none'; svg.append(definitions);
  (document.body ?? root).append(svg);
  const installation = ++installationSequence;
  const readStyle = (element: HTMLElement, name: string): StyleValue => ({ value: element.style.getPropertyValue(name), priority: element.style.getPropertyPriority(name) });
  const writeStyle = (surface: Surface, name: string, value: string): void => {
    let owned = surface.styles.get(name);
    if (!owned) { owned = { before: readStyle(surface.element, name), last: null }; surface.styles.set(name, owned); }
    if (surface.element.style.getPropertyValue(name) !== value || surface.element.style.getPropertyPriority(name)) surface.element.style.setProperty(name, value);
    owned.last = readStyle(surface.element, name);
  };
  const writeAttribute = (surface: Surface, value: 'ready' | 'fallback'): void => {
    if (surface.element.getAttribute(ATTRIBUTE) !== value) surface.element.setAttribute(ATTRIBUTE, value);
    surface.lastAttribute = value; surface.touchedAttribute = true;
  };
  const frame = (callback: () => void): number => {
    counts.framesScheduled++;
    const id = view.requestAnimationFrame(() => { frames.delete(id); if (!disposed) callback(); }); frames.add(id); return id;
  };
  const controls = (): { enabled: boolean; fraction: number; dark: boolean } => {
    const style = view.getComputedStyle(root), value = style.getPropertyValue('--glass-level').trim();
    const parsed = /^\d+(?:\.\d+)?%$/u.test(value) ? Number.parseFloat(value) / 100 : 0;
    const fraction = Math.min(1, Math.max(0, parsed));
    const dark = style.colorScheme === 'dark' || (style.colorScheme.includes('dark') && style.colorScheme.includes('light') && darkQuery.matches);
    return { enabled: supported && fraction > 0 && !opaqueQueries.some(query => query.matches), fraction, dark };
  };
  const visible = (element: HTMLElement): boolean => {
    if (!root.isConnected || !element.isConnected || element.closest(HISTORY) || element.closest('[hidden], [aria-hidden="true"], dialog:not([open])')) return false;
    if (element.matches('.settings-tabs') && !narrowQuery.matches) return false;
    const style = view.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
  };
  const measure = (element: HTMLElement): GlassOpticsGeometry => {
    const bounds = element.getBoundingClientRect(), style = view.getComputedStyle(element);
    return { width: Math.round(bounds.width * 4) / 4, height: Math.round(bounds.height * 4) / 4,
      radius: Math.min(Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0), bounds.width / 2, bounds.height / 2), dpr: Math.max(.1, view.devicePixelRatio || 1) };
  };
  const geometryKey = (geometry: GlassOpticsGeometry): string => [geometry.width, geometry.height, geometry.radius, Math.round(geometry.dpr * 1000)].join(':');
  const fallback = (surface: Surface): void => { surface.ready = false; writeStyle(surface, FILTER, 'none'); writeStyle(surface, CAUSTICS, 'none'); writeAttribute(surface, 'fallback'); };
  const cancelPending = (surface: Surface): void => {
    surface.revision++;
    if (surface.timer !== null) { view.clearTimeout(surface.timer); surface.timer = null; }
    const pending = surface.pending; surface.pending = null;
    if (pending) { for (const decoder of pending.decoders) decoder.cancel(); for (const id of pending.frames) { view.cancelAnimationFrame(id); frames.delete(id); } pending.resource?.node.remove(); }
  };
  const resourceParameters = (surface: Surface, resource: FilterResource): void => {
    const current = controls(), style = view.getComputedStyle(surface.element);
    const parsedSoftness = Number.parseFloat(style.getPropertyValue('--glass-optical-softness'));
    const softness = Number.isFinite(parsedSoftness) ? Math.max(0, Math.min(6, parsedSoftness)) : 1.1;
    resource.displacement.setAttribute('scale', String(current.enabled ? -current.fraction * 44 : 0));
    resource.blur.setAttribute('stdDeviation', String(softness));
    for (const tone of resource.tones) tone.setAttribute('slope', current.dark ? '.54' : '1');
  };
  const activate = (surface: Surface): void => {
    const resource = surface.resource;
    if (!resource || resource.key !== surface.key || !controls().enabled) { fallback(surface); return; }
    resourceParameters(surface, resource);
    writeStyle(surface, FILTER, 'url("#' + resource.id + '")');
    writeStyle(surface, CAUSTICS, 'url("' + resource.maps.causticsURL + '")'); writeAttribute(surface, 'ready'); surface.ready = true;
  };
  const decode = (url: string): Decoder => {
    const image = new view.Image(); let finished = false, rejectPending: (error: Error) => void = () => undefined;
    let timer: number | null = null;
    const promise = new Promise<void>((resolve, reject) => {
      rejectPending = reject;
      const finish = (error?: Error): void => {
        if (finished) return; finished = true;
        if (timer !== null) view.clearTimeout(timer); image.onload = image.onerror = null;
        if (error) reject(error); else resolve();
      };
      timer = view.setTimeout(() => finish(new Error('glassOptics.decodeTimeout')), 2_000);
      image.onerror = () => finish(new Error('glassOptics.decodeFailed'));
      image.onload = () => { if (typeof image.decode !== 'function') finish(); };
      image.src = url;
      if (typeof image.decode === 'function') void image.decode().then(() => finish(), () => finish(new Error('glassOptics.decodeFailed')));
    });
    return { promise, cancel: () => { if (!finished) { finished = true; if (timer !== null) view.clearTimeout(timer); image.onload = image.onerror = null; rejectPending(new Error('glassOptics.cancelled')); } image.src = ''; } };
  };
  const makeResource = (surface: Surface, maps: GlassOpticsMaps): FilterResource => {
    const node = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
      const element = document.createElementNS(SVG, tag); for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value)); return element;
    };
    let id = '';
    do { id = 'deskpet-optical-' + installation + '-' + ++filterSequence; } while (document.getElementById(id));
    const geometry = surface.geometry, margin = 26;
    const filter = node('filter', { id, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB', x: -margin, y: -margin, width: geometry.width + margin * 2, height: geometry.height + margin * 2 });
    const image = node('feImage', { x: 0, y: 0, width: geometry.width, height: geometry.height, preserveAspectRatio: 'none', result: 'normalRaw', href: maps.normalURL });
    // Subtract the map's constant reference channel before adding float .5.
    // Equal R/G/B remains exactly neutral through Chromium's image pipeline.
    const k = 255 / 256;
    const neutral = node('feColorMatrix', { in: 'normalRaw', result: 'normal', type: 'matrix',
      values: [k, 0, -k, 0, .5, 0, k, -k, 0, .5, 0, 0, 0, 0, .5, 0, 0, 0, 1, 0].join(' ') });
    const blur = node('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: 1.1, result: 'softBackdrop' });
    const displacement = node('feDisplacementMap', { in: 'softBackdrop', in2: 'normal', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G', result: 'refractedBackdrop' });
    const transfer = node('feComponentTransfer', { in: 'refractedBackdrop' });
    const tones = [node('feFuncR', { type: 'linear', slope: 1 }), node('feFuncG', { type: 'linear', slope: 1 }), node('feFuncB', { type: 'linear', slope: 1 })]; transfer.append(...tones);
    filter.append(image, neutral, blur, displacement, transfer); definitions.append(filter);
    return { node: filter, displacement, blur, tones, maps, key: surface.key, id };
  };
  const build = (surface: Surface): void => {
    surface.timer = null;
    if (disposed || !surfaces.has(surface.element) || !controls().enabled || !visible(surface.element)) return;
    // A due timer can run before RO/the next frame observes a newer DOM size.
    // Requeue that real geometry instead of baking the stale measured key.
    if (geometryKey(measure(surface.element)) !== surface.key) { syncSurface(surface); return; }
    const revision = surface.revision;
    let maps: GlassOpticsMaps;
    try { maps = createGlassOpticsMaps(document, surface.geometry); counts.builds++; counts.pixelsBuilt += maps.pixels; surface.builds++; }
    catch { surface.failedKey = surface.key; counts.failures++; fallback(surface); return; }
    const pending: PendingBuild = { revision, decoders: [decode(maps.normalURL), decode(maps.causticsURL)], maps, resource: null, frames: new Set() }; surface.pending = pending;
    const valid = (): boolean => !disposed && surface.pending === pending && surface.revision === revision && surfaces.has(surface.element) && controls().enabled && visible(surface.element);
    const release = (): void => { for (const decoder of pending.decoders) decoder.cancel(); };
    const discard = (): void => { if (surface.pending === pending) surface.pending = null; pending.resource?.node.remove(); release(); };
    void Promise.all(pending.decoders.map(item => item.promise)).then(() => {
      if (!valid()) { discard(); return; }
      pending.resource = makeResource(surface, maps);
      const first = frame(() => {
        pending.frames.delete(first);
        const second = frame(() => {
          pending.frames.delete(second);
          if (!valid()) { discard(); return; }
          const resource = pending.resource;
          if (!resource) return;
          const previous = surface.resource; surface.resource = resource; surface.pending = null; surface.failedKey = null;
          activate(surface); release();
          if (previous) { retiring.add(previous); frame(() => { previous.node.remove(); retiring.delete(previous); }); }
        }); pending.frames.add(second);
      }); pending.frames.add(first);
    }).catch(() => {
      if (surface.pending === pending) { surface.pending = null; pending.resource?.node.remove(); surface.failedKey = surface.key; counts.failures++; fallback(surface); }
      release();
    });
  };
  const syncSurface = (surface: Surface): void => {
    const geometry = measure(surface.element), key = geometryKey(geometry);
    const existing = surface.key !== '', changed = key !== surface.key;
    surface.geometry = geometry; surface.key = key;
    if (!controls().enabled || !visible(surface.element)) { cancelPending(surface); if (surface.resource) resourceParameters(surface, surface.resource); fallback(surface); return; }
    if (surface.resource?.key === key) { if (surface.pending || surface.timer !== null) cancelPending(surface); activate(surface); return; }
    fallback(surface);
    if (surface.failedKey === key || (!changed && (surface.pending || surface.timer !== null))) return;
    cancelPending(surface);
    // Every observer/scan path shares the same trailing geometry debounce.
    // A scan during window resize must not bypass the ResizeObserver delay.
    surface.timer = view.setTimeout(() => build(surface), existing && changed ? 100 : 0);
  };
  const restore = (surface: Surface): void => {
    cancelPending(surface); resizeObserver?.unobserve(surface.element); surface.resource?.node.remove(); surface.resource = null;
    for (const [name, owned] of surface.styles) {
      const current = readStyle(surface.element, name);
      if (!owned.last || current.value !== owned.last.value || current.priority !== owned.last.priority) continue;
      if (owned.before.value) surface.element.style.setProperty(name, owned.before.value, owned.before.priority); else surface.element.style.removeProperty(name);
    }
    if (surface.touchedAttribute && surface.element.getAttribute(ATTRIBUTE) === surface.lastAttribute) {
      if (surface.beforeAttribute === null) surface.element.removeAttribute(ATTRIBUTE); else surface.element.setAttribute(ATTRIBUTE, surface.beforeAttribute);
    }
  };
  const scan = (): void => {
    if (disposed) return; counts.scans++;
    const candidates = new Set<HTMLElement>();
    for (const selector of SURFACES) for (const element of root.querySelectorAll<HTMLElement>(selector)) if (visible(element)) candidates.add(element);
    const selected = [...candidates].slice(0, MAX_SURFACES); counts.limited = Math.max(0, candidates.size - selected.length);
    const keep = new Set(selected);
    for (const [element, surface] of surfaces) if (!keep.has(element)) { restore(surface); surfaces.delete(element); }
    for (const element of selected) {
      let surface = surfaces.get(element);
      if (!surface) { const geometry = measure(element); surface = { element, styles: new Map(), beforeAttribute: element.getAttribute(ATTRIBUTE), lastAttribute: null, touchedAttribute: false, geometry, key: '', failedKey: null, revision: 0, timer: null, pending: null, resource: null, ready: false, builds: 0 }; surfaces.set(element, surface); resizeObserver?.observe(element); }
      syncSurface(surface);
    }
  };
  const scheduleScan = (): void => { if (scanningFrame !== null || disposed) return; scanningFrame = frame(() => { scanningFrame = null; scan(); }); };
  const resizeObserver = supported ? new view.ResizeObserver(records => {
    let rootChanged = false;
    for (const record of records) { if (record.target === root) rootChanged = true; else { const surface = surfaces.get(record.target as HTMLElement); if (surface) syncSurface(surface); } }
    if (rootChanged) scheduleScan();
  }) : null;
  const sync = (): void => { if (!disposed) for (const surface of surfaces.values()) syncSurface(surface); };
  const rootObserver = supported ? new view.MutationObserver(records => { sync(); if (records.some(record => record.attributeName !== 'style')) scheduleScan(); }) : null;
  const relevantNode = (node: Node): boolean => {
    if (!(node instanceof view.Element) || node === svg || svg.contains(node) || node.closest(HISTORY)) return false;
    return node.matches(SURFACE_SELECTOR) || Boolean(node.querySelector(SURFACE_SELECTOR));
  };
  const routeObserver = supported ? new view.MutationObserver(records => {
    for (const record of records) {
      const target = record.target instanceof view.Element ? record.target : record.target.parentElement;
      // A streaming token in history must not trigger scanning, measuring or baking.
      if (!target || target === svg || svg.contains(target) || target.closest(HISTORY)) continue;
      if (record.type === 'attributes' ? relevantNode(target) : [...record.addedNodes, ...record.removedNodes].some(relevantNode)) { scheduleScan(); break; }
    }
  }) : null;
  const onDPR = (): void => { bindDPR(); for (const surface of surfaces.values()) syncSurface(surface); scheduleScan(); };
  const bindDPR = (): void => { resolutionQuery?.removeEventListener('change', onDPR); resolutionQuery = view.matchMedia('(resolution: ' + (view.devicePixelRatio || 1) + 'dppx)'); resolutionQuery.addEventListener('change', onDPR); };
  rootObserver?.observe(root, { attributes: true, attributeFilter: ['style', 'data-theme', 'class'] });
  routeObserver?.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open', 'inert', 'aria-hidden'] });
  resizeObserver?.observe(root);
  for (const query of opaqueQueries) query.addEventListener('change', sync);
  darkQuery.addEventListener('change', sync); narrowQuery.addEventListener('change', scheduleScan); view.addEventListener('resize', scheduleScan); bindDPR(); scan();
  return {
    snapshot: () => ({ surfaces: surfaces.size, ready: [...surfaces.values()].filter(surface => surface.ready).length,
      pending: [...surfaces.values()].filter(surface => surface.pending || surface.timer !== null).length,
      fallback: [...surfaces.values()].filter(surface => !surface.ready).length, ...counts,
      retainedPixels: [...surfaces.values()].reduce((total, surface) => total + (surface.resource?.maps.pixels ?? 0) + (surface.pending?.maps.pixels ?? 0), 0),
      geometry: [...surfaces.values()].map(surface => ({ ...surface.geometry, pixelWidth: surface.resource?.maps.pixelWidth ?? 0, pixelHeight: surface.resource?.maps.pixelHeight ?? 0, pixels: surface.resource?.maps.pixels ?? 0, builds: surface.builds })) }),
    dispose: () => {
      if (disposed) return; disposed = true; rootObserver?.disconnect(); routeObserver?.disconnect(); resizeObserver?.disconnect();
      for (const query of opaqueQueries) query.removeEventListener('change', sync);
      darkQuery.removeEventListener('change', sync); narrowQuery.removeEventListener('change', scheduleScan); resolutionQuery?.removeEventListener('change', onDPR); view.removeEventListener('resize', scheduleScan);
      for (const surface of surfaces.values()) restore(surface); surfaces.clear();
      for (const id of frames) view.cancelAnimationFrame(id); frames.clear(); for (const resource of retiring) resource.node.remove(); retiring.clear(); svg.remove();
    },
  };
};
