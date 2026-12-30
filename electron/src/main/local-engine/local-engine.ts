import { spawn as spawnProcess, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, totalmem } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { AtomicJsonStore } from '../persistence';
import { estimateProviderRequestInputTokens, prepareProviderChatRequest } from '../providers/request-budget';
import { pruneStates, seal, unseal } from './saved-state';
import { ENGINE_PLACES, LOCAL_ENGINE_PORT, defaultLocalEngineSettings, localEngineSettingsSchema } from '../../shared/local-engine';
import type { ProviderChatRequest, ProviderModelInspection } from '../providers/types';
import type { LocalEngineProblem, LocalEngineSettings, LocalEngineStatus } from '../../shared/local-engine';

/** At the desk she stays awake between messages. */
const IDLE_MS = 60_000;
/** Nobody waits in front of a chat elsewhere, and waking again takes about two seconds. */
export const BRIEF_REST_MS = 2_000;
/** From the first sign of a message until it is asked: she waits for the owner to finish writing. */
const WARM_REST_MS = 12_000;
const START_LIMIT_MS = 120_000;
const EXIT_GRACE_MS = 8_000;
/** Private chat, desktop chat, a group, background work: each reads its own rules first. */
const KEPT_STATES = 6;
/** Less new text than this is read again faster than it is worth writing hundreds of megabytes for. */
const WORTH_SAVING_CHARS = 700;
const SLOT_FILE = 'reading.bin';
const CONTEXT_TOKENS = 32_768;
/** What all places share. When it runs out the engine fails everyone who is being answered, so nobody is let in who
 * might not fit. The second half costs 0.8 GB. */
const SHARED_TOKENS = 65_536;
/** Left for everything else on the Mac when the whole model goes into memory. */
const SPARE_BYTES = 4 * 1024 ** 3;

/**
 * How the engine runs. Measured with Qwen4-35B-A3B on an M4 Pro with 64 GB:
 *   whole: 27 GB. Alone 45 words a second; four at once 81 together, and someone writing meanwhile waits 0.1 s
 *          for the first word instead of 33 s. Guessing words ahead helps one conversation and slows four, so it is off.
 *   light: 8 GB, 22 words a second. Each word needs only a few of the model's experts; the busiest stay in memory
 *          and the rest are read from the file when their turn comes. One conversation at a time.
 *   plain: for a model that knows neither trick.
 */
export type EngineMode = 'whole' | 'light' | 'plain';
const placesIn = (mode: EngineMode): number => mode === 'whole' ? ENGINE_PLACES : 1;
export const engineArguments = (input: { model: string; eyes?: string | null; stateDir: string; port: number; mode: EngineMode }): string[] => [
  '--model', input.model, '--host', '127.0.0.1', '--port', String(input.port), '--offline', '--no-ui', '--jinja', '--no-warmup',
  '--ctx-size', String(placesIn(input.mode) > 1 ? SHARED_TOKENS : CONTEXT_TOKENS), '--parallel', String(placesIn(input.mode)), ...(placesIn(input.mode) > 1 ? ['--kv-unified'] : []), '--cache-ram', '0', '--slot-save-path', input.stateDir,
  ...(input.eyes && input.mode !== 'plain' ? ['--mmproj', input.eyes] : []),
  // She thinks for a sentence or two by herself; this only stops a runaway.
  '--reasoning-budget', '800',
  // Alone, the model guesses its next words and checks them together.
  ...(input.mode === 'light' ? ['--spec-type', 'draft-mtp', '--spec-draft-n-max', '2', '--cpu-moe', '--moe-cache-mib', '3000', '--no-repack'] : []),
];

/** Memory the Mac could give away right now: everything not held by programs or the system. File copies do not count. */
export const reclaimableBytes = (vmStat: string, total: number): number => {
  const page = Number(/page size of (\d+) bytes/u.exec(vmStat)?.[1]);
  const pages = (name: string): number => Number(new RegExp(`${name}[^\\d]*(\\d+)\\.`, 'u').exec(vmStat)?.[1]);
  const held = (pages('Pages wired down:') + pages('Anonymous pages:') + pages('Pages occupied by compressor:')) * page;
  return Number.isFinite(held) ? total - held : 0;
};
const availableMemory = async (): Promise<number> => reclaimableBytes((await promisify(execFile)('/usr/bin/vm_stat')).stdout, totalmem());

