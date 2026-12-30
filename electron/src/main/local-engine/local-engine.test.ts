import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalEngine, findEngine, reclaimableBytes } from './local-engine';
import type { ProviderChatRequest } from '../providers/types';

let root: string, folder: string;
const key = Buffer.alloc(32, 7);
const secretWords = 'the owner said something private';

const install = async (): Promise<void> => {
  await mkdir(join(folder, 'engine'), { recursive: true }); await mkdir(join(folder, 'model'), { recursive: true });
  await writeFile(join(folder, 'engine', 'llama-server'), 'program'); await chmod(join(folder, 'engine', 'llama-server'), 0o755);
  await writeFile(join(folder, 'model', 'Her-Q4-00001-of-00002.gguf'), 'one'); await writeFile(join(folder, 'model', 'Her-Q4-00002-of-00002.gguf'), 'two');
};
const request = (rules: string, ...said: string[]): ProviderChatRequest => ({ model: 'local', maxOutputTokens: 100, messages: [
  { role: 'system', content: rules.padEnd(800, '.') }, { role: 'system', content: 'working rules' }, ...said.map((content, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, content }))] });

/** Stands in for llama-server: each of its slots is a string that can be written to and read from a file. */
const fakeServer = (states: () => string) => {
  const log: string[] = []; let slots: string[] = ['', '', '', ''], up = false, hold: Promise<void> | null = null;
  const children: Array<EventEmitter & { kill: (signal: string) => boolean; pid: number; exitCode: number | null; signalCode: null }> = [];
  const spawn = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { pid: 99_999_999, exitCode: null as number | null, signalCode: null,
      kill: (signal: string) => { log.push(signal); up = false; slots = ['', '', '', '']; child.exitCode = 0; void Promise.resolve().then(() => child.emit('exit', 0)); return true; } });
    children.push(child); up = true; log.push('start');
    return child;
  });
  const reply = (status = 200) => new Response('{}', { status });
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!up) throw new TypeError('refused');
    if (url.endsWith('/health')) return reply();
    if ((init.headers as Record<string, string>).authorization !== 'Bearer engine-key') return reply(401);
    if (url.endsWith('/props')) return reply();
    const body = JSON.parse(String(init.body)) as { filename?: string; messages?: unknown; max_tokens?: number; add_generation_prompt?: boolean; reasoning_effort?: string; id_slot?: number };
    const at = Number(/\/slots\/(\d)/u.exec(url)?.[1]);
    if (url.endsWith('action=save')) { log.push(`save ${at}`); await writeFile(join(states(), body.filename!), slots[at]!); return reply(); }
    if (url.endsWith('action=restore')) { slots[at] = await readFile(join(states(), body.filename!), 'utf8'); log.push(`restore ${at} ${slots[at]}`); return reply(); }
    if (url.endsWith('action=erase')) { slots[at] = ''; log.push(`erase ${at}`); return reply(); }
    log.push('ahead');
    await Promise.race([hold ?? Promise.resolve(), new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))]);
    slots[body.id_slot!] = JSON.stringify(body.messages); log.push(`read ${body.id_slot} ${body.max_tokens} ${body.add_generation_prompt}${body.reasoning_effort ? ` ${body.reasoning_effort}` : ''}`);
    return reply();
  });
  return { log, children, spawn, fetch, read: (text: string, slot = 0) => { slots[slot] = text; }, block: (promise: Promise<void> | null) => { hold = promise; } };
};
type Server = ReturnType<typeof fakeServer>;
const engineWith = async (server: Server, idleMs = 60_000, available = 64 * 1024 ** 3): Promise<LocalEngine> => {
  const engine = new LocalEngine({ root: join(root, 'local-engine'), stateKey: async () => key, apiKey: async () => 'engine-key',
    spawn: server.spawn as never, fetch: server.fetch as never, idleMs, port: 18_999, available: async () => available });
  await engine.initialize();
  if (engine.status().dir === null) await engine.setFolder(folder);
  return engine;
};
const states = (): string => join(root, 'local-engine', 'states');

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'engine-')); folder = join(root, 'folder'); await install(); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('findEngine', () => {
  it('names what the folder lacks', async () => {
    expect(await findEngine(null)).toBe('folder');
    expect(await findEngine(join(root, 'nowhere'))).toBe('folder');
    expect(await findEngine(folder)).toMatchObject({ name: 'Her-Q4' });
    await rm(join(folder, 'model', 'Her-Q4-00002-of-00002.gguf'));
    expect(await findEngine(folder)).toBe('model');
    await chmod(join(folder, 'engine', 'llama-server'), 0o644);
    expect(await findEngine(folder)).toBe('engine');
  });
  it('takes the picture reader next to the model along, and counts its memory', async () => {
    const without = await findEngine(folder) as { bytes: number; eyes: string | null };
    expect(without.eyes).toBeNull();
    await writeFile(join(folder, 'model', 'mmproj-Her.gguf'), 'eyes');
    expect(await findEngine(folder)).toMatchObject({ name: 'Her-Q4', eyes: join(folder, 'model', 'mmproj-Her.gguf'), bytes: without.bytes + 4 });
    // Two of them say nothing about which belongs to this model.
    await writeFile(join(folder, 'model', 'mmproj-Other.gguf'), 'eyes');
    expect(await findEngine(folder)).toMatchObject({ name: 'Her-Q4', eyes: null });
  });
});

