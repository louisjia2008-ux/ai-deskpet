import type { Incident } from './blackbox';
import type { Pos } from './protocol';

/** The live map's 81 × 81 surface (see renderer/console/world-terrain.ts): north up, centred on her. */
const SIDE = 81, HALF = 40, CELL = 6, PANEL = 300;
const PALETTE = [
  '#adbfca', '#abd67c', '#58bace', '#4c9d69', '#337f6b', '#eb9db2', '#f2da9d', '#d7ab69', '#a06d4d',
  '#82ae44', '#e8bc44', '#c97942', '#955a3a', '#bb9362', '#ebf5fa', '#a5d8e3', '#ff8538', '#b2a697',
  '#a6d672', '#9e9d93', '#9a5346', '#ebdb9b', '#a9b6b8', '#e69896', '#b8b29e',
  '#566175', '#1a2335', '#ae73ee', '#e25e4b', '#cd883e', '#edb97e', '#909da9', '#c08a54',
];
const KIND = { death: '倒下', hurt: '重伤', trapped: '被困', stalled: '没进展', pinned: '困在屋里', spin: '原地打转' } as const;

export function decodeSurface(encoded: string): Uint16Array | null {
  if (!encoded || encoded.length > SIDE * SIDE * 4 || encoded.length % 4) return null;
  const data = Buffer.from(encoded, 'base64');
  if (data.length % 3) return null;
  const cells = new Uint16Array(SIDE * SIDE);
  let offset = 0;
  for (let i = 0; i < data.length; i += 3) {
    const n = data[i]!, material = data[i + 1]!;
    if (n === 0 || offset + n > cells.length || material >= PALETTE.length) return null;
    cells.fill(material * 256 + data[i + 2]!, offset, offset + n);
    offset += n;
  }
  return offset === cells.length ? cells : null;
}

const esc = (s: string) => s.replace(/[&<>"]/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const clock = (tod: number) => {
  const hours = (Math.floor(tod / 1000) + 6) % 24;
  return `${String(hours).padStart(2, '0')}:${String(Math.floor((tod % 1000) * 0.06)).padStart(2, '0')}`;
};

/** A top-down picture of the incident: ground, her path, the monsters, her door, and the last choices. */
export function renderIncident(incident: Incident): string {
  const last = incident.frames.at(-1);
  const centre: Pos | null = incident.surface?.centre ?? last?.at ?? null;
  const cells = incident.surface ? decodeSurface(incident.surface.tiles) : null;
  const size = SIDE * CELL;
  const project = (p: Pos) => [(p[0] - centre![0] + HALF + 0.5) * CELL, (p[2] - centre![2] + HALF + 0.5) * CELL] as const;
  const inside = (p: Pos | null): p is Pos => !!p && !!centre && Math.abs(p[0] - centre[0]) <= HALF && Math.abs(p[2] - centre[2]) <= HALF;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${size + PANEL}" height="${size}" viewBox="0 0 ${size + PANEL} ${size}" font-family="sans-serif">`);
  out.push(`<rect width="${size + PANEL}" height="${size}" fill="#1f2630"/>`);
  // Ground tiles edge to edge, without the hairline seams anti-aliasing leaves between rows.
  if (cells) out.push('<g shape-rendering="crispEdges">');
  if (cells) {
    for (let row = 0; row < SIDE; row++) {
      let col = 0;
      while (col < SIDE) {
        const kind = cells[col + row * SIDE]! >> 8;
        let run = 1;
        while (col + run < SIDE && cells[col + run + row * SIDE]! >> 8 === kind) run++;
        out.push(`<rect x="${col * CELL}" y="${row * CELL}" width="${run * CELL}" height="${CELL}" fill="${PALETTE[kind]}"/>`);
        col += run;
      }
    }
    out.push('</g>');
  } else {
    out.push(`<rect width="${size}" height="${size}" fill="#3a4656"/><text x="10" y="20" fill="#cfd8e3" font-size="12">没有地表快照（只画位置）</text>`);
  }
  if (centre) {
    const path = incident.frames.map(f => f.at).filter(inside).map(p => project(p).join(',')).join(' ');
    if (path) out.push(`<polyline points="${path}" fill="none" stroke="#1565ff" stroke-width="2" stroke-opacity=".8"/>`);
    const { door, bed } = incident.home;
    if (inside(door)) { const [x, y] = project(door); out.push(`<rect x="${x - 5}" y="${y - 5}" width="10" height="10" fill="#8b5a2b" stroke="#fff" stroke-width="1.5"/>`); }
    if (inside(bed)) { const [x, y] = project(bed); out.push(`<rect x="${x - 4}" y="${y - 3}" width="8" height="6" fill="#e04848" stroke="#fff"/>`); }
    const seen = new Set<string>();
    for (const f of incident.frames.slice(-40)) for (const t of f.threats) {
      if (!inside(t.at) || seen.has(t.type + t.at.join())) continue;
      seen.add(t.type + t.at.join());
      const [x, y] = project(t.at);
      out.push(`<circle cx="${x}" cy="${y}" r="4.5" fill="${t.hidden ? 'none' : '#e53935'}" stroke="#e53935" stroke-width="2"/>`);
      if (t.targeting) out.push(`<circle cx="${x}" cy="${y}" r="8" fill="none" stroke="#ffeb3b" stroke-width="1.5"/>`);
    }
    if (inside(last?.at ?? null)) { const [x, y] = project(last!.at!); out.push(`<circle cx="${x}" cy="${y}" r="6" fill="#ff4fd8" stroke="#fff" stroke-width="2"/>`); }
  }
  const lines: Array<[string, string, number]> = [
    [`${KIND[incident.kind]} · 第 ${incident.day} 天 ${clock(incident.tod)}`, '#ffffff', 15],
    [incident.detail, '#ffd54f', 12],
    [last ? `血 ${last.health} · 饱食 ${last.food} · ${last.at?.join(', ') ?? ''}` : '', '#cfd8e3', 12],
    ['', '#000', 8],
    ['最近的选择：', '#90caf9', 12],
  ];
  let previous = '';
  const choices: string[] = [];
  for (const f of [...incident.frames].reverse()) {
    const text = `${clock(f.tod)} ${f.label}`;
    if (f.label !== previous) choices.push(text);
    previous = f.label;
    if (choices.length >= 14) break;
  }
  for (const c of choices) lines.push([c, '#e0e0e0', 11]);
  lines.push(['', '#000', 8], ['粉点=她  蓝线=路径  红点=怪(空心=看不见)  黄圈=盯着她  棕方块=门', '#9aa7b5', 10]);
  let y = 22;
  for (const [text, colour, font] of lines) {
    if (text) out.push(`<text x="${size + 12}" y="${y}" fill="${colour}" font-size="${font}">${esc(text.length > 34 ? text.slice(0, 33) + '…' : text)}</text>`);
    y += font + 7;
  }
  out.push('</svg>');
  return out.join('');
}
