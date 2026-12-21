import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { DEDICATED_MAP_ARTIFACT, DEDICATED_MAP_URL, ensureDownload, prepareDedicatedMapConfiguration } from './dedicated-artifacts';

const URL = 'https://example.invalid/fixture.jar';
const contents = 'verified';
const checksum = createHash('sha256').update(contents).digest('hex');

test('managed squaremap is pinned to the official Fabric 1.21.8 artifact', () => {
  expect(DEDICATED_MAP_ARTIFACT).toEqual({
    version: '1.3.8', file: 'squaremap-fabric-mc1.21.8-1.3.8.jar', size: 8_849_492,
    url: 'https://github.com/jpenilla/squaremap/releases/download/v1.3.8/squaremap-fabric-mc1.21.8-1.3.8.jar',
    sha256: '3d7c46e83f531c7fc5963839549a39b1b70d3e18150b888a6b4782231fd635cf',
  });
  expect(DEDICATED_MAP_URL).toBe('http://127.0.0.1:38271');
});

test('startup replaces an unsafe existing map binding and prevents remote player-head requests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'deskpet-map-config-test-'));
  try {
    await mkdir(join(directory, 'squaremap'));
    await writeFile(join(directory, 'squaremap', 'config.yml'), 'settings:\n  internal-webserver:\n    bind: 0.0.0.0\n');
    await prepareDedicatedMapConfiguration(directory);
    const config = await readFile(join(directory, 'squaremap', 'config.yml'), 'utf8');
    expect(config).toContain("bind: '127.0.0.1'");
    expect(config).toContain('port: 38271');
    expect(config).toContain('update-checker: false');
    expect(config).toContain('show-head: false');
    expect(config).toContain("heads-url: ''");
    expect(config).not.toContain('0.0.0.0');
    expect(await readdir(join(directory, 'squaremap'))).toEqual(['config.yml']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('retries a transient HTTP failure and interrupted body, then publishes checked bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'deskpet-download-test-'));
  const file = join(directory, 'fixture.jar');
  const interrupted = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(Buffer.from('ver')); },
    pull(controller) { controller.error(new Error('connection closed')); },
  });
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(interrupted))
    .mockResolvedValueOnce(new Response(contents));
  vi.stubGlobal('fetch', fetch);
  try {
    await ensureDownload(file, URL, 'sha256', checksum, new AbortController().signal, contents.length);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await readFile(file, 'utf8')).toBe(contents);
    expect(await readdir(directory)).toEqual(['fixture.jar']);
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  ['permanent HTTP response', () => new Response(null, { status: 404 }), /HTTP 404/u],
  ['insecure redirect', () => new Response(null, { status: 302, headers: { Location: 'http://example.invalid/fixture.jar' } }), /requires HTTPS/u],
  ['oversized body', () => new Response(contents + '!'), /download limit/u],
  ['checksum mismatch', () => new Response('modified'), /SHA256 verification failed/u],
] as const)('rejects a %s without retry or a cached file', async (_name, response, error) => {
  const directory = await mkdtemp(join(tmpdir(), 'deskpet-download-test-'));
  const fetch = vi.fn().mockResolvedValue(response());
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(ensureDownload(join(directory, 'fixture.jar'), URL, 'sha256', checksum, new AbortController().signal, contents.length)).rejects.toThrow(error);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await readdir(directory)).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

test('downloads through an injected fetch and refuses a followed redirect that ends on HTTP', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'deskpet-download-test-'));
  const global = vi.fn();
  vi.stubGlobal('fetch', global);
  const followed = (url: string, body: string) => Object.defineProperty(new Response(body), 'url', { value: url });
  try {
    const injected = vi.fn().mockResolvedValue(followed('https://cdn.example.invalid/fixture.jar', contents));
    await ensureDownload(join(directory, 'fixture.jar'), URL, 'sha256', checksum, new AbortController().signal, contents.length, injected);
    expect(injected).toHaveBeenCalledTimes(1);
    expect(global).not.toHaveBeenCalled();
    expect(await readFile(join(directory, 'fixture.jar'), 'utf8')).toBe(contents);

    const insecure = vi.fn().mockResolvedValue(followed('http://cdn.example.invalid/other.jar', contents));
    await expect(ensureDownload(join(directory, 'other.jar'), URL, 'sha256', checksum, new AbortController().signal, contents.length, insecure))
      .rejects.toThrow(/requires HTTPS/u);
    expect(await readdir(directory)).toEqual(['fixture.jar']);
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});
