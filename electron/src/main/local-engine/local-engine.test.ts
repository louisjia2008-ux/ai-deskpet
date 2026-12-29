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
  { role: 'system', content: rules }, { role: 'system', content: 'working rules' }, ...said.map((content, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, content }))] });

/** Stands in for llama-server: its slot is a string that can be written to and read from a file. */
const fakeServer = (states: () => string) => {
  const log: string[] = []; let slot = '', up = false, hold: Promise<void> | null = null;
  const children: Array<EventEmitter & { kill: (signal: string) => boolean; pid: number; exitCode: number | null; signalCode: null }> = [];
  const spawn = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { pid: 99_999_999, exitCode: null as number | null, signalCode: null,
      kill: (signal: string) => { log.push(signal); up = false; slot = ''; child.exitCode = 0; void Promise.resolve().then(() => child.emit('exit', 0)); return true; } });
    children.push(child); up = true; log.push('start');
    return child;
  });
  const reply = (status = 200) => new Response('{}', { status });
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!up) throw new TypeError('refused');
    if (url.endsWith('/health')) return reply();
    if ((init.headers as Record<string, string>).authorization !== 'Bearer engine-key') return reply(401);
    if (url.endsWith('/props')) return reply();
    const body = JSON.parse(String(init.body)) as { filename?: string; messages?: unknown; max_tokens?: number; add_generation_prompt?: boolean; reasoning_effort?: string };
    if (url.endsWith('action=save')) { log.push('save'); await writeFile(join(states(), body.filename!), slot); return reply(); }
    if (url.endsWith('action=restore')) { slot = await readFile(join(states(), body.filename!), 'utf8'); log.push(`restore ${slot}`); return reply(); }
    if (url.endsWith('action=erase')) { slot = ''; log.push('erase'); return reply(); }
    log.push('ahead');
    await Promise.race([hold ?? Promise.resolve(), new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))]);
    slot = JSON.stringify(body.messages); log.push(`read ${body.max_tokens} ${body.add_generation_prompt}${body.reasoning_effort ? ` ${body.reasoning_effort}` : ''}`);
    return reply();
  });
  return { log, children, spawn, fetch, read: (text: string) => { slot = text; }, block: (promise: Promise<void> | null) => { hold = promise; } };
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
  it('ignores the picture reader next to the model', async () => {
    await writeFile(join(folder, 'model', 'mmproj-Her.gguf'), 'eyes');
    expect(await findEngine(folder)).toMatchObject({ name: 'Her-Q4' });
  });
});

describe('LocalEngine', () => {
  it('uses no process until she is needed, and picks up after sleeping where she stopped', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    expect(engine.status().state).toBe('asleep');
    expect(server.spawn).not.toHaveBeenCalled();
    await engine.prepare(request('rules', 'hello'));
    expect(engine.status().state).toBe('awake');
    server.read(secretWords);
    await engine.sleep();
    expect(engine.status().state).toBe('asleep');
    await engine.prepare(request('rules', 'hello', 'hi', 'again'));
    expect(server.log).toEqual(['start', 'save', 'SIGTERM', 'start', `restore ${secretWords}`]);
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
    await engine.prepare(request('a group', 'x')); server.read('group');
    await engine.prepare(request('rules', 'hello')); server.read(secretWords);
    await engine.forget(); engine.done(); await engine.sleep();
    expect(server.log.slice(-2)).toEqual(['erase', 'SIGTERM']);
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

  it('gives each set of rules its own reading', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await engine.prepare(request('private chat', 'a')); server.read('private');
    await engine.prepare(request('a group', 'b')); server.read('group');
    await engine.prepare(request('private chat', 'a', 'b', 'c'));
    expect(server.log).toEqual(['start', 'save', 'save', 'restore private']);
  });

  it('reads ahead up to the next message and lets a real message go first', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await engine.prepare(request('rules', 'a')); engine.done();
    await engine.readAhead(request('rules', 'a', 'b'));
    expect(server.log).toContain('read 0 false');
    // The thinking setting may be written into the first line the model reads.
    await engine.readAhead({ ...request('rules', 'a', 'b'), reasoningEffort: 'none' });
    expect(server.log).toContain('read 0 false none');
    server.block(new Promise(() => undefined));
    const ahead = engine.readAhead(request('rules', 'a', 'b', 'c', 'd'));
    await vi.waitFor(() => expect(server.log.filter(line => line === 'ahead')).toHaveLength(3));
    await engine.prepare(request('rules', 'a', 'b', 'c'));
    await ahead;
    expect(engine.status().state).toBe('awake');
  });

  it('comes back to an interrupted head start once the other request is over', async () => {
    const server = fakeServer(states), engine = await engineWith(server);
    await engine.prepare(request('chat', 'a')); server.read('chat'); engine.done();
    server.block(new Promise(() => undefined));
    const ahead = engine.readAhead(request('chat', 'a', 'b'));
    await vi.waitFor(() => expect(server.log).toContain('ahead'));
    await engine.prepare(request('notes to self', 'x')); await ahead;
    server.read('notes'); server.block(null); engine.done();
    await vi.waitFor(() => expect(server.log.at(-1)).toBe('read 0 false'));
    expect(server.log).toEqual(['start', 'ahead', 'save', 'save', 'restore chat', 'ahead', 'read 0 false']);
  });

  it('does not stop in the middle of a long reply that a warning came before', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 20);
    engine.warm(); await engine.prepare(request('rules', 'a'));
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(engine.status().state).toBe('awake');
  });

  it('gives the memory back after a quiet while, and not during a reply', async () => {
    const server = fakeServer(states), engine = await engineWith(server, 30);
    await engine.prepare(request('rules', 'a'));
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(engine.status().state).toBe('awake');
    engine.done();
    await vi.waitFor(() => expect(engine.status().state).toBe('asleep'));
    expect(server.log.at(-1)).toBe('SIGTERM');
  });

  const args = (server: Server, start = 0): string[] => (server.spawn.mock.calls[start] as unknown as [string, string[]])[1];

  it('keeps only the busiest part in memory when the whole model would crowd out other programs', async () => {
    const roomy = fakeServer(states), tight = fakeServer(states);
    const first = await engineWith(roomy); await first.prepare(request('rules', 'a')); await first.dispose();
    const second = await engineWith(tight, 60_000, 1024 ** 3); await second.prepare(request('rules', 'a'));
    expect(args(roomy)).not.toContain('--cpu-moe');
    expect(second.status()).toMatchObject({ state: 'awake', light: true });
    expect(args(tight)).toEqual(expect.arrayContaining(['--cpu-moe', '--moe-cache-mib', '--no-repack']));
  });

  it('starts plainly when a model does not know the faster settings, and remembers it', async () => {
    const server = fakeServer(states), start = server.spawn.getMockImplementation()!;
    server.spawn.mockImplementation(((_program: string, given: string[]) => {
      const child = start();
      if (given.includes('--spec-type')) child.kill('refused');
      return child;
    }) as never);
    const engine = await engineWith(server);
    await engine.prepare(request('rules', 'a')); await engine.sleep(); await engine.prepare(request('rules', 'a'));
    expect(server.spawn.mock.calls).toHaveLength(3);
    expect([0, 1, 2].map(start => args(server, start).includes('--spec-type'))).toEqual([true, false, false]);
  });

  it('sleeps again almost at once when nobody waits at the desk', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const server = fakeServer(states), engine = await engineWith(server);
      await engine.prepare(request('rules', 'a')); engine.done(); engine.restSoon();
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
      await engine.prepare(request('rules', 'a')); engine.done(); engine.restSoon();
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
