import { memo, useId } from 'react';
import type { JSX } from 'react';
import type { MinecraftHouseBlock } from '../../shared/minecraft-world';

type View = { blocks: MinecraftHouseBlock[]; stage: number; angle: number; inside: boolean };
type Point = [number, number];
type Face = 'top' | 'x' | 'z';

// A local survey is small enough to draw visible faces directly. The grain, joinery
// and fittings are little illustrations, independent of any resource pack.
function palette(id: string, y: number) {
  if (id === 'wildflowers' || id === 'pink_petals') return 'plant';
  if (id === 'leaf_litter' || id === 'short_grass' || id === 'bush' || id.endsWith('_flower') || id.endsWith('_sapling')) return 'plant';
  if (id.endsWith('_door')) return y === 2 ? 'glass' : 'door';
  if (id === 'glass') return 'window';
  if (id.endsWith('_fence')) return 'lattice';
  if (id === 'barrel') return 'barrel';
  if (id === 'terracotta' || id.endsWith('_terracotta') && !id.endsWith('_glazed_terracotta')) return 'clay';
  if (id.endsWith('_bed')) return 'quilt';
  if (id.endsWith('_carpet')) return 'rug';
  if (id.endsWith('_torch') || id === 'torch') return 'light';
  if (id.endsWith('_log') || id.endsWith('_wood')) return 'bark';
  if (id.endsWith('_planks')) return 'boards';
  if (id === 'chest' || id === 'crafting_table' || id === 'furnace') return id;
  if (id === 'snow_block') return 'snow';
  if (id.includes('grass') || id === 'podzol') return 'turf';
  if (id === 'dirt' || id === 'coarse_dirt') return 'earth';
  return 'stone';
}

const tints = {
  glass: '#ba7142', door: '#c37e46', quilt: '#e67367', light: '#ffbf48', bark: '#98603e', boards: '#dfaa71',
  chest: '#cb7932', crafting_table: '#ce8346', furnace: '#8296a6', turf: '#89af67', earth: '#9e7759', stone: '#9baec0', plant: '#72985a',
  snow: '#e6f5ff', clay: '#c98060', rug: '#b78868',
  window: '#93d6eb', lattice: '#a76b42', barrel: '#b9743c',
};
type Texture = keyof typeof tints;
const yarn: Record<string, [string, string]> = {
  white: ['#f2e8d9', '白'], light_gray: ['#a9acb0', '淡灰'], gray: ['#626370', '灰'], black: ['#393749', '黑'],
  brown: ['#905b40', '棕'], red: ['#c74d46', '红'], orange: ['#e68744', '橙'], yellow: ['#f1c451', '黄'],
  lime: ['#95c65b', '黄绿'], green: ['#60804c', '绿'], cyan: ['#34878a', '青'], light_blue: ['#74bfe6', '淡蓝'],
  blue: ['#485baf', '蓝'], purple: ['#905aa8', '紫'], magenta: ['#c862b5', '品红'], pink: ['#ed97ac', '粉红'],
};
const clayTones: Record<string, string> = {
  white: '#eed5bd', light_gray: '#b9a197', gray: '#725b58', black: '#46343a', brown: '#915a3e',
  orange: '#d77b3f', red: '#b34e3b', yellow: '#e2ad50', pink: '#d17b73', magenta: '#b46983',
  purple: '#906083', blue: '#615b87', light_blue: '#8b91ad', cyan: '#729295', green: '#74834b', lime: '#9aab51',
};
function color(kind: Texture, id: string, top: boolean): string {
  if (kind === 'clay') return clayTones[id.replace(/_terracotta$/u, '')] ?? tints.clay;
  if (kind === 'bark' && top) return '#e0af77';
  if (kind === 'turf' && !top) return tints.earth;
  if (kind === 'boards' || kind === 'bark') {
    const planks = kind === 'boards';
    if (id.startsWith('birch_')) return planks ? '#eed09a' : '#dbcdb7';
    if (id.startsWith('cherry_')) return planks ? '#ecafaa' : '#825566';
    if (id.startsWith('spruce_') || id.startsWith('dark_oak_')) return planks ? '#ae784f' : '#704838';
    if (id.startsWith('acacia_')) return planks ? '#db8357' : '#80726b';
  }
  if (kind === 'quilt' || kind === 'rug') return yarn[id.replace(/_(?:bed|carpet)$/u, '')]?.[0] ?? tints[kind];
  return tints[kind];
}

