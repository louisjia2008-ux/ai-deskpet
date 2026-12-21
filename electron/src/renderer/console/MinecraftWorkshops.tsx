import { Fire, Funnel, MapPin } from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { MinecraftWorkshop } from '../../shared/minecraft-world';

const names = { smelter: '自动熔炉', collector: '漏斗收集箱' };

function Device({ kind }: Pick<MinecraftWorkshop, 'kind'>): JSX.Element {
  const Icon = kind === 'smelter' ? Fire : Funnel;
  return <Icon weight="fill" size={16} aria-hidden="true" />;
}

export function WorkshopPin({ line, point }: { line: MinecraftWorkshop; point: { left: number; top: number } }): JSX.Element {
  return <span className={'mc-pin mc-machine mc-' + line.kind} style={point} role="img" aria-label={names[line.kind] + '的位置'}>
    <Device kind={line.kind} />
  </span>;
}

function result(line: MinecraftWorkshop): string {
  if (line.blocked) return line.pending ? '取货受阻' : '暂时无法使用';
  if (line.pending) return '等待取货';
  if (line.ingots) return '已取回 ' + line.ingots + ' 锭铁';
  if (line.runs) return line.kind === 'smelter' ? '试烧成功' : '已验证过货';
  return line.kind === 'smelter' ? '等待试烧' : '已验证开关';
}

export function MinecraftWorkshops({ lines, locate }: {
  lines: MinecraftWorkshop[]; locate?: ((line: MinecraftWorkshop) => void) | undefined;
}): JSX.Element {
  return <section className="mc-workshops" aria-label="她搭的装置">
    {lines.map(line => {
      const { x, y, z } = line.position;
      const label = names[line.kind];
      const title = '出料箱位置 ' + [x, y, z].join(' · ');
      return <div key={line.kind} className="mc-device">
        <span className={'mc-machine mc-' + line.kind}><Device kind={line.kind} /></span>
        <div><strong>{label}</strong><small>{result(line)}</small></div>
        {locate ? <button type="button" title={title} aria-label={'在地图上定位' + label} onClick={() => locate(line)}>
          <MapPin size={17} weight="duotone" />
        </button> : <small title={title}>{x} · {z}</small>}
      </div>;
    })}
  </section>;
}
