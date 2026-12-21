/** North is up. WorldSurface.java sends 81 rows of material / relative height pairs, run-length encoded. */
export const SIDE = 81;
export const HALF = (SIDE - 1) / 2;
const CELL = 8;
const palette = [
  '#adbfca', '#abd67c', '#58bace', '#4c9d69', '#337f6b', '#eb9db2', '#f2da9d', '#d7ab69', '#a06d4d',
  '#82ae44', '#e8bc44', '#c97942', '#955a3a', '#bb9362', '#ebf5fa', '#a5d8e3', '#ff8538', '#b2a697',
  '#a6d672', '#9e9d93', '#9a5346', '#ebdb9b', '#a9b6b8', '#e69896', '#b8b29e',
  '#566175', '#1a2335', '#ae73ee', '#e25e4b', '#cd883e', '#edb97e', '#909da9', '#c08a54',
];
export function decodeSurface(encoded: string): Uint16Array | null {
  if (!encoded || encoded.length > SIDE * SIDE * 4 || encoded.length % 4) return null;
  const result = new Uint16Array(SIDE * SIDE);
  let data: string;
  try { data = globalThis.atob(encoded); } catch { return null; }
  if (data.length % 3) return null;
  let offset = 0;
  for (let i = 0; i < data.length; i += 3) {
    const n = data.charCodeAt(i), material = data.charCodeAt(i + 1);
    if (n === 0 || offset + n > result.length || material >= palette.length) return null;
    result.fill(material * 256 + data.charCodeAt(i + 2), offset, offset + n);
    offset += n;
  }
  return offset === result.length ? result : null;
}

