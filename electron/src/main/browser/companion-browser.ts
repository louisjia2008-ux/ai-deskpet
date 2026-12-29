import { BrowserWindow, nativeImage, session } from 'electron';
import type { Session, WebContents } from 'electron';
import { isIP } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { defaultResolver, isPrivateAddress } from '../tools/web-reader';
import type { HostResolver } from '../tools/web-reader';
import { ownerMayNod, ownerStep } from './browser-rules';
import { publicWebUrl } from './web-address';
import type { OwnerStep } from './browser-rules';
import { PAGE_SCRIPT } from './page-script';
import type { ElementFacts, PageElement, PageLook } from './page-script';

export const BROWSER_PARTITION = 'persist:companion-browser';
const WORLD = 1742;
const TEXT_LIMIT = 6_000;
const OWNER_PAUSE_MS = 5_000;
const LOAD_LIMIT_MS = 20_000;
const PAGE_LIMIT_MS = 8_000;
/** The listener takes a PNG of at most 2 MB. */
const PICTURE_WIDTH = 1_120;
const PICTURE_BYTES = 1_800_000;

export interface PageView { url: string; title: string; text: string; more?: { nextOffset: number; textLength: number }; elements: PageElement[]; elementsNotListed?: number }
export type BrowserOutcome = PageView | { ok: false; reason: 'owner-step' | 'owner-using' | 'in-use' | 'closed' | 'missing' | 'covered' | 'disabled' | 'not-text' | 'no-option' | 'load-failed' | 'silent'; nod?: OwnerNod; step?: OwnerStep; name?: string };

/** One control on one page, as the program read it. */
export interface OwnerNod { ref: string; name: string; words: string; url: string; host: string }

export interface CompanionBrowserOptions { title(host: string): string; resolver?: HostResolver }

class PageSilentError extends Error {}
const within = async <T>(work: Promise<T>, limit: number): Promise<T> => {
  const timer = new AbortController();
  try { return await Promise.race([work, wait(limit, undefined, { signal: timer.signal }).then((): never => { throw new PageSilentError('browser.silent'); })]); }
  finally { timer.abort(); work.catch(() => undefined); }
};

/** Her own browser: a normal window the owner can see and take over at any moment. It keeps its own sign-ins,
 * apart from Chrome and Safari, and nothing in it can reach DeskPet. */
export class CompanionBrowser {
  #window: BrowserWindow | null = null;
  #prepared: Session | null = null;
  #acting = 0;
  #ownerAt = 0;
  #failed = false;
  #run: string | null = null;
  #closedDuring: string | null = null;
  readonly #hosts = new Map<string, { allowed: boolean; at: number }>();

  constructor(private readonly options: CompanionBrowserOptions) {}

  /** Sites the owner has let her open. They last as long as the window does. */
  readonly sites = new Set<string>();

