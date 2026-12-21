import { useState } from 'react';
import type { JSX } from 'react';
import { ArrowClockwise, ArrowCounterClockwise, Check, Stack } from '@phosphor-icons/react';
import type { MinecraftHomeSummary } from '../../shared/minecraft-world';
import { MinecraftHouseDrawing } from './MinecraftHouseDrawing';
import './minecraft-house.css';

const firstHome = '落脚小屋';

export function houseTitle(home: MinecraftHomeSummary, stage = home.stage): string {
  if (stage < 1) return '小屋待修';
  if (stage === 1) return firstHome;
  if (stage === 2) return '带廊小屋';
  return home.style === 'terrace' ? '陶土台院' : home.style === 'gable' ? '木脊山居' : '石檐小院';
}

/** A read-only reconstruction of her last inspection, with no world actions. */
export function MinecraftHouse({ home }: { home: MinecraftHomeSummary }): JSX.Element {
  const [turn, setTurn] = useState(0);
  const [inside, setInside] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const stage = selected && selected < home.stage ? selected : home.stage;
  const latest = stage === home.stage;
  const angle = (home.wing === 'left' ? -34 : home.wing === 'back' ? 146 : 34) + turn * 90;
  const width = stage >= 4 ? home.width : 5;
  const depth = stage >= 4 ? home.depth : stage === 1 ? 5 : 7;
  const blocks = home.blocks ?? [];
  const phases = [firstHome, '门廊', home.style === 'terrace' ? '屋顶晒台' : '坡屋顶', '工作露台', '窗边粮仓'];
  return <section className="mc-house" aria-label="小屋翻新记录">
    <header>
      <div><strong>{houseTitle(home, stage)}</strong><span>{width} × {depth} 格</span></div>
      <div className="mc-house-tools" role="group" aria-label="观察小屋">
        <button aria-label="向左转动小屋" title="向左转" onClick={() => setTurn(t => (t + 3) % 4)}><ArrowCounterClockwise size={17} /></button>
        <button aria-label="向右转动小屋" title="向右转" onClick={() => setTurn(t => (t + 1) % 4)}><ArrowClockwise size={17} /></button>
        <button aria-pressed={inside} aria-label="查看室内" onClick={() => setInside(i => !i)}><Stack size={17} />{inside ? '看外观' : '看室内'}</button>
      </div>
    </header>
    <MinecraftHouseDrawing blocks={blocks} stage={stage} angle={angle} inside={inside} />
    <div className="mc-house-phases" role="group" aria-label="按工序查看已建部分">
      {phases.map((label, index) => {
        const step = index + 1;
        return <button key={step} disabled={step > home.stage} aria-pressed={step === stage}
          onClick={() => setSelected(step === home.stage ? null : step)}>
          <span>{step < home.stage ? <Check weight="bold" size={12} /> : step}</span>{label}
        </button>;
      })}
    </div>
    <small aria-live="polite">{latest ? home.next : '按本次勘查展示至「' + phases[stage - 1] + '」的部分'}</small>
  </section>;
}