/** The app opens this file itself, offline and on this Mac. */
export const localEngineInspection: ProviderModelInspection = { contextWindowTokens: CONTEXT_TOKENS, executionDestination: 'local', source: 'local-engine', localGguf: true };

export interface InstalledEngine { server: string; model: string; /** The part that lets the model look at pictures. */ eyes: string | null; name: string; bytes: number; fingerprint: string }

const fileInfo = async (path: string) => stat(path).then(info => info.isFile() && info.size > 0 ? info : null, () => null);

/** A part holding one table of over 4 GiB is looked up on disk, a row at a time, and takes no room in memory. */
const inMemory = async (path: string, size: number): Promise<number> => {
  if (size <= 4 * 1024 ** 3) return size;
  const file = await open(path, 'r');
  try {
    const head = Buffer.alloc(16);
    await file.read(head, 0, 16, 0);
    return head.toString('latin1', 0, 4) === 'GGUF' && head.readBigUInt64LE(8) === 1n ? 0 : size;
  } finally { await file.close(); }
};

/** What the owner's folder holds, or what it still lacks. */
export const findEngine = async (dir: string | null): Promise<InstalledEngine | LocalEngineProblem> => {
  if (dir === null || !isAbsolute(dir)) return 'folder';
  const entries = await readdir(dir).catch(() => null);
  if (entries === null) return 'folder';
  const server = join(dir, 'engine', 'llama-server'), program = await fileInfo(server);
  if (!program || (program.mode & 0o111) === 0) return 'engine';
  const all = (await readdir(join(dir, 'model')).catch(() => [])).filter(name => name.endsWith('.gguf') && !name.startsWith('.'));
  const files = all.filter(name => !name.startsWith('mmproj')), sights = all.filter(name => name.startsWith('mmproj'));
  const eyes = sights.length === 1 ? await fileInfo(join(dir, 'model', sights[0]!)) : null;
  // A model split into parts is opened by its first part, and only when none is missing.
  const starts = files.filter(name => !/-\d{5}-of-\d{5}\.gguf$/u.test(name) || /-00001-of-\d{5}\.gguf$/u.test(name));
  if (starts.length !== 1) return 'model';
  const first = starts[0]!, parts = Number(/-of-(\d{5})\.gguf$/u.exec(first)?.[1] ?? 1);
  const names = parts === 1 ? [first] : Array.from({ length: parts }, (_, index) => first.replace('-00001-of-', `-${String(index + 1).padStart(5, '0')}-of-`));
  const infos = await Promise.all(names.map(name => fileInfo(join(dir, 'model', name))));
  if (infos.some(info => info === null)) return 'model';
  const sizes = await Promise.all(names.map((name, index) => inMemory(join(dir, 'model', name), infos[index]!.size).catch(() => infos[index]!.size)));
  return { server, model: join(dir, 'model', first), eyes: eyes ? join(dir, 'model', sights[0]!) : null, name: first.replace(/(-00001-of-\d{5})?\.gguf$/u, ''), bytes: sizes.reduce((sum, size) => sum + size, eyes?.size ?? 0),
    // What was read by one model or engine means nothing to another.
    fingerprint: JSON.stringify([names, infos.map(info => [info!.size, info!.mtimeMs]), program.size, program.mtimeMs]) };
};

type Options = {
  /** Private folder in the profile for what she has already read. */
  root: string;
  /** Encrypts that folder's files. */
  stateKey(): Promise<Buffer>;
  /** The service entry's own key: other programs and web pages on this Mac cannot use her engine. */
  apiKey(): Promise<string | null>;
  spawn?: typeof spawnProcess;
  fetch?: typeof fetch;
  idleMs?: number;
  available?: () => Promise<number>;
  port?: number;
  changed?: () => void;
};