  /** The owner closed the window during this turn, so nothing will open again in it and there is nothing to ask. */
  stopped(runId: string): boolean { return this.#closedDuring === runId; }

  /** The turn is over, so another conversation may use the window. */
  finished(runId: string): void { if (this.#run === runId) this.#run = null; }

  /** There is one window. While one conversation's turn uses it, another must not turn the page under it. */
  #taken(runId: string): boolean { return this.#window !== null && this.#run !== null && this.#run !== runId; }

  #session(): Session {
    if (this.#prepared) return this.#prepared;
    const own = session.fromPartition(BROWSER_PARTITION);
    own.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    own.setPermissionCheckHandler(() => false);
    // The page sees an ordinary browser, not the name and version of this app.
    own.setUserAgent(own.getUserAgent().replace(/\s(?!Chrome|Safari|AppleWebKit|Mozilla|Version)[\w.-]+\/[\w.-]+(?=\s|$)/gu, ''));
    own.on('will-download', event => event.preventDefault());
    own.webRequest.onBeforeRequest((details, callback) => {
      if (/^(?:data|blob):/iu.test(details.url)) { callback({}); return; }
      const secure = details.url.replace(/^http:/iu, 'https:').replace(/^ws:/iu, 'wss:');
      if (!publicWebUrl(secure)) { callback({ cancel: true }); return; }
      void this.#publicHost(new URL(secure).hostname).then(allowed => callback(!allowed ? { cancel: true } : secure === details.url ? {} : { redirectURL: secure }));
    });
    return this.#prepared = own;
  }

  /** A public name can still point at this Mac or the home network. A name that cannot be looked up is left to fail by itself. */
  async #publicHost(host: string): Promise<boolean> {
    if (isIP(host.replace(/^\[|\]$/gu, ''))) return true;
    const known = this.#hosts.get(host);
    if (known && Date.now() - known.at < 60_000) return known.allowed;
    const allowed = await (this.options.resolver ?? defaultResolver)(host).then(found => !found.some(item => isPrivateAddress(item.address)), () => true);
    if (this.#hosts.size > 500) this.#hosts.clear();
    this.#hosts.set(host, { allowed, at: Date.now() });
    return allowed;
  }

  #create(): BrowserWindow {
    const window = new BrowserWindow({ width: 1120, height: 800, minWidth: 480, minHeight: 400, show: false, title: this.options.title(''),
      webPreferences: { session: this.#session(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, safeDialogs: true, spellcheck: false } });
    const contents = window.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      if (publicWebUrl(url)) void contents.loadURL(url).catch(() => undefined);
      return { action: 'deny' };
    });
    const onlyWeb = (details: { url: string; isMainFrame: boolean; preventDefault(): void }): void => {
      if (details.isMainFrame && !publicWebUrl(details.url.replace(/^http:/iu, 'https:'))) details.preventDefault();
    };
    contents.on('will-navigate', onlyWeb);
    contents.on('will-redirect', onlyWeb);
    // Closing the window is how the owner stops her, so it does not wait for a page that is stuck or asks to stay.
    window.on('close', event => { event.preventDefault(); window.destroy(); });
    contents.on('will-prevent-unload', event => event.preventDefault());
    window.on('page-title-updated', event => event.preventDefault());
    const retitle = (): void => { if (!window.isDestroyed()) window.setTitle(this.options.title(this.#host(contents))); };
    contents.on('did-navigate', () => { this.#failed = false; retitle(); });
    // -3 is a load the page or a newer one replaced.
    contents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => { if (isMainFrame && code !== -3) this.#failed = true; });
    contents.on('did-navigate-in-page', retitle);
    contents.on('input-event', (_event, input) => {
      if (this.#acting === 0 && ['mouseDown', 'rawKeyDown', 'keyDown', 'char'].includes(input.type)) this.#ownerAt = Date.now();
    });
    window.on('closed', () => { if (this.#window === window) { this.#window = null; this.sites.clear(); this.#closedDuring = this.#run; } });
    return this.#window = window;
  }

  #host(contents: WebContents): string { try { return new URL(contents.getURL()).hostname.replace(/^www\./u, ''); } catch { return ''; } }

  async #page<T>(contents: WebContents, expression: string): Promise<T> {
    const asked = contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: PAGE_SCRIPT }])
      .then(() => contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `globalThis.deskpetPage.${expression}` }])) as Promise<T>;
    // A page that shows a dialog or never stops loading does not answer at all.
    return within(asked, PAGE_LIMIT_MS);
  }

  async #settle(contents: WebContents, signal: AbortSignal): Promise<void> {
    await wait(350, undefined, { signal });
    for (let waited = 0; waited < 15_000 && !contents.isDestroyed() && contents.isLoadingMainFrame(); waited += 150) await wait(150, undefined, { signal });
    // What has arrived by now is what there is to work with.
    if (!contents.isDestroyed() && contents.isLoadingMainFrame()) contents.stop();
    await wait(350, undefined, { signal });
  }

  async #view(window: BrowserWindow, offset = 0, find = ''): Promise<BrowserOutcome> {
    const contents = window.webContents;
    if (this.#failed) return { ok: false, reason: 'load-failed' };
    const look = await this.#page<PageLook>(contents, `look(${JSON.stringify({ offset, limit: TEXT_LIMIT, find })})`);
    const end = offset + look.text.length;
    return { url: contents.getURL().slice(0, 1_000), title: contents.getTitle().slice(0, 200), text: look.text,
      ...(end < look.textLength ? { more: { nextOffset: end, textLength: look.textLength } } : {}),
      elements: look.elements, ...(look.total > look.elements.length ? { elementsNotListed: look.total - look.elements.length } : {}) };
  }

  /** A new message from the owner means they are done with whatever they were doing in the window. */
  #begin(runId: string): void {
    if (this.#run !== runId) this.#ownerAt = 0;
    this.#run = runId;
  }

  /** The window for this turn, or why she should leave it alone. */
  #ready(runId: string): BrowserWindow | { ok: false; reason: 'closed' | 'owner-using' | 'in-use' } {
    if (this.#taken(runId)) return { ok: false, reason: 'in-use' };
    this.#begin(runId);
    if (!this.#window) return { ok: false, reason: 'closed' };
    if (Date.now() - this.#ownerAt < OWNER_PAUSE_MS) return { ok: false, reason: 'owner-using' };
    return this.#window;
  }

  async #act(window: BrowserWindow, signal: AbortSignal | null, work: () => Promise<BrowserOutcome>): Promise<BrowserOutcome> {
    this.#acting++;
    try { return await work(); }
    catch (error) {
      signal?.throwIfAborted();
      // The window went away halfway, or the page stopped answering. Both are something to tell the owner, not a crash.
      if (this.#window !== window || window.isDestroyed()) return { ok: false, reason: 'closed' };
      if (error instanceof PageSilentError) return { ok: false, reason: 'silent' };
      throw error;
    }
    finally { this.#acting--; }
  }

  async goTo(runId: string, address: string, signal: AbortSignal): Promise<BrowserOutcome> {
    if (this.#taken(runId)) return { ok: false, reason: 'in-use' };
    this.#begin(runId);
    // Closing the window is how the owner says stop.
    if (this.stopped(runId)) return { ok: false, reason: 'closed' };
    if (this.#window && Date.now() - this.#ownerAt < OWNER_PAUSE_MS) return { ok: false, reason: 'owner-using' };
    const url = new URL(address);
    // The Mac may reach a site through a proxy that knows names its own lookup does not, so only a private answer stops it here.
    const safe = publicWebUrl(url.href) && await this.#publicHost(url.hostname);
    signal.throwIfAborted();
    if (!safe) return { ok: false, reason: 'load-failed' };
    const window = this.#window ?? this.#create();
    if (!window.isVisible()) window.showInactive();
    return this.#act(window, signal, async () => {
      this.#failed = false;
      const contents = window.webContents;
      const loaded = contents.loadURL(url.href).then(() => false, error => (error as { code?: string }).code !== 'ERR_ABORTED');
      const failed = await Promise.race([loaded, wait(LOAD_LIMIT_MS, 'slow' as const, { signal })]);
      signal.throwIfAborted();
      if (this.#window !== window) return { ok: false, reason: 'closed' };
      if (failed === 'slow') {
        const arrived = this.#host(contents) === url.hostname.replace(/^www\./u, '') || contents.getURL().startsWith('https:') && !contents.isWaitingForResponse();
        contents.stop();
        if (!arrived) return { ok: false, reason: 'load-failed' };
      } else if (failed) return { ok: false, reason: 'load-failed' };
      await this.#settle(window.webContents, signal);
      return this.#window === window ? this.#view(window) : { ok: false, reason: 'closed' };
    });
  }

  async look(runId: string, offset: number, find = ''): Promise<BrowserOutcome> {
    const window = this.#ready(runId);
    return 'reason' in window ? window : this.#act(window, null, () => this.#view(window, offset, find));
  }

  #facts(window: BrowserWindow, ref: string): Promise<ElementFacts | null> { return this.#page(window.webContents, `facts(${JSON.stringify(ref)})`); }

  /** Shows the owner exactly which control is theirs. */
  async #leaveToOwner(window: BrowserWindow, ref: string, step: OwnerStep, name: string, facts?: ElementFacts): Promise<BrowserOutcome> {
    await this.#page(window.webContents, `mark(${JSON.stringify(ref)})`);
    window.showInactive(); window.moveTop();
    const { webContents } = window;
    return { ok: false, reason: 'owner-step', step, name, ...(facts && step === 'commit' && ownerMayNod(facts)
      ? { nod: { ref, name, words: facts.words, url: webContents.getURL(), host: this.#host(webContents) } } : {}) };
  }

  async #input(contents: WebContents, command: string, input: Record<string, unknown>): Promise<void> {
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
    await within(contents.debugger.sendCommand(command, input) as Promise<unknown>, PAGE_LIMIT_MS);
  }

  async #press(contents: WebContents, x: number, y: number): Promise<void> {
    const point = { x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 };
    await this.#input(contents, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await this.#input(contents, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point });
    await this.#input(contents, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
  }

  async click(runId: string, ref: string, signal: AbortSignal): Promise<BrowserOutcome> {
    const window = this.#ready(runId);
    if ('reason' in window) return window;
    return this.#act(window, signal, async () => {
      const facts = await this.#facts(window, ref);
      if (!facts) return { ok: false, reason: 'missing' };
      const step = ownerStep(facts);
      if (step) return this.#leaveToOwner(window, ref, step, facts.name, facts);
      if (facts.disabled) return { ok: false, reason: 'disabled', name: facts.name };
      if (!facts.reachable) return { ok: false, reason: 'covered', name: facts.name };
      signal.throwIfAborted();
      await this.#press(window.webContents, facts.x, facts.y);
      await this.#settle(window.webContents, signal);
      return this.#window === window ? this.#view(window) : { ok: false, reason: 'closed' };
    });
  }

  /** The owner said yes to exactly this control. Anything that changed since makes it a no. */
  async nod(runId: string, step: OwnerNod, signal: AbortSignal): Promise<BrowserOutcome> {
    const window = this.#ready(runId);
    if ('reason' in window) return window;
    return this.#act(window, signal, async () => {
      if (window.webContents.getURL() !== step.url) return { ok: false, reason: 'missing' };
      const facts = await this.#facts(window, step.ref);
      if (!facts || facts.words !== step.words || !ownerMayNod(facts)) return { ok: false, reason: 'missing' };
      signal.throwIfAborted();
      await this.#press(window.webContents, facts.x, facts.y);
      await this.#settle(window.webContents, signal);
      return this.#window === window ? this.#view(window) : { ok: false, reason: 'closed' };
    });
  }

  /** What the window shows now, small enough for a chat. Works while the window is behind others. */
  async picture(): Promise<Buffer | null> {
    const window = this.#window;
    if (!window) return null;
    this.#acting++;
    try {
      const { webContents } = window;
      if (!webContents.debugger.isAttached()) webContents.debugger.attach('1.3');
      const { data } = await within(webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }) as Promise<{ data: string }>, PAGE_LIMIT_MS);
      const full = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      if (full.isEmpty()) return null;
      for (let width = Math.min(PICTURE_WIDTH, full.getSize().width); width >= 400; width = Math.round(width * 0.75)) {
        const png = full.resize({ width, quality: 'best' }).toPNG();
        if (png.length <= PICTURE_BYTES) return png;
      }
      return null;
    } finally { this.#acting--; }
  }

  async type(runId: string, ref: string, text: string, search: boolean, signal: AbortSignal): Promise<BrowserOutcome> {
    const window = this.#ready(runId);
    if ('reason' in window) return window;
    const contents = window.webContents;
    return this.#act(window, signal, async () => {
      const facts = await this.#facts(window, ref);
      if (!facts) return { ok: false, reason: 'missing' };
      if (facts.secret) return this.#leaveToOwner(window, ref, 'secret', facts.name);
      if (!facts.text) return { ok: false, reason: 'not-text', name: facts.name };
      if (facts.disabled) return { ok: false, reason: 'disabled', name: facts.name };
      signal.throwIfAborted();
      if (facts.select) {
        if (!await this.#page<boolean>(contents, `choose(${JSON.stringify(ref)}, ${JSON.stringify(text)})`)) return { ok: false, reason: 'no-option', name: facts.name };
      } else {
        if (!await this.#page<boolean>(contents, `clear(${JSON.stringify(ref)})`)) return { ok: false, reason: 'covered', name: facts.name };
        await this.#input(contents, 'Input.insertText', { text });
        if (search) {
          // Enter would send a form or a message anywhere else.
          if (!facts.search) return this.#leaveToOwner(window, ref, 'commit', facts.name);
          for (const type of ['keyDown', 'keyUp']) await this.#input(contents, 'Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
        }
      }
      await this.#settle(contents, signal);
      return this.#window === window ? this.#view(window) : { ok: false, reason: 'closed' };
    });
  }

  /** Brings the window forward for a step only the owner can do, such as signing in. */
  handOver(runId: string): boolean {
    if (this.#taken(runId)) return false;
    this.#begin(runId);
    if (!this.#window) return false;
    this.#window.show(); this.#window.focus();
    return true;
  }

  async clear(): Promise<void> {
    this.close();
    const own = this.#session();
    await own.clearStorageData(); await own.clearCache(); await own.clearAuthCache();
  }

  close(): void {
    const window = this.#window;
    this.#window = null; this.#run = null; this.#closedDuring = null; this.sites.clear();
    if (window && !window.isDestroyed()) window.destroy();
  }
}
