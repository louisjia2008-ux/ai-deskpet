import { MINECRAFT_MAP_ORIGIN } from '../shared/minecraft-world';

const BASE_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

export const contentSecurityPolicy = (source: string, developmentEntry?: string): string => {
  const url = new URL(source);
  // Forge serves the console on a per-build port. Only its compiled entry may embed the map.
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.href === developmentEntry
      && url.pathname === '/main_window/index.html' && !url.username && !url.password && url.origin !== MINECRAFT_MAP_ORIGIN) {
    return BASE_POLICY.replace("frame-src 'none'", `frame-src ${MINECRAFT_MAP_ORIGIN}`);
  }
  if (url.protocol === 'http:' && url.origin === MINECRAFT_MAP_ORIGIN && !url.username && !url.password) {
    // squaremap fetches PNGs from its own server and displays them via URL.createObjectURL.
    return BASE_POLICY.replace("img-src 'self' data:", "img-src 'self' data: blob:");
  }
  if (url.protocol === 'deskpet:' && url.host === 'app' && url.pathname === '/main_window/index.html') {
    return BASE_POLICY.replace("img-src 'self' data:", "img-src 'self' data: deskpet://managed/reply-images/")
      .replace("frame-src 'none'", `frame-src ${MINECRAFT_MAP_ORIGIN}`);
  }
  const overlay = url.protocol === 'deskpet:' && url.hostname === 'app' && url.pathname === '/overlay_window/index.html';
  if (!overlay) return BASE_POLICY;
  return BASE_POLICY
    .replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval' deskpet://managed/core/live2dcubismcore.min.js")
    .replace("img-src 'self' data:", "img-src 'self' data: deskpet://managed/models/")
    .replace("connect-src 'self'", "connect-src 'self' deskpet://managed/models/")
    .concat('; media-src deskpet://managed/models/');
};