describe('LocalEngine', () => {
  it('uses no process until she is needed, and picks up after sleeping where she stopped', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    expect(engine.status().state).toBe('asleep');
    expect(server.spawn).not.toHaveBeenCalled();
    const turn = await engine.prepare(request('rules', 'hello'));
    expect(turn.slot).toBe(0); expect(engine.status().state).toBe('awake');
    server.read(secretWords); turn.done();
    await engine.sleep();
    expect(engine.status().state).toBe('asleep');
    await engine.prepare(request('rules', 'hello', 'hi', 'again'));
    expect(server.log).toEqual(['start', 'save 0', 'SIGTERM', 'start', `restore 0 ${secretWords}`]);
  });

  it('starts with the picture reader, says so, and does without it when the engine does not know it', async () => {
    await writeFile(join(folder, 'model', 'mmproj-Her.gguf'), 'eyes');
    const server = fakeServer(states), engine = await engineWith(server), args = (call: number): string[] => (server.spawn.mock.calls as unknown as Array<[string, string[]]>)[call]![1];
    expect(engine.status().eyes).toBe(true);
    (await engine.prepare(request('rules', 'hello'))).done();
    expect(args(0)).toContain('--mmproj');
    await engine.sleep();
    const old = fakeServer(states), spawn = vi.fn((...call: unknown[]) => { const child = (old.spawn as (...all: unknown[]) => ReturnType<typeof old.spawn>)(...call);
      if ((call[1] as string[]).includes('--mmproj')) child.kill('refused'); return child; });
    const second = await engineWith({ ...old, spawn } as unknown as Server);
    (await second.prepare(request('rules', 'hello'))).done();
    expect(spawn.mock.calls.at(-1)![1]).not.toContain('--mmproj'); expect(second.status()).toMatchObject({ state: 'awake', eyes: false });
  });

  it('stays awake between the steps of one task, even when another conversation ends', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 10), over = engine.stay();
    (await engine.prepare({ ...request('page rules', 'a page'), passing: true })).done();
    engine.restSoon();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(engine.status().state).toBe('awake');
    over(); over();
    engine.restSoon(); (await engine.prepare(request('rules', 'hello'))).done();
    await vi.waitFor(() => { expect(engine.status().state).toBe('asleep'); });
  });

  it('does not write down what it read for a task that is over', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    const chat = await engine.prepare(request('rules', 'hello')); server.read('chat', chat.slot); chat.done();
    const page = await engine.prepare({ ...request('page rules', 'a page behind a sign-in'), passing: true }); server.read(secretWords, page.slot); page.done();
    await engine.sleep();
    expect(server.log).toEqual(['start', `save ${chat.slot}`, 'SIGTERM']); expect(await readdir(states())).toHaveLength(1);
  });

  it('remembers whether it may work in her browser, in a way an older build still reads', async () => {
    const server = fakeServer(states), engine = await engineWith(server), file = join(root, 'local-engine', 'settings.json');
    expect(engine.status().browser).toBe(true); expect(await readFile(file, 'utf8')).not.toContain('browser');
    expect((await engine.setBrowser(false)).browser).toBe(false); expect((await engineWith(server)).status()).toMatchObject({ browser: false, dir: folder });
    expect((await engine.setFolder(folder)).browser).toBe(false);
    await engine.setBrowser(true); expect(await readFile(file, 'utf8')).not.toContain('browser');
  });

  it('keeps nothing readable on disk', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await engine.prepare(request('rules', 'hello')); server.read(secretWords); await engine.sleep();
    const files = await readdir(states());
    expect(files).toHaveLength(1);
    expect((await readFile(join(states(), files[0]!))).includes(secretWords)).toBe(false);
    expect((await stat(join(states(), files[0]!))).mode & 0o077).toBe(0);
  });

  it('forgets everything it has read when the owner deletes something', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    const group = await engine.prepare(request('a group', 'x')), owner = await engine.prepare(request('rules', 'hello'));
    server.read('group', group.slot); server.read(secretWords, owner.slot);
    await engine.forget(); group.done(); owner.done(); await engine.sleep();
    expect(server.log.slice(-5)).toEqual(['erase 0', 'erase 1', 'erase 2', 'erase 3', 'SIGTERM']);
    expect(await readdir(states())).toEqual([]);
  });

  it('reads again instead of failing when a saved file is damaged', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await engine.prepare(request('rules', 'hello')); server.read(secretWords); await engine.sleep();
    const file = join(states(), (await readdir(states()))[0]!), bytes = await readFile(file); bytes[20]! ^= 1; await writeFile(file, bytes);
    await engine.prepare(request('rules', 'hello'));
    expect(server.log.some(line => line.startsWith('restore'))).toBe(false);
    expect(await readdir(states())).toEqual([]);
  });

  it('answers four conversations at once, each from its own place, and makes a fifth wait', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    const turns = await Promise.all(['owner', 'group one', 'group two', 'friend'].map(name => engine.prepare(request(name, 'hi'))));
    expect(turns.map(turn => turn.slot).sort()).toEqual([0, 1, 2, 3]);
    let seated = false;
    const fifth = engine.prepare(request('group three', 'hi')).then(turn => { seated = true; return turn; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(seated).toBe(false);
    server.read('friend words', turns[3]!.slot); turns[3]!.done();
    expect((await fifth).slot).toBe(turns[3]!.slot);
    // What the friend's conversation had read is not lost with its place.
    expect(server.log).toEqual(['start', `save ${turns[3]!.slot}`]);
    // Coming back to a conversation finds its place, not just any free one.
    turns[1]!.done(); turns[2]!.done();
    expect((await engine.prepare(request('group two', 'hi', 'a', 'b'))).slot).toBe(turns[2]!.slot);
  });

  it('gives the next free place to the owner, whoever has waited longer', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 60_000, 0);
    const first = await engine.prepare({ ...request('group one', 'hi'), guest: true });
    expect(engine.status().light).toBe(true);
    const order: string[] = [];
    const wait = (name: string, guest: boolean) => engine.prepare({ ...request(name, 'hi'), ...(guest ? { guest: true as const } : {}) })
      .then(turn => { order.push(name); setTimeout(() => turn.done(), 5); });
    const guests = [wait('group two', true), wait('group three', true)];
    await new Promise(resolve => setTimeout(resolve, 10));
    const owner = wait('owner', false);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(order).toEqual([]);
    first.done();
    await Promise.all([...guests, owner]);
    expect(order).toEqual(['owner', 'group two', 'group three']);
  });

  it('lets nobody in who might not fit beside the others, and no guest slips past a waiting owner', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    const long = (name: string, guest = false): ProviderChatRequest => ({ ...request(name, 'hi'), maxOutputTokens: 24_000, ...(guest ? { guest: true as const } : {}) });
    const order: string[] = [];
    const seat = async (name: string, body: ProviderChatRequest) => { const turn = await engine.prepare(body); order.push(name); return turn; };
    const pause = () => new Promise(resolve => setTimeout(resolve, 10));
    const one = await seat('one', long('one', true)); await seat('two', long('two', true));
    const owner = seat('owner', long('owner')); await pause();
    const small = seat('small', { ...request('small', 'hi'), guest: true }); await pause();
    expect(order).toEqual(['one', 'two']);
    one.done(); await owner; await small;
    expect(order).toEqual(['one', 'two', 'owner', 'small']);
    // Someone who stops waiting does not keep the others out.
    const gone = new AbortController(), withdrawn = engine.prepare(long('gone'), gone.signal); void withdrawn.catch(() => undefined); await pause();
    const next = seat('next', { ...request('next', 'hi'), guest: true }); await pause();
    expect(order).toHaveLength(4);
    gone.abort(new Error('gone')); await next;
    expect(order.at(-1)).toBe('next');
  });

  it('stops waiting for a place when the message is withdrawn or the engine stops', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await Promise.all(['a', 'b', 'c', 'd'].map(name => engine.prepare(request(name, 'hi'))));
    const withdrawn = new AbortController(), waiting = engine.prepare(request('e', 'hi'), withdrawn.signal);
    const other = engine.prepare(request('f', 'hi'));
    void waiting.catch(() => undefined); void other.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 10));
    withdrawn.abort(new Error('withdrawn'));
    await expect(waiting).rejects.toThrow('withdrawn');
    server.children[0]!.emit('exit', 1);
    await expect(other).rejects.toThrow('provider.unavailable');
  });

  it('writes a conversation down again only when enough was added', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    const turn = async (...said: string[]): Promise<void> => { (await engine.prepare(request('rules', ...said))).done(); await engine.sleep(); };
    await turn('hello'); await turn('hello', 'hi', 'short');
    expect(server.log.filter(line => line.startsWith('save'))).toHaveLength(1);
    await turn('hello', 'hi', 'short', 'ok', 'long '.repeat(200));
    expect(server.log.filter(line => line.startsWith('save'))).toHaveLength(2);
  });

  it('reads ahead up to the next message and lets a real message go first', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    const first = await engine.prepare(request('rules', 'a')); first.done();
    await engine.readAhead(request('rules', 'a', 'b'));
    expect(server.log).toContain('read 0 0 false');
    // The thinking setting may be written into the first line the model reads.
    await engine.readAhead({ ...request('rules', 'a', 'b'), reasoningEffort: 'none' });
    expect(server.log).toContain('read 1 0 false none');
    server.block(new Promise(() => undefined));
    const ahead = engine.readAhead(request('rules', 'a', 'b', 'c', 'd'));
    await vi.waitFor(() => expect(server.log.filter(line => line === 'ahead')).toHaveLength(3));
    expect((await engine.prepare(request('rules', 'a', 'b', 'c'))).slot).toBe(0);
    await ahead;
    expect(engine.status().state).toBe('awake');
  });

  it('gives up a head start for someone who is waiting and comes back to it, with only one place', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 60_000, 1024 ** 3);
    (await engine.prepare(request('chat', 'a'))).done(); server.read('chat');
    server.block(new Promise(() => undefined));
    const ahead = engine.readAhead(request('chat', 'a', 'b'));
    await vi.waitFor(() => expect(server.log).toContain('ahead'));
    const other = await engine.prepare(request('notes to self', 'x')); await ahead;
    expect(other.slot).toBe(0);
    server.read('notes'); server.block(null); other.done();
    await vi.waitFor(() => expect(server.log.at(-1)).toBe('read 0 0 false'));
    expect(server.log).toEqual(['start', 'ahead', 'save 0', 'save 0', 'restore 0 chat', 'ahead', 'read 0 0 false']);
  });

  it('does not stop in the middle of a long reply that a warning came before', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 20);
    engine.warm(); await engine.prepare(request('rules', 'a'));
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(engine.status().state).toBe('awake');
  });

  it('gives the memory back after a quiet while, and not during a reply', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 30);
    const turn = await engine.prepare(request('rules', 'a')), beside = await engine.prepare(request('a group', 'b'));
    turn.done();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(engine.status().state).toBe('awake');
    beside.done(); beside.done();
    await vi.waitFor(() => expect(engine.status().state).toBe('asleep'));
    expect(server.log.at(-1)).toBe('SIGTERM');
  });

  const args = (server: Server, start = 0): string[] => (server.spawn.mock.calls[start] as unknown as [string, string[]])[1];

  it('keeps only the busiest part in memory when the whole model would crowd out other programs', async () => {
    const roomy = fakeServer(states), tight = fakeServer(states);
    const first = await engineWith(roomy); await first.prepare(request('rules', 'a')); await first.dispose();
    const second = await engineWith(tight, 60_000, 1024 ** 3); await second.prepare(request('rules', 'a'));
    expect(args(roomy)).not.toContain('--cpu-moe');
    expect(args(roomy)[args(roomy).indexOf('--parallel') + 1]).toBe('4');
    expect(args(tight)[args(tight).indexOf('--parallel') + 1]).toBe('1');
    expect(second.status()).toMatchObject({ state: 'awake', light: true });
    expect(args(tight)).toEqual(expect.arrayContaining(['--cpu-moe', '--moe-cache-mib', '--no-repack']));
  });

  it('starts plainly when a model does not know the settings, and remembers it', async () => {
    const server = fakeServer(states), start = server.spawn.getMockImplementation()!;
    server.spawn.mockImplementation(((_program: string, given: string[]) => {
      const child = start();
      if (given.includes('--cpu-moe')) child.kill('refused');
      return child;
    }) as never);
    const engine = await engineWith(server, 60_000, 1024 ** 3);
    await engine.prepare(request('rules', 'a')); await engine.sleep(); await engine.prepare(request('rules', 'a'));
    expect(server.spawn.mock.calls).toHaveLength(3);
    expect([0, 1, 2].map(start => args(server, start).includes('--cpu-moe'))).toEqual([true, false, false]);
  });

  it('sleeps again almost at once when nobody waits at the desk', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const server = fakeServer(states), engine = await engineWith(server);
      (await engine.prepare(request('rules', 'a'))).done(); engine.restSoon();
      await vi.advanceTimersByTimeAsync(2_100); vi.useRealTimers();
      await vi.waitFor(() => expect(engine.status().state).toBe('asleep'));
    } finally { vi.useRealTimers(); }
  });

  it('leaves out a big table that is only looked up on disk', async () => {
    const part = join(folder, 'model', 'Her-Q4-00002-of-00002.gguf'), head = Buffer.alloc(24);
    head.write('GGUF'); head.writeUInt32LE(3, 4); head.writeBigUInt64LE(1n, 8);
    const size = 5 * 1024 ** 3;
    await writeFile(part, head); await truncate(part, size);
    expect(await findEngine(folder)).toMatchObject({ bytes: 3 });
    head.writeBigUInt64LE(2n, 8);
    await writeFile(part, head); await truncate(part, size);
    expect(await findEngine(folder)).toMatchObject({ bytes: 3 + size });
  });

  it('stays awake long enough for the owner to finish writing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const server = fakeServer(states), engine = await engineWith(server, 2_000);
      (await engine.prepare(request('rules', 'a'))).done(); engine.restSoon();
      engine.warm();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(engine.status().state).toBe('awake');
      await vi.advanceTimersByTimeAsync(4_000); vi.useRealTimers();
      await vi.waitFor(() => expect(engine.status().state).toBe('asleep'));
    } finally { vi.useRealTimers(); }
  });

  it('counts memory the Mac could give away', () => {
    const report = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.\nPages wired down:          100.\nAnonymous pages:           200.\nPages occupied by compressor: 50.\n';
    expect(reclaimableBytes(report, 1_000 * 16_384)).toBe(650 * 16_384);
    expect(reclaimableBytes('something else', 1_000)).toBe(0);
  });

  it('starts once for a warning and the request behind it', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    engine.warm(); await engine.prepare(request('rules', 'a'));
    expect(server.spawn).toHaveBeenCalledTimes(1);
  });

  it('says so when the disk with the model is gone, and recovers when it is back', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await rm(folder, { recursive: true });
    await expect(engine.prepare(request('rules', 'a'))).rejects.toThrow('provider.unavailable');
    expect(engine.status()).toMatchObject({ state: 'missing', problem: 'folder' });
    await install();
    await engine.prepare(request('rules', 'a'));
    expect(engine.status().state).toBe('awake');
  });

  it('does not take another program at the same address for its own', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    server.fetch.mockImplementation(async (url: string) => { if (url.endsWith('/health')) { server.children.at(-1)?.emit('exit', 1); return new Response('{}'); } return new Response('{}', { status: 401 }); });
    await expect(engine.prepare(request('rules', 'a'))).rejects.toThrow('provider.unavailable');
    expect(engine.status()).toMatchObject({ state: 'error', problem: 'start' });
  });

  it('passes the key without showing it in the process list', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await engine.prepare(request('rules', 'a'));
    const [, args, options] = server.spawn.mock.calls[0] as unknown as [string, string[], { env: Record<string, string> }];
    expect(args.join(' ')).not.toContain('engine-key');
    expect(options.env).toMatchObject({ LLAMA_API_KEY: 'engine-key' });
    expect(args[args.indexOf('--host') + 1]).toBe('127.0.0.1');
  });
});
