// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  permission: vi.fn(), network: vi.fn(), windowOpen: vi.fn(), navigate: vi.fn(), destroy: vi.fn(),
  load: vi.fn<(url: string) => Promise<void>>(), execute: vi.fn<() => Promise<boolean>>(),
  capture: vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AAAA' })),
}));
vi.mock('electron', () => ({
  session: { fromPartition: () => ({ setPermissionRequestHandler: mocked.permission, webRequest: { onBeforeRequest: mocked.network } }) },
  BrowserWindow: vi.fn(function () {
    return { webContents: { setWindowOpenHandler: mocked.windowOpen, on: mocked.navigate, executeJavaScript: mocked.execute, capturePage: mocked.capture },
      loadURL: mocked.load, isDestroyed: () => mocked.destroy.mock.calls.length > 0, destroy: mocked.destroy };
  }),
}));
import { captureMinecraftMap, minecraftMapReady } from './world-map-snapshot';

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
test('captures loaded tiles from the pinned local origin and always destroys the private window', async () => {
  mocked.load.mockResolvedValueOnce(); mocked.execute.mockResolvedValueOnce(true);
  expect(await captureMinecraftMap('http://127.0.0.1:38271/')).toBe('data:image/png;base64,AAAA');
  expect(mocked.destroy).toHaveBeenCalledOnce();
  const network = mocked.network.mock.calls[0]![0] as (details: { url: string }, callback: (reply: { cancel: boolean }) => void) => void;
  const reply = vi.fn(); network({ url: 'https://outside.invalid/' }, reply); expect(reply).toHaveBeenLastCalledWith({ cancel: true });
  network({ url: 'blob:http://127.0.0.1:38271/tile' }, reply); expect(reply).toHaveBeenLastCalledWith({ cancel: false });
});
test('bounds a stalled loadURL as well as tile waiting and closes the window on timeout', async () => {
  vi.useFakeTimers(); mocked.load.mockImplementationOnce(() => new Promise<void>(() => undefined));
  const result = captureMinecraftMap('http://127.0.0.1:38271/');
  await vi.advanceTimersByTimeAsync(15_000);
  await expect(result).resolves.toBeNull(); expect(mocked.destroy).toHaveBeenCalledOnce();
});
test('closes the private window when navigation fails and rejects other origins before opening it', async () => {
  mocked.load.mockRejectedValueOnce(new Error('synthetic map closed'));
  await expect(captureMinecraftMap('http://127.0.0.1:38271/')).rejects.toThrow('synthetic map closed');
  expect(mocked.destroy).toHaveBeenCalledOnce();
  await expect(captureMinecraftMap('https://outside.invalid/')).rejects.toThrow('Unknown map address');
});

test('queries only the pinned map subframe and treats a detached frame as unavailable', async () => {
  const frame = { url: 'about:blank', executeJavaScript: vi.fn().mockResolvedValue(true) };
  const window = { webContents: { mainFrame: { frames: [frame] } } } as unknown as Electron.BrowserWindow;
  for (const url of ['about:blank', 'http://127.0.0.1:38272/', 'blob:http://127.0.0.1:38271/id',
    'http://127.0.0.1:38271/other', 'http://name@127.0.0.1:38271/']) {
    frame.url = url;
    expect(await minecraftMapReady(window)).toBe(false);
  }
  expect(frame.executeJavaScript).not.toHaveBeenCalled();
  frame.url = 'http://127.0.0.1:38271/?x=123';
  expect(await minecraftMapReady(window)).toBe(true);
  frame.executeJavaScript.mockRejectedValueOnce(new Error('detached'));
  expect(await minecraftMapReady(window)).toBe(false);
});