// Texture noise is anchored to blocks, so moving the map never re-rolls a leaf or a wave.
const grain = (x: number, z: number) => {
  let v = Math.imul(x, 0x45d9f3b) ^ Math.imul(z, 0x119de1f3);
  v = Math.imul(v ^ (v >>> 16), 0x45d9f3b);
  return (v ^ (v >>> 16)) >>> 0;
};
const tree = (n: number) => n >= 3 && n <= 5;
export function paintSurface(canvas: HTMLCanvasElement, cells: Uint16Array, left: number, top: number, side = SIDE, fog = false): void {
  canvas.width = canvas.height = side * CELL;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  const box = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color; ctx.fillRect(x, y, w, h);
  };
  const cell = (x: number, y: number) => x >= 0 && x < side && y >= 0 && y < side ? cells[x + y * side]! : 0;
  const shade = 'rgba(20,60,62,.20)', light = 'rgba(255,255,199,.34)';
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) {
    const x = col * CELL, y = row * CELL, wx = col + left, wz = row + top;
    const value = cell(col, row), kind = value >> 8, height = value & 255;
    const north = cell(col, row - 1), west = cell(col - 1, row), south = cell(col, row + 1), east = cell(col + 1, row);
    const n = grain(wx, wz), a = n % 5, b = (n >>> 6) % 6;
    box(palette[kind]!, x, y, 8, 8);
    if (!kind) {
      if (fog) {
        box('#283950', x, y, 8, 8);
        if (wx % 8 === 0 && wz % 8 === 0) box('#455873', x, y, 2, 2);
        continue;
      }
      box('#b8cbd5', x, y, 4, 4); box('#b8cbd5', x + 4, y + 4, 4, 4);
      continue;
    }
    const tint = (n >>> 10) % 7;
    if (tint < 3) box('rgba(29,72,77,.046)', x, y, 8, 8);
    if (tint === 6) box('rgba(255,255,207,.086)', x, y, 8, 8);
    if (kind === 2 || kind === 16) {
      const coast = [north, west, south, east].some(v => v && v >> 8 !== kind);
      if (coast) {
        box(kind === 2 ? '#79d6d7' : '#ffb844', x, y, 8, 8);
        if (north >> 8 !== kind) box('#fffbdabb', x, y, 8, 1);
        if (west >> 8 !== kind) box('#fffbdabb', x, y, 1, 8);
      } else if (kind === 2 && [cell(col - 3, row), cell(col + 3, row), cell(col, row + 3), cell(col, row - 3)].every(v => v >> 8 === 2)) {
        box('rgba(35,99,191,.25)', x, y, 8, 8);
      }
      if (n % 4 === 0) box('rgba(244,255,255,.58)', x + a, y + b, 3, 1);
    } else if (kind === 25) {
      box('#8997ac', x, y, 8, 2); box('#343f53', x, y + 6, 8, 2); box('#647591', x+1, y+2, 6, 3);
    } else if (kind === 31) {
      box('#4d5664', x+1, y+1, 6, 2); box('#313846', x+1, y+4, 6, 3); box('#e18948', x+2, y+5, 4, 1);
    } else if (kind === 32) {
      for (const d of [2, 5]) { box('#764b2c', x+d, y, 1, 8); box('#764b2c', x, y+d, 8, 1); }
    } else if (kind === 28) {
      box('#772d32', x+1, y+1, 6, 6); box('#ff9667', x+2, y+2, 4, 4);
    } else if (kind === 29) {
      box('#704329', x, y+3, 8, 2); box('#ffed8b', x+3, y+2, 2, 4);
    } else if (kind === 27) {
      box('#683b97', x+1, y+1, 6, 6); box('#d9a2fc', x+a, y+b, 2, 2);
    } else if (tree(kind)) {
      const edge = !tree(south >> 8) || (south & 255) < height, sun = !tree(north >> 8) || (north & 255) < height;
      if (edge) box('rgba(7,61,53,.42)', x, y + 4, 8, 4);
      if (!tree(east >> 8) || (east & 255) < height) box('rgba(10,65,37,.28)', x + 5, y, 3, 8);
      if (sun) box(light, x, y, 8, 2);
      if (!tree(west >> 8) || (west & 255) < height) box(light, x, y, 2, 6);
      if (sun || !edge) box('rgba(222,248,131,.18)', x, y, 6, 6);
      box(light, x + a, y + b, 3, 2); box(shade, x + 5 - a, y + 6 - b, 2, 2);
      box('rgba(7,61,44,.12)', x + b, y + a, 3, 3);
    } else if (kind === 11 || kind === 12 || kind === 19) {
      box(shade, x, y + 3, 8, 1); box(shade, x, y + 7, 8, 1);
      box(shade, x + (wx % 2 ? 0 : 4), y, 1, 4); box(shade, x + (wx % 2 ? 4 : 0), y + 4, 1, 4);
      box(light, x + a, y + 4, 3, 1);
      if (north >> 8 !== kind) box('#fff0a6', x, y, 8, 1);
      if (south >> 8 !== kind) box('#864c38', x, y + 6, 8, 2);
    } else if (kind >= 8 && kind <= 10) {
      for (let f = 0; f < 8; f += 4) {
        box('#936039', x + f, y, 1, 8);
        box(light, x + f + 1, y + 1, 1, 5);
        if (kind !== 8) box(kind === 9 ? '#396c36' : '#ffeb78', x + f + 2, y + a, 2, 4);
      }
    } else {
      if (kind === 1 || kind === 18) {
        if (n % 5 === 0) {
          box('#78b961', x + a, y + b, 3, 1);
          box('#78b961', x + a + 1, y + b - 1, 1, 1);
        }
        if (kind === 18) { box('#fff9ce', x + 2, y + 2, 4, 3); box('#f5916b', x + 3, y + 3, 2, 2); }
      }
      if (n % 3) box('rgba(255,255,206,.28)', x + a, y + b, 2, 1);
      if (n % 4 === 0) box('rgba(85,72,36,.13)', x + b, y + 7 - b, 2, 1);
    }
    // Local hill shading and cast shadows use measured heights, including the canopy above a path.
    const up = (north & 255) - height, side = (west & 255) - height;
    if (north && up > 0) box(shade, x, y, 8, Math.min(8, up * 2));
    if (west && side > 0) box('rgba(21,61,55,.13)', x, y, Math.min(8, side * 2), 8);
    if (!tree(kind) && south && (south & 255) < height) box('rgba(68,62,23,.24)', x, y + 6, 8, 2);
    if (!tree(kind) && north && up < 0) box(light, x, y, 8, 1);
  }
}
