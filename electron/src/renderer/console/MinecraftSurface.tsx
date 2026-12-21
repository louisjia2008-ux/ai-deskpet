import { useLayoutEffect, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import { Bed, CrosshairSimple, Minus, Plus, User } from '@phosphor-icons/react';
import { WorkshopPin } from './MinecraftWorkshops';
import type { MinecraftWorkshop, MinecraftWorldState } from '../../shared/minecraft-world';
import { HALF, paintSurface, SIDE } from './world-terrain';

// An original, small pixel portrait for the companion's pin. Shared by the status view and the map.
export function CompanionPixel(): JSX.Element {
  return <svg aria-hidden="true" viewBox="0 0 24 24" shapeRendering="crispEdges" className="mc-pixel">
    <path fill="#315b89" d="M3 2h2v1h2v2h3V4h4v1h3V3h2V2h2v7h1v4h1v6h-2v2h-4v-1h-2v1H9v-1H7v1H3v-2H1v-6h1V9h1z"/>
    <path fill="#94d7f9" d="M4 4h1v1h2v2h3V6h5v1h2V6h2V4h1v6h1v4h1v4h-2v2h-2v-4H6v4H4v-2H2v-4h1v-4h1z"/>
    <path fill="#f5afc0" d="M5 6h1v1h1v2H5zm14 0v3h-2V7h1V6zM3 14h2v4H3z"/>
    <path fill="#ffebd4" d="M6 12h12v5h-2v2H8v-2H6z"/>
    <path fill="#6ab4de" d="M4 11h5v2H7v2H5v3H4zm13 0h3v6h-2v-3h-1zM9 11h5v2h-3v1H9z"/>
    <path fill="#bceaff" d="M6 9h3V8h6v1h2v3h-3v-2h-1v2h-2v1h-1v-2H9v1H6z"/>
    <path fill="#28446f" d="M8 14h2v3H8zm6 0h2v3h-2zm-3 3h2v1h-2zM16 8h2v1h1V8h2v4h-2v-1h-1v1h-2z"/>
    <path fill="#fbd073" d="M18 9h1v2h-1z"/><path fill="#f992a8" d="M6 16h2v1H6zm10 0h2v1h-2z"/>
    <path fill="#fff" d="M6 9h2v1H6zm2 5h1v1H8zm6 0h1v1h-1z"/>
  </svg>;
}

type Point = { x: number; z: number };
const controls = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as const;
const zooms = [1, 1.32, 1.75, 2.32, 3.1, 4.1];
const limit = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function MinecraftSurface({ status, cells, online, section = false, workshops = [] }: { workshops?: MinecraftWorkshop[] | undefined; section?: boolean; status: MinecraftWorldState; cells: Uint16Array; online: boolean }): JSX.Element {
  const frame = useRef<ComponentRef<'div'>>(null), canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<ComponentRef<'div'>>(null);
  const previous = useRef<Point | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(section ? 4 : 1);
  const [look, setLook] = useState<Point | null>(null);
  const drag = useRef<{ pointer: number; start: Point; centre: Point } | null>(null);
  const { position, ownerPosition, home } = status;
  const left = Math.floor(position.x) - HALF, top = Math.floor(position.z) - HALF;
  useLayoutEffect(() => {
    const element = frame.current!;
    const resize = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (canvas.current && typeof CanvasRenderingContext2D !== 'undefined') paintSurface(canvas.current, cells, left, top, SIDE, section);
  }, [cells, left, top, section]);
  const tile = Math.max(size.width, size.height, 1) / (SIDE - 1) * zooms[zoom]!;
  const clamp = (pt: Point) => ({
    x: limit(pt.x, left + size.width / (2 * tile), left + SIDE - size.width / (2 * tile)),
    z: limit(pt.z, top + size.height / (2 * tile), top + SIDE - size.height / (2 * tile)),
  });
  const centre = clamp(look ?? position);
  const screen = (point: Point) => ({ left: (point.x - centre.x) * tile + size.width / 2, top: (point.z - centre.z) * tile + size.height / 2 });
  const her = screen(position);
  const bed = home?.dimension === status.dimension && (!section || Math.abs(home.position.y - position.y) < 1.5) ? screen({ x: home.position.x + 0.5, z: home.position.z + 0.5 }) : null;
  const owner = online && status.ownerOnline && ownerPosition && (!section || Math.abs(ownerPosition.y - position.y) < 1.5) ? screen(ownerPosition) : null;
  const inside = (pt: { left: number; top: number }) => pt.left > 0 && pt.top > 0 && pt.left < size.width && pt.top < size.height;
  const overhead = cells[HALF * SIDE + HALF]!;
  const material = overhead >> 8;
  const cover = section ? null : (overhead & 255) <= 129 ? null : material >= 3 && material <= 5 ? '她在树荫下' : material === 2 ? '她在水下' : '她在地表下方';
  useLayoutEffect(() => {
    const prev = previous.current;
    previous.current = online && !look ? position : null;
    if (!prev || !previous.current || !layer.current?.animate || drag.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    // Interpolate only between adjacent observations. Never expose a blank edge after a teleport.
    const x = (position.x - prev.x) * tile, z = (position.z - prev.z) * tile;
    if ((!x && !z) || Math.abs(x) + 1 > (tile * (SIDE - 1) - size.width) / 2 ||
        Math.abs(z) + 1 > (tile * (SIDE - 1) - size.height) / 2 || Math.hypot(x, z) > tile * 12) return;
    const motion = layer.current.animate([{ transform: `translate(${x}px, ${z}px)` }, { transform: 'translate(0, 0)' }],
      { duration: 600, easing: 'ease-out' });
    return () => motion.cancel();
  }, [position, tile, look, online, size]);
  return <div ref={frame} className="mc-surface">
    <div className="mc-terrain-layer" ref={layer}>
    <canvas ref={canvas} tabIndex={0} role="img" aria-label={section ? '她所在的室内与地下层' : online ? '她身边的实时地表，方向键移动，回车重新跟随' : '上次看到的地表'}
      style={{ ...screen({ x: left, z: top }), width: tile * SIDE, height: tile * SIDE }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === 'Home') { setLook(null); event.preventDefault(); }
        if (!Object.hasOwn(controls, event.key)) return;
        const [dx, dz] = controls[event.key as keyof typeof controls];
        event.preventDefault(); setLook(clamp({ x: centre.x + dx * 4, z: centre.z + dz * 4 }));
      }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, start: { x: event.clientX, z: event.clientY }, centre };
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onPointerMove={event => {
        const d = drag.current;
        if (d?.pointer !== event.pointerId) return;
        const x = event.clientX - d.start.x, z = event.clientY - d.start.z;
        if (Math.abs(x) + Math.abs(z) > 3) setLook(clamp({ x: d.centre.x - x / tile, z: d.centre.z - z / tile }));
      }} />
    {online && status.dimension === 'minecraft:overworld' && workshops.map(line => {
      const { x, y, z } = line.position;
      if (section && Math.abs(y - position.y) >= 1.5) return null;
      const pt = screen({ x: x + 0.5, z: z + 0.5 });
      return inside(pt) ? <WorkshopPin line={line} key={line.kind} point={pt} /> : null;
    })}
    {bed && inside(bed) && <span className="mc-pin mc-bed" style={bed} role="img" aria-label="她的床" title="她的床"><Bed size={17} weight="fill" /></span>}
    {owner && inside(owner) && <span className="mc-pin mc-visitor" style={owner} role="img" aria-label="你的位置" title="你的位置"><User weight="fill" size={17}/></span>}
    </div>
    {inside(her) && <span className="mc-pin mc-her" style={her} role="img" aria-label={online ? '她的位置' : '最后的位置'}>
      <span><CompanionPixel /></span>
    </span>}
    <div className="mc-map-controls">
      <button aria-label="放大地图" title="放大" disabled={zoom === zooms.length - 1} onClick={() => setZoom(zoom + 1)}><Plus /></button>
      <button aria-label="缩小地图" title="缩小" disabled={!zoom} onClick={() => setZoom(zoom - 1)}><Minus /></button>
      <button aria-label="回到她的位置" aria-pressed={!look} title="回到她的位置" onClick={() => setLook(null)}><CrosshairSimple /></button>
    </div>
    <span className="mc-map-scale" aria-label="地图比例尺"><i style={{ width: tile * (tile > 15 ? 2 : 5) }} />{tile > 15 ? 2 : 5} 格</span>
    {online && (look || cover) && <span className="mc-map-note">{look ? '自由查看' : cover}</span>}
  </div>;
}
