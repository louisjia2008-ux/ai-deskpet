import { BrowserWindow, session } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { isMinecraftMapUrl, MINECRAFT_MAP_ORIGIN } from '../../shared/minecraft-world';

// Chromium fires iframe.load for error documents too. Only report a real, decoded
// squaremap tile, never Leaflet's transparent images/clear.png for unexplored terrain.
const decodedTile = `Array.from(document.querySelectorAll('img.leaflet-tile-loaded')).some(tile =>
  tile.complete && tile.naturalWidth > 1 && (tile.src.startsWith('blob:' + location.origin + '/') || tile.src.startsWith(location.origin + '/tiles/')))`;

export async function minecraftMapReady(window: BrowserWindow | null): Promise<boolean> {
  try {
    const frame = window?.webContents.mainFrame.frames.find(child => isMinecraftMapUrl(child.url));
    return !!frame && await frame.executeJavaScript(decodedTile) === true && isMinecraftMapUrl(frame.url);
  } catch { return false; } // A collapse or navigation can detach the frame during the check.
}

/** The map gets its own in-memory, network-restricted browser; no app preload or credentials. */
export async function captureMinecraftMap(url: string): Promise<string | null> {
  if (!isMinecraftMapUrl(url)) throw new Error('Unknown map address.');
  const isolated = session.fromPartition('deskpet-world-map-snapshot');
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try { allowed = new URL(details.url).origin === MINECRAFT_MAP_ORIGIN; } catch { /* Refuse unknown schemes. */ }
    callback({ cancel: !allowed });
  });
  const view = new BrowserWindow({ show: false, width: 960, height: 640, webPreferences: {
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (event, destination) => {
    if (new URL(destination).origin !== MINECRAFT_MAP_ORIGIN) event.preventDefault();
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await view.loadURL(url);
        for (let count = 0; count < 30 && !view.isDestroyed(); count++) {
          const ready: unknown = await view.webContents.executeJavaScript(decodedTile);
          if (ready === true) return (await view.webContents.capturePage()).toDataURL();
          await delay(200);
        }
        return null;
      })(),
      new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 15_000); }),
    ]);
  } finally { if (timeout) clearTimeout(timeout); if (!view.isDestroyed()) view.destroy(); }
}
