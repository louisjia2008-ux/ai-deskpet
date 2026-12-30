import { nativeImage } from 'electron';
import type { NativeImage } from 'electron';
import type { Glimpse } from './companion-browser';

/** A control's place in the window, in the page's own pixels. */
export interface Seat { number: number; x: number; y: number; width: number; height: number }

/** Wide enough to read labels, and about 500 tokens for the model. */
const VIEW_WIDTH = 832;
const CROP_MARGIN = 70;
/** Three columns by five rows for each digit from 0 to 9, a row per character: 4 is the left dot, 2 the middle, 1 the right. */
const SHAPES = ['75557', '26227', '71747', '71717', '55711', '74717', '74757', '71122', '75757', '75717'].map(rows => [...rows].map(Number));

/** Draws each number on a yellow tag across the top left corner of its control, so the words inside stay readable. Pixels are blue, green, red, alpha. */
export function drawNumbers(pixels: Buffer, width: number, height: number, seats: readonly Seat[], scale = 2): void {
  const put = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = (y * width + x) * 4;
    pixels[at] = dark ? 0 : 60; pixels[at + 1] = dark ? 0 : 225; pixels[at + 2] = dark ? 0 : 255; pixels[at + 3] = 255;
  };
  for (const seat of seats) {
    const text = String(seat.number), wide = (text.length * 4 + 1) * scale, high = 7 * scale;
    const left = Math.max(0, Math.min(width - wide, Math.round(seat.x - wide / 2))), top = Math.max(0, Math.min(height - high, Math.round(seat.y - high / 2)));
    for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) put(left + x, top + y, false);
    [...text].forEach((digit, index) => SHAPES[Number(digit)]!.forEach((row, y) => {
      for (let x = 0; x < 3; x++) if (row & (4 >> x)) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(left + (1 + index * 4 + x) * scale + dx, top + (1 + y) * scale + dy, true);
    }));
  }
}

/** A blue frame around one control, without covering it. */
export function drawFrame(pixels: Buffer, width: number, height: number, box: Omit<Seat, 'number'>, thick = 3): void {
  const left = Math.round(box.x) - 4, top = Math.round(box.y) - 4, right = Math.round(box.x + box.width) + 4, bottom = Math.round(box.y + box.height) + 4;
  for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) for (let x = Math.max(0, left); x < Math.min(width, right); x++) {
    if (x >= left + thick && x < right - thick && y >= top + thick && y < bottom - thick) continue;
    const at = (y * width + x) * 4;
    pixels[at] = 235; pixels[at + 1] = 90; pixels[at + 2] = 20; pixels[at + 3] = 255;
  }
}

/** The whole window with numbers drawn in, or only what surrounds one control, framed. */
export function numbered(full: NativeImage, pageWidth: number, seats: readonly Seat[], crop: boolean): Glimpse {
  const size = full.getSize(), ratio = size.width / pageWidth;
  if (crop) {
    const seat = seats[0]!, x = Math.max(0, seat.x - CROP_MARGIN), y = Math.max(0, seat.y - CROP_MARGIN);
    const width = Math.min(pageWidth - x, seat.width + seat.x - x + CROP_MARGIN, 640), height = Math.min(size.height / ratio - y, seat.height + seat.y - y + CROP_MARGIN, 400);
    const part = full.crop({ x: Math.round(x * ratio), y: Math.round(y * ratio), width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) });
    const small = part.resize({ width: Math.max(64, Math.round(width)), quality: 'best' }), area = small.getSize(), pixels = Buffer.from(small.toBitmap());
    drawFrame(pixels, area.width, area.height, { x: seat.x - x, y: seat.y - y, width: seat.width, height: seat.height });
    return glimpse(nativeImage.createFromBitmap(pixels, area));
  }
  const small = full.resize({ width: VIEW_WIDTH, quality: 'best' }), { width, height } = small.getSize(), shrink = VIEW_WIDTH / pageWidth;
  const pixels = Buffer.from(small.toBitmap());
  drawNumbers(pixels, width, height, seats.map(seat => ({ ...seat, x: seat.x * shrink, y: seat.y * shrink })));
  return glimpse(nativeImage.createFromBitmap(pixels, { width, height }));
}

const glimpse = (image: NativeImage): Glimpse => ({ png: image.toPNG().toString('base64'), ...image.getSize() });
