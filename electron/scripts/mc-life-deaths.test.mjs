// @vitest-environment node
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectDeathEvidence, renderDeathsMarkdown } from './mc-life-deaths.mjs';

const entries = readFileSync(new URL('./fixtures/mc-life-deaths/timeline.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line));

describe('死亡前 90 秒', () => {
  it('includes the exact window across midnight, ending at the death even for equal timestamps', () => {
    const [first, second] = collectDeathEvidence(entries);
    expect(first).toMatchObject({ day: 2, cause: 'arrow', attacker: 'minecraft:skeleton', doing: '吃东西（eat）' });
    expect(first.lines).toHaveLength(8);
    expect(first.lines[0]).toMatch(/23:58:30\.000.*开始.*mine.*count=3/u);
    expect(first.lines[1]).toMatch(/结束.*mine.*成功.*gained=3/u);
    expect(first.lines[2]).toMatch(/生命 8.*饱食度 16.*砍树/u);
    expect(first.lines[3]).toContain('下雨了');
    expect(first.lines[4]).toMatch(/生命 4.*minecraft:skeleton.*4\.5 格.*eat/u);
    expect(first.lines[5]).toContain('先吃点东西 再回家');
    expect(first.lines[6]).toMatch(/结束.*eat.*失败.*interrupted.*died/u);
    expect(first.lines[7]).toMatch(/00:00:00\.000.*死亡.*arrow.*skeleton/u);
    expect(second.doing).toBeNull();
    expect(second.lines).toHaveLength(1);
  });

  it('renders one line per entry and identifies deaths that have no matching timeline', () => {
    const deaths = [...collectDeathEvidence(entries), { cause: 'fall', day: 3 }];
    const text = renderDeathsMarkdown([{ name: 'r24-seed33', deaths }]);
    expect(text.match(/^## r24-seed33/gmu)).toHaveLength(3);
    expect(text.match(/^ {4}\d\d:\d\d:\d\d\.\d\d\d/gmu)).toHaveLength(9);
    expect(text).toContain('找不到这次死亡对应的时间线');
    expect(text).not.toContain('窗外的旧记录');
    expect(renderDeathsMarkdown([{ name: '7-1', deaths: [] }])).toContain('没有记录到死亡');
  });
});