function Detail({ kind, top }: { kind: Texture; top: boolean }): JSX.Element | null {
  switch (kind) {
    case 'rug': return top ? <>
      <path d="M1 0V24M23 0V24M3 0V24M21 0V24" stroke="#9d6046" opacity=".6"/>
      <path d="M4 0V24M20 0V24M12 3L19 12L12 21L5 12Z" stroke="#ffdfa1" strokeWidth="1.3"/>
      <path d="M12 7L16 12L12 17L8 12ZM7 0L12 3L17 0M7 24L12 21L17 24" fill="#ae5b45" stroke="#ffe9b9"/>
      <path d="M12 10L14 12L12 14L10 12Z" fill="#fff1ce"/>
    </> : <path d="M0 12H24" stroke="#ffe9b9" strokeWidth="4"/>;
    case 'window': return <>
      <path d="M1 1H23V23H1Z" stroke="#4e8798" strokeWidth="1.3"/>
      <path d="M3 3H21M3 3V21M4 14L13 5M9 17L16 10M17 19L20 16" stroke="#fff" opacity=".88" strokeWidth="1.35"/>
    </>;
    case 'barrel': return top
      ? <><path d="M2 2H22V22H2ZM4 4H20V20H4Z" stroke="#5c3621" fill="#df9d55"/>
        <path d="M9 4V20M15 4V20" stroke="#9f5b35"/><circle cx="16.5" cy="8" r="2.5" fill="#604337"/></>
      : <><path d="M1 0V24M6 0V24M12 0V24M18 0V24M23 0V24" stroke="#713a1d" strokeWidth="1.5"/>
        <path d="M4 0V24M16 0V24" stroke="#edb465" strokeWidth="2"/>
        <path d="M0 5H24M0 19H24" stroke="#473d3d" strokeWidth="4"/>
        <path d="M2 4H22M2 18H22" stroke="#a59782" strokeWidth="1.3"/></>;
    case 'snow': return <>
      <path d="M2 7H6M17 14H22M9 20H12" stroke="#a0c7df" strokeWidth="1.7" opacity=".54" />
      <path d="M13 2V8M10 5H16M3 13H7M5 11V15" stroke="#fff" strokeWidth="1.5" />
    </>;
    case 'boards': return <>
      <path d="M0 8H24M0 16H24M16 0V8M6 8V16M20 16V24" stroke="#582b1e" opacity=".39" strokeWidth=".9" />
      <path d="M0 1H24M1 9H23M0 17H24M3 4H11M10 20H14" stroke="#ffe3aa" opacity=".56" />
      <path d="M2 6H6M15 13H21M5 22H9" stroke="#6d4730" opacity=".28" />
    </>;
    case 'bark': return top
      ? <path d="M2 2H22V22H2ZM5 5H19V19H5ZM9 9H15V15H9Z" stroke="#8f5534" opacity=".65" strokeWidth="1.6" />
      : <><path d="M3 0V24M7 0V15M12 8V24M16 0V19M21 0V24" stroke="#461e22" opacity=".42" strokeWidth="2"/>
        <path d="M5 4V22M10 1V7M18 11V20" stroke="#ffd28b" opacity=".35" strokeWidth="1.6"/></>;
    case 'clay': return <>
      <path d="M1 21H23V23H1ZM3 15H9M15 6H20" stroke="#613822" opacity=".2" strokeWidth="1.4" />
      <path d="M1 1H23M2 2V10M6 7H10M13 16H20" stroke="#fff1cf" opacity=".36" strokeWidth="1.6" />
    </>;
    case 'stone': return <>
      <path d="M0 9H24M0 18H24M9 0V9M16 9V18M6 18V24" stroke="#40556b" opacity=".6"/>
      <path d="M1 1H8M10 1H23M1 10H15M17 10H23M7 19H23" stroke="#eef8ff" opacity=".62"/>
      <path d="M12 6H16M4 15H11M19 13H21M7 22H13" stroke="#49596c" strokeWidth="1.7" opacity=".22"/>
    </>;
    case 'door': return <>
      <path d="M2 0V23H22V0M12 0V23M6 5V18M17 5V18" stroke="#61371f" strokeWidth="2"/>
      <path d="M3 3H7" stroke="#ffe5a0" strokeWidth="3" />
    </>;
    case 'glass': return <><rect x="3" y="3" width="18" height="18" rx="1" fill="#ffda8b" stroke="#79492a" strokeWidth="2"/>
      <path d="M3 12H21M12 3V21" stroke="#925434" strokeWidth="2"/></>;
    case 'crafting_table': return top
      ? <><path d="M1 1H23V23H1ZM8 1V23M16 1V23M1 8H23M1 16H23" stroke="#693723" strokeWidth="2"/>
        <path d="M2 3H22M2 11H22" stroke="#ffdc9c" opacity=".65" /></>
      : <><path d="M2 24V2H22V24M2 20H22" stroke="#66331e" strokeWidth="4"/>
        <path d="M8 8V16M15 8V16" stroke="#f2d6a8" strokeWidth="3" /></>;
    case 'chest': return <><path d="M1 1H23V23H1ZM0 9H24" stroke="#69341d" strokeWidth="2"/>
      {!top && <rect x="10" y="7" width="4" height="7" fill="#ffeab5" stroke="#744535"/>}</>;
    case 'furnace': return top ? <rect x="4" y="4" width="16" height="16" fill="#607384" stroke="#abbecf" />
      : <><path d="M4 6H20M4 16H20" stroke="#303e4c" strokeWidth="6"/><path d="M4 10H20M4 20H20" stroke="#acc1cd"/></>;
    case 'quilt': return top ? <>
      <path d="M2 0V24M22 0V24" stroke="#502a27" opacity=".34" strokeWidth="1.2"/>
      <path d="M3 0V24M21 0V24M6 0V24M18 0V24" stroke="#ffe0a2" opacity=".68"/>
      <path d="M6 0L18 12L6 24M18 0L6 12L18 24" stroke="#fff3cf" strokeDasharray="1.5 1" opacity=".8"/>
      <path d="M12 8L16 12L12 16L8 12Z" fill="#bd6348" stroke="#ffdd94"/>
    </> : <>
      <path d="M0 14H24" stroke="#ffefce" strokeWidth="3"/>
      <path d="M0 20H24" stroke="#aa6940" strokeWidth="8"/>
      <path d="M0 23H24M3 17V24M21 17V24" stroke="#673723" strokeWidth="2"/>
    </>;
    case 'turf': return <path d={top ? 'M3 6H8M16 10H21M6 17H12' : 'M0 4H24'} stroke={top ? '#b8d977' : '#80a752'} strokeWidth={top ? 2 : 8}/>;
    case 'earth': return <path d="M1 6H9M16 14H21M4 19H10" stroke="#55372b" strokeWidth="2.5" opacity=".35"/>;
    default: return null;
  }
}

