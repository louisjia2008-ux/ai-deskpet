import { spawn as spawnProcess, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, totalmem } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { AtomicJsonStore } from '../persistence';
import { prepareProviderChatRequest } from '../providers/request-budget';
import { pruneStates, seal, unseal } from './saved-state';
import { LOCAL_ENGINE_PORT, defaultLocalEngineSettings, localEngineSettingsSchema } from '../../shared/local-engine';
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
const SLOT_FILE = 'reading.bin';
const CONTEXT_TOKENS = 32_768;
/** Left for everything else on the Mac when the whole model goes into memory. */
const SPARE_BYTES = 4 * 1024 ** 3;

/**
 * How the engine runs. Measured with Qwen4-35B-A3B on an M4 Pro with 64 GB, 12 recorded WeChat turns:
 *   whole: 25 GB, 47 words a second, a reply in 1.0 s.
 *   light: 8 GB, 22 words a second, a reply in 2.9 s. Each word needs only a few of the model's experts;
 *          the busiest stay in memory and the rest are read from the file when their turn comes.
 *   plain: for a model that knows neither trick.
 */
export type EngineMode = 'whole' | 'light' | 'plain';
export const engineArguments = (input: { model: string; stateDir: string; port: number; mode: EngineMode }): string[] => [
  '--model', input.model, '--host', '127.0.0.1', '--port', String(input.port), '--offline', '--no-ui', '--jinja', '--no-warmup',
  '--ctx-size', String(CONTEXT_TOKENS), '--parallel', '1', '--cache-ram', '0', '--slot-save-path', input.stateDir,
  // She thinks for a sentence or two by herself; this only stops a runaway.
  '--reasoning-budget', '800',
  // The model guesses its next words and checks them together.
  ...(input.mode === 'plain' ? [] : ['--spec-type', 'draft-mtp', '--spec-draft-n-max', '2']),
  ...(input.mode === 'light' ? ['--cpu-moe', '--moe-cache-mib', '3000', '--no-repack'] : []),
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

export interface InstalledEngine { server: string; model: string; name: string; bytes: number; fingerprint: string }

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
  const files = (await readdir(join(dir, 'model')).catch(() => [])).filter(name => name.endsWith('.gguf') && !name.startsWith('.') && !name.startsWith('mmproj'));
  // A model split into parts is opened by its first part, and only when none is missing.
  const starts = files.filter(name => !/-\d{5}-of-\d{5}\.gguf$/u.test(name) || /-00001-of-\d{5}\.gguf$/u.test(name));
  if (starts.length !== 1) return 'model';
  const first = starts[0]!, parts = Number(/-of-(\d{5})\.gguf$/u.exec(first)?.[1] ?? 1);
  const names = parts === 1 ? [first] : Array.from({ length: parts }, (_, index) => first.replace('-00001-of-', `-${String(index + 1).padStart(5, '0')}-of-`));
  const infos = await Promise.all(names.map(name => fileInfo(join(dir, 'model', name))));
  if (infos.some(info => info === null)) return 'model';
  const sizes = await Promise.all(names.map((name, index) => inMemory(join(dir, 'model', name), infos[index]!.size).catch(() => infos[index]!.size)));
  return { server, model: join(dir, 'model', first), name: first.replace(/(-00001-of-\d{5})?\.gguf$/u, ''), bytes: sizes.reduce((sum, size) => sum + size, 0),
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

/**
 * Runs a language model inside the app only while she needs it.
 *
 * Reading is what makes a model on this Mac slow, so nothing is read twice: what she has read is written
 * down before she sleeps and picked up again when she wakes, and what the next message will build on is
 * read ahead while nobody waits.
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
  /** Whose reading the model holds right now. */
  #live: string | null = null;
  #saved = false;
  #ahead: AbortController | null = null;
  #next: ProviderChatRequest | null = null;
  #busy = false;
  #restMs = IDLE_MS;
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
    return { ...this.#settings, state, problem: this.#problem, model: this.#installed?.name ?? null, light: this.#ready && this.#mode === 'light' };
  }

  /** Null once the owner removes this model from the list. */
  async setFolder(dir: string | null): Promise<LocalEngineStatus> {
    await this.sleep();
    if (dir !== this.#settings.dir) await this.forget();
    this.#settings = localEngineSettingsSchema.parse({ dir });
    await this.#store.save(this.#settings);
    await this.#find();
    return this.status();
  }

  /** Someone is about to need her: start loading while the message is still being prepared. */
  warm(): void {
    if (this.#installed === null || this.#disposed || this.#busy) return;
    this.#clearIdle();
    this.#restMs = Math.max(this.#restMs, WARM_REST_MS);
    void this.#start().catch(() => undefined).finally(() => this.#rest());
  }

  /** The owner asks whether it works. Resolves once it does; the caller holds the model slot. */
  async check(): Promise<void> {
    this.#clearIdle();
    try { await this.#exclusive(() => this.#start()); } finally { this.#rest(); }
  }

  /** Before a request goes out: awake, and holding what this conversation has already read. */
  async prepare(request: ProviderChatRequest, signal?: AbortSignal): Promise<void> {
    this.#busy = true;
    this.#restMs = request.executionMode === 'background-text' ? BRIEF_REST_MS : this.options.idleMs ?? IDLE_MS;
    this.#ahead?.abort();
    this.#clearIdle();
    await this.#exclusive(async () => {
      signal?.throwIfAborted();
      await this.#start();
      signal?.throwIfAborted();
      const key = this.#key(request);
      // What was to be read ahead for this conversation is about to be read anyway.
      if (this.#next && this.#key(this.#next) === key) this.#next = null;
      await this.#hold(key);
      this.#saved = false;
    });
  }

  /** The request is over, whatever became of it. */
  done(): void {
    this.#busy = false;
    if (this.#next) void this.#readNext(); else this.#rest();
  }

  /** Nobody is waiting at the desk: sleep again right away. */
  restSoon(): void { this.#restMs = BRIEF_REST_MS; if (this.#idle !== null) this.#rest(); }

  /** While nobody waits: read what the next message of this conversation will build on. */
  readAhead(request: ProviderChatRequest): Promise<void> {
    this.#next = request;
    return this.#busy ? Promise.resolve() : this.#readNext();
  }

  async #readNext(): Promise<void> {
    const request = this.#next;
    // A model that already went back to sleep is not woken for a head start.
    if (!request || !this.#ready || this.#disposed) { this.#rest(); return; }
    this.#ahead?.abort();
    const ahead = new AbortController(); this.#ahead = ahead;
    this.#clearIdle();
    try {
      await this.#exclusive(async () => {
        if (!this.#ready || this.#busy || ahead.signal.aborted) return;
        await this.#hold(this.#key(request));
        const body = JSON.parse(prepareProviderChatRequest(request).bodyText) as Record<string, unknown>;
        delete body.stream; delete body.stream_options;
        // Stops exactly where the owner's next words will go, without starting an answer. Everything else stays as in the
        // message itself: a model may write how hard it should think into the very first line.
        this.#saved = false;
        await this.#call('/v1/chat/completions', { ...body, max_tokens: 0, add_generation_prompt: false }, ahead.signal);
        if (this.#next === request) this.#next = null;
      });
    } catch {
      // Only a head start. When a message interrupted it, it is tried again afterwards; any other failure is not repeated.
      if (!ahead.signal.aborted && this.#next === request) this.#next = null;
    } finally {
      if (this.#ahead === ahead) this.#ahead = null;
      this.#rest();
    }
  }

  /** Give the memory back soon unless the conversation goes on. */
  #rest(): void {
    this.#clearIdle();
    if (this.#child === null || this.#busy || this.#disposed) return;
    this.#idle = setTimeout(() => { if (!this.#busy) void this.sleep(); }, this.#restMs);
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
    this.#next = null;
    this.#ahead?.abort();
    await this.#exclusive(async () => {
      // Without a name, what the model holds right now is never written down either.
      this.#live = null; this.#saved = true;
      await pruneStates(this.#states, 0);
      if (this.#ready) await this.#call('/slots/0?action=erase', {}).catch(() => undefined);
    });
  }

  async sleep(): Promise<void> {
    this.#ahead?.abort();
    this.#clearIdle();
    await this.#exclusive(async () => {
      if (this.#ready) await this.#save().catch(() => undefined);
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

  async #hold(key: string): Promise<void> {
    if (this.#live === key) return;
    await this.#save().catch(() => undefined);
    this.#live = key;
    this.#saved = true;
    await this.#restore(key).catch(async () => {
      // Unreadable or from another version: reading it again is always possible.
      await rm(this.#sealed(key), { force: true });
    });
  }

  #sealed(key: string): string { return join(this.#states, `${key}.sealed`); }

  async #save(): Promise<void> {
    const key = this.#live;
    if (key === null || this.#saved) return;
    const plain = join(this.#states, SLOT_FILE);
    try {
      await this.#call('/slots/0?action=save', { filename: SLOT_FILE });
      await seal(plain, this.#sealed(key), await this.options.stateKey());
      this.#saved = true;
      await pruneStates(this.#states, KEPT_STATES);
    } finally { await rm(plain, { force: true }); }
  }

  async #restore(key: string): Promise<void> {
    if (await fileInfo(this.#sealed(key)) === null) return;
    const plain = join(this.#states, SLOT_FILE);
    try {
      await unseal(this.#sealed(key), plain, await this.options.stateKey());
      await this.#call('/slots/0?action=restore', { filename: SLOT_FILE });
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
    const child = (this.options.spawn ?? spawnProcess)(installed.server, engineArguments({ model: installed.model, stateDir: this.#states, port: this.#port, mode }), {
      cwd: this.#states, stdio: 'ignore',
      // Nothing from the app's environment. The key stays out of the process list.
      env: { PATH: '/usr/bin:/bin', HOME: homedir(), LLAMA_API_KEY: apiKey, LLAMA_MOE_CACHE_WARMUP: '0' },
    });
    this.#child = child; this.#live = null; this.#saved = true;
    let gone = false;
    const exited = (): void => {
      gone = true;
      if (this.#child !== child) return;
      this.#child = null; this.#ready = false; this.#live = null;
      this.options.changed?.();
    };
    child.once('error', exited); child.once('exit', exited);
    if (child.pid !== undefined) await writeFile(this.#pidFile, JSON.stringify({ pid: child.pid, server: installed.server }), { mode: 0o600 }).catch(() => undefined);
    const until = Date.now() + START_LIMIT_MS;
    while (!gone && Date.now() < until) {
      const healthy = await (this.options.fetch ?? fetch)(`http://127.0.0.1:${this.#port}/health`, { redirect: 'error', signal: AbortSignal.timeout(2_000) })
        .then(async response => { await response.arrayBuffer(); return response.ok; }, () => false);
      // Something else may already answer at this address; only her own engine knows the key.
      if (healthy && !gone && await this.#owns()) { this.#ready = true; this.#mode = mode; this.#problem = null; return 'ready'; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (gone) return 'quit';
    child.kill('SIGKILL');
    return 'late';
  }

  async #stop(): Promise<void> {
    const child = this.#child;
    this.#child = null; this.#ready = false; this.#live = null;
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
