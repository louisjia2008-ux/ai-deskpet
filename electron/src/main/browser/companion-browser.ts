import { BrowserWindow, nativeImage, session } from 'electron';
import type { NativeImage, Session, WebContents } from 'electron';
import { isIP } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { defaultResolver, isPrivateAddress } from '../tools/web-reader';
import type { HostResolver } from '../tools/web-reader';
import { iconMayPress, ownerMayNod, ownerStep } from './browser-rules';
import { numbered } from './picture-numbers';
import type { Seat } from './picture-numbers';
import { publicWebUrl } from './web-address';
import type { OwnerStep } from './browser-rules';
import { PAGE_SCRIPT } from './page-script';
import type { ElementFacts, PageElement, PageLook, PageOutline } from './page-script';

export const BROWSER_PARTITION = 'persist:companion-browser';
const WORLD = 1742;
const TEXT_LIMIT = 6_000;
/** Characters of one page read out at a time. Short of memory the model reads slowly, so it hears less at once. */
const OUTLINE_LIMIT = 5_000;
const OUTLINE_BRIEF = 2_500;
/** A page counts as finished once nothing has moved or loaded for this long. */
const STILL_MS = 160;
const MOVING_LIMIT_MS = 1_200;
const LOADING_LIMIT_MS = 4_000;
const WAIT_MS = 5_000;
const OWNER_PAUSE_MS = 5_000;
const LOAD_LIMIT_MS = 20_000;
const PAGE_LIMIT_MS = 8_000;
/** The listener takes a PNG of at most 2 MB. */
const PICTURE_WIDTH = 1_120;
const PICTURE_BYTES = 1_800_000;

export interface PageView { url: string; title: string; text: string; more?: { nextOffset: number; textLength: number }; elements: PageElement[]; elementsNotListed?: number }
export type BrowserRefusal = { ok: false; reason: 'owner-step' | 'owner-using' | 'in-use' | 'closed' | 'missing' | 'covered' | 'disabled' | 'not-text' | 'no-option' | 'load-failed' | 'silent'; nod?: OwnerNod; step?: OwnerStep; name?: string };
export type BrowserOutcome = PageView | BrowserRefusal;
export interface PageListing extends PageOutline { url: string; title: string }
export type HandOutcome = PageListing | BrowserRefusal;
/** A picture for the model's eyes, as base64 PNG. */
export interface Glimpse { png: string; width: number; height: number }

