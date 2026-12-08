/* global Document */
/** Synthetic rounded-lens maps only. No DOM/content/desktop pixels are sampled. */
export interface GlassOpticsGeometry {
  width: number;
  height: number;
  radius: number;
  dpr: number;
}

export interface GlassOpticsMaps {
  normalURL: string;
  causticsURL: string;
  pixelWidth: number;
  pixelHeight: number;
  pixels: number;
}

export const GLASS_OPTICS_MAX_PIXELS = 250_000;
const MAX_TEXTURE_SIDE = 2_048;
const clamp = (value: number, minimum: number, maximum: number): number => Math.min(maximum, Math.max(minimum, value));

export const glassOpticsNormal = (x: number, y: number, width: number, height: number, radius: number): { distance: number; nx: number; ny: number } => {
  const px = x - width / 2, py = y - height / 2;
  const qx = Math.abs(px) - (width / 2 - radius), qy = Math.abs(py) - (height / 2 - radius);
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0), length = Math.hypot(ox, oy);
  const distance = length + Math.min(Math.max(qx, qy), 0) - radius;
  if (length > .0001) return { distance, nx: ox / length * Math.sign(px), ny: oy / length * Math.sign(py) };
  return qx > qy ? { distance, nx: Math.sign(px), ny: 0 } : { distance, nx: 0, ny: Math.sign(py) };
};

export const glassOpticsTextureSize = (geometry: GlassOpticsGeometry): { pixelWidth: number; pixelHeight: number; pixels: number } => {
  const { width, height, dpr } = geometry;
  if (![width, height, dpr, geometry.radius].every(Number.isFinite) || width <= 0 || height <= 0 || dpr <= 0) throw new Error('glassOptics.invalidGeometry');
  const density = Math.min(dpr, 2, Math.sqrt(GLASS_OPTICS_MAX_PIXELS / (width * height)));
  const pixelWidth = Math.max(1, Math.min(MAX_TEXTURE_SIDE, Math.floor(width * density)));
  const pixelHeight = Math.max(1, Math.min(MAX_TEXTURE_SIDE, Math.floor(height * density), Math.floor(GLASS_OPTICS_MAX_PIXELS / pixelWidth)));
  return { pixelWidth, pixelHeight, pixels: pixelWidth * pixelHeight };
};

/** Geometry is encoded once; changing strength, theme or blur never calls this. */
export const createGlassOpticsMaps = (document: Document, geometry: GlassOpticsGeometry): GlassOpticsMaps => {
  const size = glassOpticsTextureSize(geometry);
  const normalCanvas = document.createElement('canvas'), causticsCanvas = document.createElement('canvas');
  normalCanvas.width = causticsCanvas.width = size.pixelWidth;
  normalCanvas.height = causticsCanvas.height = size.pixelHeight;
  try {
    const normalContext = normalCanvas.getContext('2d'), causticsContext = causticsCanvas.getContext('2d');
    if (!normalContext || !causticsContext) throw new Error('glassOptics.noCanvas');
    const normal = normalContext.createImageData(size.pixelWidth, size.pixelHeight);
    const caustics = causticsContext.createImageData(size.pixelWidth, size.pixelHeight);
    const radius = clamp(geometry.radius, 0, Math.min(geometry.width, geometry.height) / 2);
    const band = Math.max(1, Math.min(19, radius * .78));
    for (let y = 0; y < size.pixelHeight; y++) for (let x = 0; x < size.pixelWidth; x++) {
      const point = glassOpticsNormal((x + .5) * geometry.width / size.pixelWidth, (y + .5) * geometry.height / size.pixelHeight, geometry.width, geometry.height, radius);
      const depth = -point.distance, t = clamp(1 - depth / band, 0, 1);
      const shoulder = depth >= 0 ? Math.sin(t * Math.PI / 2) ** 2 : 0;
      const offset = (y * size.pixelWidth + x) * 4;
      // B is the constant reference; the filter subtracts it before adding .5.
      normal.data[offset] = Math.round(128 + point.nx * shoulder * 112);
      normal.data[offset + 1] = Math.round(128 + point.ny * shoulder * 112);
      normal.data[offset + 2] = 128; normal.data[offset + 3] = 255;
      const directional = Math.max(0, -point.nx * .60 - point.ny * .80) ** 5;
      const rim = Math.exp(-(Math.max(depth, 0) ** 2) / 2.4), highlight = Math.exp(-((depth - 2.5) ** 2) / 5);
      const alpha = depth >= 0 ? clamp((rim * .58 + highlight * .25) * directional + rim * .04, 0, .8) : 0;
      caustics.data[offset] = caustics.data[offset + 1] = caustics.data[offset + 2] = 255;
      caustics.data[offset + 3] = Math.round(alpha * 255);
    }
    normalContext.putImageData(normal, 0, 0); causticsContext.putImageData(caustics, 0, 0);
    const normalURL = normalCanvas.toDataURL('image/png'), causticsURL = causticsCanvas.toDataURL('image/png');
    if (!normalURL.startsWith('data:image/png;base64,') || !causticsURL.startsWith('data:image/png;base64,')) throw new Error('glassOptics.encodingFailed');
    return { ...size, normalURL, causticsURL };
  } finally {
    normalCanvas.width = normalCanvas.height = causticsCanvas.width = causticsCanvas.height = 1;
  }
};