const key = (x: number, y: number, z: number) => [x, y, z].join();
const matrix = ([x, y]: Point, [a, b]: Point, [c, d]: Point) =>
  'matrix(' + [(a - x) / 24, (b - y) / 24, (c - x) / 24, (d - y) / 24, x, y].join(' ') + ')';

/** A cutaway removes only the two nearest walls and canopy, rotating with the viewer.
 * Selecting an earlier phase filters today's survey. It never invents missing parts. */
export const MinecraftHouseDrawing = memo(function MinecraftHouseDrawing({ blocks, angle, inside, stage }: View) {
  const prefix = useId();
  const cut = inside ? .68 : .47;
  const rise = Math.sqrt(1 - cut * cut);
  const rad = angle * Math.PI / 180, s = Math.sin(rad), c = Math.cos(rad);
  const sx = Math.sign(s), sz = -Math.sign(c);
  const depth = (x: number, z: number) => x * s - z * c;
  const project = (x: number, y: number, z: number): Point =>
    [24 * (-x * c - z * s), 24 * (depth(x, z) * cut - y * rise)];
  const visible = blocks.filter(([x, y, z, phase]) => {
    if (phase > stage) return false;
    if (!inside) return true;
    if (phase >= 4) return y < 4;
    return y < 3 && !(phase === 1 && y > 0 && (x === (sx > 0 ? 4 : 0) || z === (sz > 0 ? 4 : 0)));
  }).sort(([x, y, z], [i, j, k]) => y - j || depth(x, z) - depth(i, k));
  const solids = new Set(visible.filter(([, y, , , name]) =>
    !name.endsWith('_slab') && !['quilt', 'rug', 'door', 'glass', 'light', 'plant', 'window', 'lattice'].includes(palette(name, y))).map(([x, y, z]) => key(x, y, z)));
  const xs: number[] = [], ys: number[] = [];
  const details = new Map<string, JSX.Element>();
  // BuildHut places the head at (1,1,3) in the survey's local frame.
  // Don't infer a complete bed from a single block in an older survey.
  const bed = visible.find(([x, y, z, , name]) => x === 1 && y === 1 && z === 3 && name.endsWith('_bed'))?.[4];
  const paired = bed && visible.some(([x, y, z, , name]) => x === 1 && y === 1 && z === 2 && name === bed);
  const pieces = visible.map(([x, y, z, phase, name]) => {
    const kind = palette(name, y), cell = key(x, y, z);
    const inBed = paired && x === 1 && y === 1 && name === bed && (z === 2 || z === 3);
    const bedPart = inBed ? (z === 3 ? 'head' : 'foot') : undefined;
    const cloth = kind === 'quilt' ? yarn[name.slice(0, -4)] : undefined;
    if (kind === 'lattice') {
      const post = (i: number, dy: number) => project(x + (z > 4 ? i : 0), y + dy, z + (z > 4 ? 0 : i)).join(',');
      const rails = [.25, .75].map(h => 'M' + post(-.5, h) + 'L' + post(.5, h)).join('');
      return <g key={cell} data-phase={phase} data-block={name}>
        <path d={rails} stroke="#603823" strokeWidth="5"/>
        <path d={rails} stroke="#d99451" strokeWidth="3"/>
        <path d={'M' + post(0, 0) + 'L' + post(0, 1)} stroke="#613b29" strokeWidth="7"/>
        <path d={'M' + post(0, .05) + 'L' + post(0, .98)} stroke={tints.lattice} strokeWidth="4"/>
      </g>;
    }
    if (kind === 'plant') {
      const [u, v] = project(x, y, z);
      if (name === 'wildflowers' || name === 'pink_petals') {
        const pink = name === 'pink_petals';
        return <g key={cell} data-block={name} data-phase={phase} transform={'translate(' + u + ' ' + v + ')'}>
          <title>{pink ? '粉红花簇' : '野花'}</title>
          <path d="M-8 1l-4 -6l7 3l2 4l1 -8l4 5l8 -6l-3 7l-7 2Z" fill="#528043"/>
          {[[0, -8], [-7, -4], [6, -3], [-1, 1]].map(([dx, dy], i) =>
            <g key={i} transform={'translate(' + dx + ' ' + dy + ')'}>
              <path d="M-3 -1H-1V-3H1V-1H3V1H1V3H-1V1H-3Z"
                fill={pink ? i % 2 ? '#ffe1ed' : '#ff93b4' : i % 2 ? '#fff3ac' : '#ffbf35'} />
              <rect x="-1" y="-1" width="2" height="2" fill={pink ? '#bd5272' : '#bd6e18'}/>
            </g>)}
        </g>;
      }
      return <g key={cell} data-block={name} data-phase={phase} transform={'translate(' + u + ' ' + v + ')'}>
        {name === 'leaf_litter' ? <path d="M-6 0L-3 -2L0 0L-4 1ZM2 0L7 1L4 3Z" fill="#b56f3e" />
          : <path d="M0 2L-8 -9L-2 -6L0 -14L2 -6L7 -8L3 1Z" fill={tints.plant} />}
      </g>;
    }
    if (kind === 'light') {
      const [u, v] = project(x, y, z);
      return <g key={cell} transform={'translate(' + u + ' ' + v + ')'}>
        <path d="M0 0V-10" stroke="#693824" strokeWidth="3.4"/>
        <circle cy="-12" r="17" fill={'url(#' + prefix + '-glow)'}/>
        <path d="M-3 -9V-14L1 -18L3 -10Z" fill="#ffae36" stroke="#dc7822"/><circle cy="-12" r="2.2" fill="#fff2b3"/>
      </g>;
    }
    const h = kind === 'rug' ? 1 / 16 : kind === 'quilt' ? .56 : name.endsWith('_slab') ? .5 : 1;
    const door = kind === 'door' || kind === 'glass';
    const nearX = x + sx / 2, farX = x - sx / 2;
    const nearZ = z + (door ? -.4 + sz / 10 : sz / 2), farZ = z + (door ? -.4 - sz / 10 : -sz / 2);
    const near = project(nearX, y + h, nearZ), down = project(nearX, y, nearZ);
    const alongX = project(farX, y + h, nearZ), alongZ = project(nearX, y + h, farZ);
    xs.push(near[0], alongX[0], alongZ[0]);
    ys.push(down[1], project(farX, y + h, farZ)[1]);
    function face(side: Face, end: Point, bottom: Point) {
      const top = side === 'top', ref = prefix + '-' + kind + (top ? '-top' : '');
      if (!details.has(ref)) details.set(ref, <g id={ref} key={ref} fill="none"><Detail kind={kind} top={top} /></g>);
      const shade = top ? 0 : (side === 'x' ? s : c) > 0 ? .23 : .09;
      return <g transform={matrix(near, end, bottom)}>
        <rect width="24" height="24" fill={color(kind, name, top)} fillOpacity={kind === 'window' ? .38 : 1}
          stroke="#523930" strokeOpacity=".54" strokeWidth=".8"/>
        <use href={'#' + ref} />
        {top && bedPart === 'head' && <g data-pillow="" transform={sz > 0 ? 'rotate(0)' : 'rotate(180 12 12)'}>
          <path d="M0 0H24V14H0Z" fill="#e5c99e"/>
          <rect x="3" y="3" width="18" height="10" rx="2" fill="#b48e73"/>
          <rect x="3" y="1.6" width="18" height="10" rx="2" fill="#fff8e7" stroke="#ba927b" strokeWidth=".7"/>
          <path d="M5 4H18M6 5V9M18 5V9" stroke="#e6d2b1" fill="none"/>
          <path d="M0 14H24V18H0Z" fill="#fff5d8" stroke="#b9825d" strokeWidth=".8"/>
        </g>}
        {shade > 0 && kind !== 'window' && <rect width="24" height="24" fill="#271d32" opacity={shade}/>}
        {top && <path d="M0 24V0H24" fill="none" stroke="#fff0c2" strokeWidth=".8" opacity=".6"/>}
      </g>;
    }
    return <g key={cell} data-phase={phase} data-block={name} data-bed-part={bedPart}>
      {kind === 'quilt' && <title>{cloth ? cloth[1] + '色床' : '床'}{bedPart === 'head' ? '头' : bedPart === 'foot' ? '尾' : ''}</title>}
      {kind === 'rug' && <title>{yarn[name.slice(0, -7)] ? yarn[name.slice(0, -7)]![1] + '色地毯' : '地毯'}</title>}
      {(door || !solids.has(key(x + sx, y, z))) && face('x', alongZ, down)}
      {(door || !solids.has(key(x, y, z + sz))) && face('z', alongX, down)}
      {!solids.has(key(x, y + 1, z)) && face('top', alongX, alongZ)}
    </g>;
  });
  if (!xs.length) return <span>等她回家再看看。</span>;
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  return <svg viewBox={[x0 - 14, y0 - 7, w + 28, h + 18].join(' ')} role="img"
    className="mc-house-model" aria-label={'她的家，' + (inside ? '室内剖面' : '外观') + '，第 ' + stage + ' 阶段'}>
    <defs>
      <radialGradient id={prefix + '-glow'}>
        <stop stopColor="#fff4a5"/><stop offset="1" stopColor="#ffc131" stopOpacity="0"/>
      </radialGradient>
      {[...details.values()]}
    </defs>
    {pieces}
  </svg>;
}, (a, b) => a.angle === b.angle && a.inside === b.inside && a.stage === b.stage &&
  a.blocks.length === b.blocks.length && a.blocks.every((block, i) => block.every((v, j) => b.blocks[i]?.[j] === v)));