/** One of the engine's places: whose reading it holds, and whether that is on disk too. */
interface Place { slot: number; key: string | null; words: string; saved: string | null; busy: boolean; at: number; tokens: number }

/** A request that holds a place until `done`. */
export interface EngineTurn { slot: number; done(): void }

const wordsOf = (request: ProviderChatRequest): string => request.messages.map(message => message.content).join('\n');
/** The most a request can take up, its answer included. */
const tokensFor = (request: ProviderChatRequest): number =>
  Math.min(CONTEXT_TOKENS, estimateProviderRequestInputTokens(request) + (request.maxOutputTokens ?? 2_048));
/** How much of `words` was not yet there, counted from where the two first differ. */
const added = (before: string | null, words: string): number => {
  if (before === null) return words.length;
  let same = 0;
  while (same < before.length && before[same] === words[same]) same++;
  return words.length - same;
};

/**
 * Runs a language model inside the app only while she needs it.
 *
 * Reading is what makes a model on this Mac slow, so nothing is read twice: what she has read is written
 * down before she sleeps and picked up again when she wakes, and what the next message will build on is
 * read ahead while nobody waits. Several conversations can be answered at once, each from its own place.
 */
export class LocalEngine {
  readonly #store: AtomicJsonStore<LocalEngineSettings>;
  readonly #states: string;
  readonly #pidFile: string;
  #settings = defaultLocalEngineSettings();
  #installed: InstalledEngine | null = null;
  #problem: LocalEngineProblem | null = 'folder';
  #child: ChildProcess | null = null;
  #starting: Promise<void> | null = null;
  #ready = false;
  #places: Place[] = [];
  /** Requests waiting for a place to become free, and whether each answers a guest. */
  readonly #queue = new Map<() => void, boolean>();
  /** Head starts wanted, and those being read right now. */
  readonly #next = new Map<string, ProviderChatRequest>();
  /** The words each saved reading covers. */
  readonly #written = new Map<string, string>();
  readonly #aheads = new Map<string, { controller: AbortController; ended: Promise<void> }>();
  /** Requests between `prepare` and `done`. */
  #turns = 0;
  #restMs = IDLE_MS;
  #stays = 0;
  /** This model does not start with the faster settings. */
  #plain = false;
  #mode: EngineMode = 'whole';
  #idle: ReturnType<typeof setTimeout> | null = null;
  #tail: Promise<unknown> = Promise.resolve();
  #disposed = false;

  constructor(private readonly options: Options) {
    this.#states = join(options.root, 'states');
    this.#pidFile = join(options.root, 'engine.pid');
    this.#store = new AtomicJsonStore({ path: join(options.root, 'settings.json'), schemaVersion: 1, schema: localEngineSettingsSchema, defaultValue: defaultLocalEngineSettings });
  }