/** The same window, one numbered step at a time. */
export interface PageHands {
  open(url: string, signal: AbortSignal): Promise<HandOutcome>;
  read(signal: AbortSignal): Promise<HandOutcome>;
  /** `seen` is what a button without words was recognised as. */
  click(number: number, signal: AbortSignal, seen?: string): Promise<HandOutcome>;
  write(number: number, text: string, search: boolean, signal: AbortSignal): Promise<HandOutcome>;
  more(signal: AbortSignal): Promise<HandOutcome>;
  /** Jumps to these words on the page; asked again, to the next place that says them. */
  find(words: string, signal: AbortSignal): Promise<{ hits: number; at: number; page: HandOutcome }>;
  /** Until the page is no longer what was last read out, or a few seconds are over. */
  pause(signal: AbortSignal, limit?: number): Promise<HandOutcome>;
  back(signal: AbortSignal): Promise<HandOutcome>;
  /** The window with the same numbers drawn in, or only the surroundings of one control. */
  picture(numbers: readonly number[], around?: number): Promise<Glimpse | null>;
}
type Show<T> = (window: BrowserWindow) => Promise<T | BrowserRefusal>;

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
  /** What the page has asked for since the last step and not received yet. */
  readonly #loading = new Set<number>();
  /** How often the page had changed when it was last read out. */
  #read = 0;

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
    const over = (details: { id: number }): void => { this.#loading.delete(details.id); };
    own.webRequest.onCompleted(over); own.webRequest.onErrorOccurred(over);
    own.webRequest.onBeforeRequest((details, callback) => {
      if (['mainFrame', 'xhr', 'script'].includes(details.resourceType)) this.#loading.add(details.id);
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

  async #page<T>(contents: WebContents, expression: string, limit = PAGE_LIMIT_MS): Promise<T> {
    const asked = contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: PAGE_SCRIPT }])
      .then(() => contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `globalThis.deskpetPage.${expression}` }])) as Promise<T>;
    // A page that shows a dialog or never stops loading does not answer at all.
    return within(asked, limit);
  }

  /** Until the page has reacted and come to rest. Something that never stops moving is not waited for. */
  async #settle(contents: WebContents, signal: AbortSignal): Promise<void> {
    // A page that is just being replaced does not answer. Whether the new one does is found out when it is read.
    const edits = (): Promise<number> => this.#page<number>(contents, 'edits()', 1_500).catch(() => -1);
    const start = Date.now();
    await wait(90, undefined, { signal });
    for (let waited = 0; waited < 15_000 && !contents.isDestroyed() && contents.isLoadingMainFrame(); waited += 60) await wait(60, undefined, { signal });
    // What has arrived by now is what there is to work with.
    if (!contents.isDestroyed() && contents.isLoadingMainFrame()) contents.stop();
    for (let seen = -2, still = Date.now(); !contents.isDestroyed();) {
      const now = await edits(), loading = this.#loading.size > 0 || contents.isLoadingMainFrame();
      if (now !== seen || loading) { seen = now; if (Date.now() - start < (loading ? LOADING_LIMIT_MS : MOVING_LIMIT_MS)) still = Date.now(); }
      if (Date.now() - still >= STILL_MS) break;
      await wait(40, undefined, { signal });
    }
  }

  async #listing(window: BrowserWindow, limit: number): Promise<PageListing | BrowserRefusal> {
    const contents = window.webContents;
    if (this.#failed) return { ok: false, reason: 'load-failed' };
    const outline = await this.#page<PageOutline>(contents, `outline({ limit: ${limit} })`);
    this.#read = outline.edits;
    return { ...outline, url: contents.getURL().slice(0, 1_000), title: contents.getTitle().slice(0, 200) };
  }

  readonly #whole: Show<PageView> = window => this.#view(window);

  async #view(window: BrowserWindow, offset = 0, find = ''): Promise<PageView | BrowserRefusal> {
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

  async #act<T>(window: BrowserWindow, signal: AbortSignal | null, work: () => Promise<T | BrowserRefusal>): Promise<T | BrowserRefusal> {
    this.#acting++; this.#loading.clear();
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

  goTo(runId: string, address: string, signal: AbortSignal): Promise<BrowserOutcome> { return this.#goTo(runId, address, signal, this.#whole); }

  async #goTo<T>(runId: string, address: string, signal: AbortSignal, show: Show<T>): Promise<T | BrowserRefusal> {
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
      return this.#window === window ? show(window) : { ok: false, reason: 'closed' };
    });
  }

  async look(runId: string, offset: number, find = ''): Promise<BrowserOutcome> {
    const window = this.#ready(runId);
    return 'reason' in window ? window : this.#act(window, null, () => this.#view(window, offset, find));
  }

  #facts(window: BrowserWindow, ref: string, still = false): Promise<ElementFacts | null> { return this.#page(window.webContents, `facts(${JSON.stringify(ref)}, ${still})`); }

  /** Shows the owner exactly which control is theirs. */
  async #leaveToOwner(window: BrowserWindow, ref: string, step: OwnerStep, name: string, facts?: ElementFacts): Promise<BrowserRefusal> {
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
    await this.#page(contents, `point(${point.x}, ${point.y})`);
    await this.#input(contents, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await this.#input(contents, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point });
    await this.#input(contents, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
  }

  click(runId: string, ref: string, signal: AbortSignal): Promise<BrowserOutcome> { return this.#click(runId, ref, signal, this.#whole, false); }

  async #click<T>(runId: string, ref: string, signal: AbortSignal, show: Show<T>, still: boolean, seen = ''): Promise<T | BrowserRefusal> {
    const window = this.#ready(runId);
    if ('reason' in window) return window;
    return this.#act(window, signal, async () => {
      const facts = await this.#facts(window, ref, still);
      if (!facts) return { ok: false, reason: 'missing' };
      const step = iconMayPress(facts, seen) ? null : ownerStep(facts);
      if (step) return this.#leaveToOwner(window, ref, step, facts.name, facts);
      if (facts.disabled) return { ok: false, reason: 'disabled', name: facts.name };
      if (!facts.reachable) return { ok: false, reason: 'covered', name: facts.name };
      signal.throwIfAborted();
      await this.#press(window.webContents, facts.x, facts.y);
      await this.#settle(window.webContents, signal);
      return this.#window === window ? show(window) : { ok: false, reason: 'closed' };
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
    const full = await this.#shot();
    if (!full) return null;
    for (let width = Math.min(PICTURE_WIDTH, full.getSize().width); width >= 400; width = Math.round(width * 0.75)) {
      const png = full.resize({ width, quality: 'best' }).toPNG();
      if (png.length <= PICTURE_BYTES) return png;
    }
    return null;
  }

  async #shot(): Promise<NativeImage | null> {
    const window = this.#window;
    if (!window) return null;
    this.#acting++;
    try {
      const { webContents } = window;
      if (!webContents.debugger.isAttached()) webContents.debugger.attach('1.3');
      const { data } = await within(webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }) as Promise<{ data: string }>, PAGE_LIMIT_MS);
      const full = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      return full.isEmpty() ? null : full;
    } finally { this.#acting--; }
  }

  type(runId: string, ref: string, text: string, search: boolean, signal: AbortSignal): Promise<BrowserOutcome> { return this.#type(runId, ref, text, search, signal, this.#whole, false); }

  async #type<T>(runId: string, ref: string, text: string, search: boolean, signal: AbortSignal, show: Show<T>, still: boolean): Promise<T | BrowserRefusal> {
    const window = this.#ready(runId);
    if ('reason' in window) return window;
    const contents = window.webContents;
    return this.#act(window, signal, async () => {
      const facts = await this.#facts(window, ref, still);
      if (!facts) return { ok: false, reason: 'missing' };
      if (facts.secret) return this.#leaveToOwner(window, ref, 'secret', facts.name);
      if (!facts.text) return { ok: false, reason: 'not-text', name: facts.name };
      if (facts.disabled) return { ok: false, reason: 'disabled', name: facts.name };
      signal.throwIfAborted();
      if (facts.select) {
        if (!await this.#page<boolean>(contents, `choose(${JSON.stringify(ref)}, ${JSON.stringify(text)})`)) return { ok: false, reason: 'no-option', name: facts.name };
      } else {
        const dated = await this.#page<boolean | null>(contents, `dated(${JSON.stringify(ref)}, ${JSON.stringify(text)})`);
        if (dated === false) return { ok: false, reason: 'no-option', name: facts.name };
        if (dated === null && !await this.#page<boolean>(contents, `clear(${JSON.stringify(ref)})`)) return { ok: false, reason: 'covered', name: facts.name };
        if (dated === null) await this.#input(contents, 'Input.insertText', { text });
        if (search) {
          // Enter would send a form or a message anywhere else.
          if (!facts.search) return this.#leaveToOwner(window, ref, 'commit', facts.name);
          for (const type of ['keyDown', 'keyUp']) await this.#input(contents, 'Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
        }
      }
      await this.#settle(contents, signal);
      return this.#window === window ? show(window) : { ok: false, reason: 'closed' };
    });
  }

  /** The window for someone who works it by numbers. Every limit above applies to them too. */
  hands(runId: string, brief: () => boolean = () => false): PageHands {
    const listing: Show<PageListing> = window => this.#listing(window, brief() ? OUTLINE_BRIEF : OUTLINE_LIMIT);
    const ref = (number: number): string => `e${number}`;
    const move = async (signal: AbortSignal, work: (contents: WebContents) => Promise<unknown>): Promise<HandOutcome> => {
      const window = this.#ready(runId);
      if ('reason' in window) return window;
      return this.#act(window, signal, async () => {
        await work(window.webContents);
        await this.#settle(window.webContents, signal);
        return this.#window === window ? listing(window) : { ok: false, reason: 'closed' };
      });
    };
    return {
      open: (url, signal) => this.#goTo(runId, url, signal, listing),
      read: signal => move(signal, () => Promise.resolve()),
      click: (number, signal, seen) => this.#click(runId, ref(number), signal, listing, true, seen),
      write: (number, text, search, signal) => this.#type(runId, ref(number), text, search, signal, listing, true),
      pause: (signal, limit = WAIT_MS) => move(signal, async contents => {
        for (let waited = 0; waited < limit && await this.#page<number>(contents, 'edits()').catch(() => -2) === this.#read; waited += 150) await wait(150, undefined, { signal });
      }),
      find: async (words, signal) => {
        let found = { hits: 0, at: 0 };
        const page = await move(signal, async contents => { found = await this.#page<typeof found>(contents, `locate(${JSON.stringify(words)})`); });
        return { ...found, page };
      },
      more: signal => move(signal, contents => this.#page(contents, 'scroll(0.9)')),
      back: signal => move(signal, contents => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); return Promise.resolve(); }),
      picture: async (numbers, around) => {
        const window = this.#ready(runId);
        if ('reason' in window) return null;
        const seats = await this.#page<Seat[]>(window.webContents, `seats(${JSON.stringify(around === undefined ? numbers : [around])})`).catch(() => null);
        const full = seats && await this.#shot().catch(() => null);
        if (!seats || !full || (around !== undefined && !seats[0])) return null;
        return numbered(full, window.getContentSize()[0]!, seats, around !== undefined);
      },
    };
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
