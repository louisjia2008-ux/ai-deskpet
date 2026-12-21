import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import { Bed, CrosshairSimple, Footprints, Minus, Plus } from '@phosphor-icons/react';
import { atlasDimensions, ATLAS_SIDE } from '../../shared/minecraft-world';
import type { AtlasDimension, AtlasPage, MinecraftWorldAPI, MinecraftWorldState } from '../../shared/minecraft-world';
import { paintSurface } from './world-terrain';
import type { MinecraftWorkshop } from '../../shared/minecraft-world';
import { WorkshopPin } from './MinecraftWorkshops';
import { CompanionPixel } from './MinecraftSurface';

const labels = ['主世界', '下界', '末地'];
type Point = { x: number; z: number };
const bounded = (v: number) => Math.max(-30_000_000, Math.min(30_000_000, Math.round(v)));
const zero = { x: 0, z: 0 };

export function MinecraftAtlas({
  api, status, online, workshops = [], focus, showTrail = true,
}: {
  api: MinecraftWorldAPI; status: MinecraftWorldState; online: boolean; workshops?: MinecraftWorkshop[] | undefined;
  focus?: Point | undefined; showTrail?: boolean;
}): JSX.Element {
  const [dim, setDim] = useState<AtlasDimension>(() => focus ? 'minecraft:overworld' : atlasDimensions.find(v => status.dimension === v) ?? atlasDimensions[0]);
  const [centre, setCentre] = useState<Point | undefined>(focus);
  const [page, setPage] = useState<AtlasPage>();
  const [scale, setScale] = useState<1 | 2 | 4>(1);
  const [trail, setTrail] = useState(showTrail);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(zero);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const frame = useRef<ComponentRef<'div'>>(null);
  const canvas = useRef<ComponentRef<'canvas'>>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const { worldId, position, dimension, home } = status;

  useLayoutEffect(() => {
    if (!frame.current || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) { setWidth(entry.contentRect.width); setHeight(entry.contentRect.height); }
    });
    ro.observe(frame.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    let disposed = false, reading = false;
    const update = async () => {
      if (document.hidden || reading) return;
      reading = true;
      try {
        const next = await api.request({ action: 'atlas', worldId, dimension: dim, centre, scale });
        if (disposed) return;
        if (!next.ok || !next.atlas) { setError(true); return; }
        setError(false); setPage(next.atlas); setOffset(zero);
      } catch { if (!disposed) setError(true); }
      finally { reading = false; }
    };
    void update();
    const interval = online ? setInterval(() => { if (!drag.current) void update(); }, 5000) : undefined;
    document.addEventListener('visibilitychange', update);
    return () => { disposed = true; clearInterval(interval); document.removeEventListener('visibilitychange', update); };
  }, [api, centre, dim, scale, online, worldId]);

  useLayoutEffect(() => {
    if (!page || !canvas.current || typeof CanvasRenderingContext2D === 'undefined') return;
    const raw = window.atob(page.cells), cells = new Uint16Array(ATLAS_SIDE ** 2);
    for (let i = 0; i < cells.length; i++) cells[i] = raw.charCodeAt(i*3) * 256 + raw.charCodeAt(i*3+1);
    paintSurface(canvas.current, cells, page.left, page.top, ATLAS_SIDE, true);
    const ctx = canvas.current.getContext('2d');
    if (!ctx || !trail) return;
    for (let i = 0; i < cells.length; i++) if (raw.charCodeAt(i*3+2)) {
      const x = i % ATLAS_SIDE * 8 + 4, y = Math.floor(i / ATLAS_SIDE) * 8 + 4;
      ctx.fillStyle = '#fff6d5'; ctx.fillRect(x - 4, y - 4, 8, 8);
      ctx.fillStyle = '#b44364'; ctx.fillRect(x - 3, y - 3, 6, 6);
    }
  }, [page, trail]);
  const side = Math.max(width, height, 1);
  const unit = side / ATLAS_SIDE / (page?.scale ?? scale);
  const mid = page ? { x: page.left + Math.floor(ATLAS_SIDE * page.scale / 2), z: page.top + Math.floor(ATLAS_SIDE * page.scale / 2) } : zero;
  const screen = (at: Point) => ({ left: (at.x - mid.x) * unit + width / 2, top: (at.z - mid.z) * unit + height / 2 });
  const move = (x: number, z: number) => setCentre({ x: bounded(mid.x + x), z: bounded(mid.z + z) });
  const reset = () => {
    setOffset(zero);
    setCentre(dim === dimension ? { x: bounded(position.x), z: bounded(position.z) } : undefined);
  };
  return <div ref={frame} className="mc-surface mc-atlas">
    {page && !error && <div className="mc-terrain-layer" style={{ transform: `translate(${offset.x}px, ${offset.z}px)` }}>
      <canvas ref={canvas} role="img" aria-label="探索足迹地图，拖动或使用方向键浏览" tabIndex={0}
        style={{ width: side, height: side, left: (width-side)/2, top: (height-side)/2 }}
        onKeyDown={e => {
          const step = scale * 24;
          if (e.key === 'ArrowLeft') move(-step, 0);
          else if (e.key === 'ArrowRight') move(step, 0);
          else if (e.key === 'ArrowUp') move(0, -step);
          else if (e.key === 'ArrowDown') move(0, step);
          else if (e.key === 'Home' || e.key === 'Enter') reset();
          else return;
          e.preventDefault();
        }}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={e => { const d = drag.current; if (d?.id === e.pointerId) setOffset({ x: e.clientX - d.x, z: e.clientY - d.y }); }}
        onPointerUp={e => {
          const d = drag.current;
          if (d?.id !== e.pointerId) return;
          drag.current = null; move((d.x - e.clientX) / unit, (d.y - e.clientY) / unit);
        }}
        onLostPointerCapture={() => { if (drag.current) { drag.current = null; setOffset(zero); } }} />
      {online && dim === 'minecraft:overworld' && workshops.map(line =>
        <WorkshopPin key={line.kind} line={line} point={screen(line.position)} />)}
      {home?.dimension === dim && <span className="mc-pin mc-bed" role="img" aria-label="她的床" style={screen(home.position)}><Bed size={17}/></span>}
      {dimension === dim && <span className="mc-pin mc-her" role="img" aria-label={online ? '她的位置' : '最后的位置'} style={screen(position)}>
        <span><CompanionPixel/></span></span>}
    </div>}
    <div className="mc-map-clock mc-atlas-dims">
      {atlasDimensions.map((d, i) => <button key={d} aria-pressed={d === dim} onClick={() => {
        if (d !== dim) { setDim(d); setCentre(undefined); setOffset(zero); setPage(undefined); }
      }}>{labels[i]}</button>)}
    </div>
    <div className="mc-map-controls">
      <button title="显示足迹" aria-label="显示足迹" aria-pressed={trail} onClick={() => setTrail(!trail)}><Footprints/></button>
      <button aria-label="放大地图" disabled={scale === 1} onClick={() => setScale(scale === 4 ? 2 : 1)}><Plus/></button>
      <button aria-label="缩小地图" disabled={scale === 4} onClick={() => setScale(scale === 1 ? 2 : 4)}><Minus/></button>
      <button title="回到最近位置" aria-label="回到最近位置" onClick={reset}><CrosshairSimple/></button>
    </div>
    {error || !page || !page.explored ? <span className="mc-map-note">{error ? '暂时读不到探索记录' : !page ? '正在展开地图' : '这里还没有探索记录'}</span> : null}
    <div className="mc-map-location">中心 <code>X {mid.x}{'  '}Z {mid.z}</code></div>
    <span className="mc-map-scale"><i style={{ width: unit * 10 * scale }}/>{10 * scale} 格</span>
  </div>;
}