  async initialize(): Promise<void> {
    await mkdir(this.#states, { recursive: true, mode: 0o700 });
    await rm(join(this.#states, SLOT_FILE), { force: true });
    this.#settings = await this.#store.load();
    await this.#find();
    await this.#stopLeftover();
  }

  status(): LocalEngineStatus {
    const state: LocalEngineStatus['state'] = this.#ready ? 'awake' : this.#starting ? 'waking'
      : this.#installed === null ? 'missing' : this.#problem !== null ? 'error' : 'asleep';
    return { dir: this.#settings.dir, browser: this.#settings.browser !== false, eyes: Boolean(this.#installed?.eyes) && !this.#plain, state, problem: this.#problem, model: this.#installed?.name ?? null, light: this.#ready && this.#mode === 'light' };
  }

  /** Null once the owner removes this model from the list. */
  async setFolder(dir: string | null): Promise<LocalEngineStatus> {
    await this.sleep();
    if (dir !== this.#settings.dir) await this.forget();
    this.#settings = localEngineSettingsSchema.parse({ ...this.#settings, dir });
    await this.#store.save(this.#settings);
    await this.#find();
    return this.status();
  }

  async setBrowser(on: boolean): Promise<LocalEngineStatus> {
    this.#settings = localEngineSettingsSchema.parse({ dir: this.#settings.dir, ...(on ? {} : { browser: false }) });
    await this.#store.save(this.#settings);
    return this.status();
  }

  /** Someone is about to need her: start loading while the message is still being prepared. */
  warm(): void {
    if (this.#installed === null || this.#disposed || this.#turns > 0) return;
    this.#clearIdle();
    this.#restMs = Math.max(this.#restMs, WARM_REST_MS);
    void this.#start().catch(() => undefined).finally(() => this.#rest());
  }

  /** The owner asks whether it works. Resolves once it does; the caller holds the model slot. */
  async check(): Promise<void> {
    this.#clearIdle();
    try { await this.#exclusive(() => this.#start()); } finally { this.#rest(); }
  }

  /** Before a request goes out: awake, with a place that holds what this conversation has already read. */
  async prepare(request: ProviderChatRequest, signal?: AbortSignal): Promise<EngineTurn> {
    const rest = request.executionMode === 'background-text' ? BRIEF_REST_MS : this.options.idleMs ?? IDLE_MS;
    this.#restMs = this.#turns > 0 ? Math.max(this.#restMs, rest) : rest;
    this.#turns++;
    this.#clearIdle();
    let place: Place | null = null;
    const done = (): void => {
      if (this.#turns > 0) this.#turns--;
      if (place) this.#free(place);
      if (this.#next.size > 0) void this.#readNext(); else this.#rest();
    };
    try {
      signal?.throwIfAborted();
      await this.#exclusive(() => this.#start());
      const key = this.#key(request);
      // What was to be read ahead for this conversation is about to be read anyway.
      this.#next.delete(key);
      const ahead = this.#aheads.get(key);
      if (ahead) { ahead.controller.abort(); await ahead.ended; }
      place = await this.#claim(key, tokensFor(request), request.guest === true, signal);
      const claimed = place;
      await this.#exclusive(async () => { signal?.throwIfAborted(); await this.#hold(claimed, key); });
      place.words = request.passing ? '' : wordsOf(request);
      let over = false;
      return { slot: place.slot, done: () => { if (!over) { over = true; done(); } } };
    } catch (error) { done(); throw error; }
  }

  /** Something of many short steps is under way: do not fall asleep between them, whatever else ends meanwhile. */
  stay(): () => void {
    this.#stays++;
    let over = false;
    return () => { if (!over) { over = true; this.#stays--; if (this.#turns === 0) this.#rest(); } };
  }

  /** Nobody is waiting at the desk: sleep again right away. */
  restSoon(): void { if (this.#turns === 0) this.#restMs = BRIEF_REST_MS; if (this.#idle !== null) this.#rest(); }

  /** While nobody waits: read what the next message of this conversation will build on. */
  readAhead(request: ProviderChatRequest): Promise<void> {
    this.#next.set(this.#key(request), request);
    return this.#readNext();
  }

  /** Head starts take places nobody needs, one after another. */
  async #readNext(): Promise<void> {
    for (const [key, request] of [...this.#next]) {
      // A model that already went back to sleep is not woken for a head start.
      if (!this.#ready || this.#disposed) break;
      if (this.#next.get(key) !== request || this.#aheads.has(key)) continue;
      const place = this.#pick(key), tokens = tokensFor(request);
      if (!place || !this.#fits(tokens)) break;
      place.busy = true; place.tokens = tokens; this.#next.delete(key);
      this.#clearIdle();
      const controller = new AbortController();
      const ended = this.#read(place, key, request, controller.signal).catch(() => {
        // When someone else needed the place, it is tried again afterwards; any other failure is not repeated.
        if (controller.signal.reason === 'place' && !this.#next.has(key)) this.#next.set(key, request);
      }).finally(() => { this.#aheads.delete(key); this.#free(place); });
      this.#aheads.set(key, { controller, ended });
      await ended;
    }
    this.#rest();
  }

  async #read(place: Place, key: string, request: ProviderChatRequest, signal: AbortSignal): Promise<void> {
    await this.#exclusive(() => this.#hold(place, key));
    signal.throwIfAborted();
    const body = JSON.parse(prepareProviderChatRequest(request).bodyText) as Record<string, unknown>;
    delete body.stream; delete body.stream_options;
    place.words = wordsOf(request);
    // Stops exactly where the owner's next words will go, without starting an answer. Everything else stays as in the
    // message itself: a model may write how hard it should think into the very first line.
    await this.#call('/v1/chat/completions', { ...body, id_slot: place.slot, max_tokens: 0, add_generation_prompt: false }, signal);
  }

  /** The place that already holds this conversation, else an unused one, else the one used longest ago. */
  #pick(key: string): Place | null {
    const free = this.#places.filter(place => !place.busy);
    return free.find(place => place.key === key) ?? free.find(place => place.key === null)
      ?? free.sort((a, b) => a.at - b.at)[0] ?? null;
  }

  #fits(tokens: number): boolean {
    return this.#places.length === 1 || this.#places.reduce((sum, place) => sum + (place.busy ? place.tokens : 0), tokens) <= SHARED_TOKENS;
  }

  async #claim(key: string, tokens: number, guest: boolean, signal?: AbortSignal): Promise<Place> {
    for (let waited = false; ; waited = true) {
      if (signal?.aborted) { if (waited) this.#wake(); signal.throwIfAborted(); }
      if (!this.#ready) throw new Error('provider.unavailable');
      const place = this.#pick(key);
      // A guest who would fit does not slip past the owner, or the owner might wait for good.
      if (place && this.#fits(tokens) && !(guest && [...this.#queue.values()].includes(false))) {
        place.busy = true; place.tokens = tokens;
        if (waited) this.#wake();
        return place;
      }
      // A head start gives way to someone who is waiting.
      for (const { controller } of this.#aheads.values()) controller.abort('place');
      await new Promise<void>(resolve => {
        const go = (): void => { this.#queue.delete(go); signal?.removeEventListener('abort', go); resolve(); };
        this.#queue.set(go, guest); signal?.addEventListener('abort', go, { once: true });
      });
    }
  }

  #free(place: Place): void { place.busy = false; place.at = Date.now(); this.#wake(); }

  /** Whoever is woken first takes the place, so the owner goes before guests who have waited longer. */
  #wake(): void { for (const [go] of [...this.#queue].sort((left, right) => Number(left[1]) - Number(right[1]))) go(); }

  /** Give the memory back soon unless the conversation goes on. */
  #rest(): void {
    this.#clearIdle();
    if (this.#child === null || this.#turns > 0 || this.#stays > 0 || this.#aheads.size > 0 || this.#disposed) return;
    this.#idle = setTimeout(() => { if (this.#turns === 0) void this.sleep(); }, this.#restMs);
    this.#idle.unref?.();
  }

  /** The app is ending at once and cannot wait for a save. */
  abandon(): void {
    this.#disposed = true;
    this.#clearIdle();
    this.#child?.kill('SIGKILL');
  }

  /** The owner had something forgotten: nothing she has read may bring it back. */
  async forget(): Promise<void> {
    this.#next.clear();
    for (const { controller } of this.#aheads.values()) controller.abort();
    await this.#exclusive(async () => {
      // Without a name, what the model holds right now is never written down either.
      for (const place of this.#places) { place.key = null; place.saved = null; }
      this.#written.clear();
      await pruneStates(this.#states, 0);
      if (this.#ready) for (const place of this.#places) await this.#call(`/slots/${place.slot}?action=erase`, {}).catch(() => undefined);
    });
  }

  async sleep(): Promise<void> {
    for (const { controller } of this.#aheads.values()) controller.abort();
    this.#clearIdle();
    await this.#exclusive(async () => {
      if (this.#ready) for (const place of this.#places) await this.#save(place).catch(() => undefined);
      await this.#stop();
    });
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    await this.sleep();
  }

  /** The rules, tools and persona a conversation starts with. Whatever shares them can share the reading. */
  #key(request: ProviderChatRequest): string {
    const end = request.messages.findIndex(message => message.role !== 'system');
    return createHash('sha256').update(JSON.stringify([this.#installed?.fingerprint, CONTEXT_TOKENS,
      request.reasoningEffort ?? null, request.tools ?? [], request.messages.slice(0, end < 0 ? undefined : Math.max(1, end)).map(message => message.content).slice(0, 2)])).digest('hex').slice(0, 32);
  }

  /** Slot files, starting and stopping never overlap. */
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  async #hold(place: Place, key: string): Promise<void> {
    if (place.key === key) return;
    await this.#save(place).catch(() => undefined);
    place.key = key; place.words = ''; place.saved = null;
    await this.#restore(place, key).catch(async () => {
      // Unreadable or from another version: reading it again is always possible.
      await rm(this.#sealed(key), { force: true });
    });
  }

  #sealed(key: string): string { return join(this.#states, `${key}.sealed`); }

  /** Writes a place down unless almost all of it is already on disk. */
  async #save(place: Place): Promise<void> {
    const { key, words } = place;
    if (key === null || words === '' || added(place.saved ?? this.#written.get(key) ?? null, words) < WORTH_SAVING_CHARS) return;
    const plain = join(this.#states, SLOT_FILE);
    try {
      await this.#call(`/slots/${place.slot}?action=save`, { filename: SLOT_FILE });
      await seal(plain, this.#sealed(key), await this.options.stateKey());
      place.saved = words;
      // Only this run of the app remembers what a file holds; after a restart it is written once more.
      this.#written.delete(key); this.#written.set(key, words);
      for (const old of [...this.#written.keys()].slice(0, -KEPT_STATES)) this.#written.delete(old);
      await pruneStates(this.#states, KEPT_STATES);
    } finally { await rm(plain, { force: true }); }
  }

  async #restore(place: Place, key: string): Promise<void> {
    if (await fileInfo(this.#sealed(key)) === null) { this.#written.delete(key); return; }
    const plain = join(this.#states, SLOT_FILE);
    try {
      await unseal(this.#sealed(key), plain, await this.options.stateKey());
      await this.#call(`/slots/${place.slot}?action=restore`, { filename: SLOT_FILE });
      place.saved = this.#written.get(key) ?? null;
    } finally { await rm(plain, { force: true }); }
  }

  async #call(path: string, body: unknown, signal: AbortSignal = AbortSignal.timeout(60_000)): Promise<void> {
    const response = await (this.options.fetch ?? fetch)(`http://127.0.0.1:${this.#port}${path}`, {
      method: 'POST', redirect: 'error', signal, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await this.options.apiKey() ?? ''}` },
    });
    await response.arrayBuffer();
    if (!response.ok) throw new Error('localEngine.request');
  }

  async #owns(): Promise<boolean> {
    return (this.options.fetch ?? fetch)(`http://127.0.0.1:${this.#port}/props`, { redirect: 'error', signal: AbortSignal.timeout(5_000),
      headers: { authorization: `Bearer ${await this.options.apiKey() ?? ''}` } }).then(async response => { await response.arrayBuffer(); return response.ok; }, () => false);
  }

  get #port(): number { return this.options.port ?? LOCAL_ENGINE_PORT; }

  async #find(): Promise<void> {
    const found = await findEngine(this.#settings.dir);
    this.#installed = typeof found === 'string' ? null : found;
    this.#problem = typeof found === 'string' ? found : null;
    if (typeof found === 'string') this.#plain = false;
    this.options.changed?.();
  }

  #start(): Promise<void> {
    if (this.#ready && this.#child) return Promise.resolve();
    return this.#starting ??= this.#launch().finally(() => { this.#starting = null; this.options.changed?.(); });
  }

  async #launch(): Promise<void> {
    if (this.#disposed) throw new Error('provider.unavailable');
    // The folder may be on a disk that was not connected a moment ago.
    await this.#find();
    const installed = this.#installed;
    if (installed === null) throw new Error('provider.unavailable');
    const apiKey = await this.options.apiKey();
    if (!apiKey) throw new Error('provider.credentialsRequired');
    if (!this.#plain) {
      const room = await (this.options.available ?? availableMemory)().catch(() => 0);
      const outcome = await this.#run(installed, apiKey, room >= installed.bytes + SPARE_BYTES ? 'whole' : 'light');
      if (outcome === 'ready') return;
      // Quitting by itself means it did not understand something it was told.
      this.#plain = outcome === 'quit';
    }
    if (this.#plain && await this.#run(installed, apiKey, 'plain') === 'ready') return;
    // Neither way worked, so the settings were not the reason.
    this.#plain = false;
    this.#problem = 'start';
    throw new Error('provider.unavailable');
  }

  async #run(installed: InstalledEngine, apiKey: string, mode: EngineMode): Promise<'ready' | 'quit' | 'late'> {
    const child = (this.options.spawn ?? spawnProcess)(installed.server, engineArguments({ model: installed.model, eyes: installed.eyes, stateDir: this.#states, port: this.#port, mode }), {
      cwd: this.#states, stdio: 'ignore',
      // Nothing from the app's environment. The key stays out of the process list.
      env: { PATH: '/usr/bin:/bin', HOME: homedir(), LLAMA_API_KEY: apiKey, LLAMA_MOE_CACHE_WARMUP: '0' },
    });
    this.#child = child; this.#places = [];
    let gone = false;
    const exited = (): void => {
      gone = true;
      if (this.#child !== child) return;
      this.#child = null; this.#lost();
      this.options.changed?.();
    };
    child.once('error', exited); child.once('exit', exited);
    if (child.pid !== undefined) await writeFile(this.#pidFile, JSON.stringify({ pid: child.pid, server: installed.server }), { mode: 0o600 }).catch(() => undefined);
    const until = Date.now() + START_LIMIT_MS;
    while (!gone && Date.now() < until) {
      const healthy = await (this.options.fetch ?? fetch)(`http://127.0.0.1:${this.#port}/health`, { redirect: 'error', signal: AbortSignal.timeout(2_000) })
        .then(async response => { await response.arrayBuffer(); return response.ok; }, () => false);
      // Something else may already answer at this address; only her own engine knows the key.
      if (healthy && !gone && await this.#owns()) { this.#places = Array.from({ length: placesIn(mode) }, (_, slot) => ({ slot, key: null, words: '', saved: null, busy: false, at: 0, tokens: 0 }));
        this.#ready = true; this.#mode = mode; this.#problem = null; return 'ready'; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (gone) return 'quit';
    child.kill('SIGKILL');
    return 'late';
  }

  /** The process is gone, and with it every place; whoever waited for one finds out. */
  #lost(): void { this.#ready = false; this.#places = []; this.#wake(); }

  async #stop(): Promise<void> {
    const child = this.#child;
    this.#child = null; this.#lost();
    if (child === null) return;
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        const force = setTimeout(() => child.kill('SIGKILL'), EXIT_GRACE_MS);
        const done = (): void => { clearTimeout(force); resolve(); };
        child.once('exit', done); child.once('error', done);
        child.kill('SIGTERM');
      });
    }
    await rm(this.#pidFile, { force: true });
    this.options.changed?.();
  }

  /** If the app itself was killed, its engine may still hold many gigabytes. */
  async #stopLeftover(): Promise<void> {
    try {
      const { pid, server } = JSON.parse(await readFile(this.#pidFile, 'utf8')) as { pid: unknown; server: unknown };
      if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 2 || typeof server !== 'string') return;
      const { stdout } = await promisify(execFile)('/bin/ps', ['-o', 'command=', '-p', String(pid)]);
      // The number may belong to something else by now.
      if (stdout.startsWith(`${server} `) && stdout.includes(this.#states)) process.kill(pid, 'SIGTERM');
    } catch { /* None left. */ }
    finally { await rm(this.#pidFile, { force: true }); }
  }

  #clearIdle(): void { if (this.#idle !== null) clearTimeout(this.#idle); this.#idle = null; }
}
