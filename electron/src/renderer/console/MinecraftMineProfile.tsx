import type { MinecraftMineSummary } from '../../shared/minecraft-world';

const title = { outbound: '前往矿道', working: '正在找铁', returning: '沿原路返回', home: '上次矿道', away: '矿道记录' };

/** A cross-section, not a bird's-eye line between two points on different levels. */
export function MinecraftMineProfile({ mine, seeBelow }: { mine: MinecraftMineSummary; seeBelow?: (() => void) | undefined }) {
  const { elevations, step, status } = mine;
  const start = elevations[0], end = elevations.at(-1);
  if (start === undefined || end === undefined) return null;
  const length = elevations.length - 1;
  const x = (i: number) => 6 + i * 198 / Math.max(1, length);
  const y = (h: number) => 7 + (start - h) * 34 / Math.max(6, start - end);
  const path = elevations.map((h, i) => i ? `H${x(i)}V${y(h)}` : `M6 ${y(h)}`).join('');
  const active = status !== 'home' && status !== 'away';
  const marker = step !== null && step >= 0 && step <= length ? step : null;
  const label = `矿道全长 ${length} 格，从 Y ${start} 到 Y ${end}` + (marker === null ? '' : `，她在第 ${marker} 格`);
  return <details className="mc-mine" open={active}>
    <summary>{title[status]} · {length} 格 · Y {end}</summary>
    <div className="mc-mine-chart">
      <div><span>入口 Y {start}</span><span>尽头 Y {end}</span></div>
      <svg viewBox="0 0 210 48" role="img" aria-label={label}>
        <path d="M6 7H204 M6 24H204 M6 41H204" stroke="currentColor" strokeOpacity=".25" strokeDasharray="3 3" />
        <path d={path + `V48H6Z`} fill="currentColor" opacity=".1" />
        <path d={path} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" fill="none" />
        <circle cx="6" cy="7" r="3" fill="currentColor" />
        {marker !== null && <circle cx={x(marker)} cy={y(elevations[marker]!)} r="5" className="mc-mine-here" />}
      </svg>
      <div><span>火把 {mine.torches} 支</span>{mine.pickUses !== null && <span>镐还能用 {mine.pickUses} 次</span>}</div>
      <div><span>完成 {mine.trips} 趟</span><span>共采到粗铁 {mine.found} 个</span></div>
      {active && seeBelow && <button onClick={seeBelow}>看她所在的高度</button>}
    </div>
  </details>;
}
