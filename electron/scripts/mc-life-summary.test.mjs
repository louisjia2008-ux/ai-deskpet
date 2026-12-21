// @vitest-environment node
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { checkAcceptance, compareTotals, production, writeSummary } from './mc-life-summary.mjs';
import { parseThresholds } from './mc-life-thresholds.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/mc-life-summary/', import.meta.url));
const roots = [];
async function tempDir() {
  const path = await mkdtemp(join(tmpdir(), 'mc-life-summary-'));
  roots.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

test('summarizes the selected old round, including the activity at death and observed furniture', async () => {
  const runsDir = await tempDir();
  const outDir = join(runsDir, 'reports');
  await cp(fixtures, runsDir, { recursive: true });
  await mkdir(join(runsDir, 'r23-seed22'));
  const result = await writeSummary({ runsDir, outDir, prefix: 'r24-seed', label: '第 24 轮' });
  expect(result.runs).toHaveLength(2);
  expect(result.runs[0]).toMatchObject({ name: 'r24-seed22', seed: '22', repeat: 1, status: 'ok',
    bed: false, furnace: false, hut: false, topFailures: [], finishedDay: 4 });
  expect(result.runs[1]).toMatchObject({ seed: '33', bed: true, nights: 2, hut: true, furnace: true, chest: true, meals: 4, trees: 5,
    deaths: [{ day: 1, cause: 'arrow', attacker: 'minecraft:skeleton', doing: '去砍树' }],
    topFailures: [{ reason: 'interrupted:cancelled', count: 4 }, { reason: 'target:no_animals_nearby', count: 3 }] });
  expect(result.runs[1].deaths[0]).not.toHaveProperty('lines');
  expect(result.totals).toMatchObject({ runs: 2, runsWithDeath: 1, totalDeaths: 1, deathsByCause: { arrow: 1 },
    meanNights: 1, bedShare: 0.5, furnaceShare: 0.5, meanIdle: 0.375, totalModelCalls: 0, failedRuns: 0 });
  expect(JSON.parse(await readFile(join(outDir, 'summary.json'), 'utf8'))).toEqual(result);
  expect(await readFile(join(outDir, 'summary.md'), 'utf8')).toContain('骷髅');
  expect(await readFile(join(outDir, 'deaths.md'), 'utf8')).toContain('00:00:06');
});

test('includes timed-out, early-ending, and missing runs; unknown measurements stay unknown', async () => {
  const runsDir = await tempDir();
  const interrupted = join(runsDir, '33-1');
  await mkdir(interrupted);
  await cp(join(fixtures, 'r24-seed33', 'timeline.jsonl'), join(interrupted, 'timeline.jsonl'));
  await writeFile(join(interrupted, 'run-status.json'), JSON.stringify({ seed: '33', repeat: 1, status: 'timed-out', reason: '到达时限' }));
  const early = join(runsDir, '22-2');
  await mkdir(early);
  const partial = JSON.parse(await readFile(join(fixtures, 'r24-seed22', 'report.json'), 'utf8'));
  await writeFile(join(early, 'report.json'), JSON.stringify({ ...partial, home: { bed: null }, ticks: 71999 }));
  await writeFile(join(early, 'run-status.json'), '{"status":"ok"}');
  const result = await writeSummary({ runsDir, runNames: ['33-1', '22-2', '7-1'] });
  expect(result.runs[0]).toMatchObject({ status: 'timed-out', deathCountKnown: false, deaths: [{ cause: 'arrow' }], bed: null, modelCalls: null });
  expect(result.runs[1]).toMatchObject({ status: 'crashed', repeat: 2, bed: false, furnace: null, chest: null, reason: expect.stringContaining('提前结束') });
  expect(result.runs[2]).toMatchObject({ status: 'crashed', seed: '7', reason: expect.stringContaining('缺少结束报告') });
  expect(result.totals).toMatchObject({ failedRuns: 3, unknownDeathCounts: 2, totalDeaths: 1, meanIdle: 0.5, totalModelCalls: null });
  expect(result.acceptance.passed).toBe(false);
});

test('checks the exact rate, failed run count and model-call limit independently', () => {
  const base = { runs: 15, totalDeaths: 1, failedRuns: 0, unknownDeathCounts: 0, totalModelCalls: 0 };
  expect(checkAcceptance(base).passed).toBe(true);
  expect(checkAcceptance({ ...base, runs: 14 }).passed).toBe(false);
  expect(checkAcceptance({ ...base, runs: 30, totalDeaths: 2 }).passed).toBe(true);
  expect(checkAcceptance({ ...base, runs: 2, totalDeaths: 0 }).passed).toBe(true);
  expect(checkAcceptance({ ...base, totalDeaths: 2, failedRuns: 1, totalModelCalls: 2 }).reasons).toHaveLength(3);
  const thresholds = parseThresholds({ 'max-deaths-per-15': '2', 'max-failed-runs': '1', 'max-model-calls': '2' });
  expect(checkAcceptance({ ...base, totalDeaths: 2, failedRuns: 1, totalModelCalls: 2 }, thresholds).passed).toBe(true);
  expect(checkAcceptance({ ...base, runs: 0, totalDeaths: 0 }).passed).toBe(false);
  expect(checkAcceptance({ ...base, totalModelCalls: null }).passed).toBe(false);
  expect(() => parseThresholds({ 'max-failed-runs': '0.5' })).toThrow();
  expect(() => parseThresholds({ 'max-deaths-per-15': '' })).toThrow();
});

test('compares totals and causes, with the right direction for idle time, homes and counts', async () => {
  const out = await tempDir(), baseline = join(out, 'before');
  const before = await writeSummary({ runsDir: fixtures, outDir: baseline, prefix: 'r24-seed22', label: '第一轮' });
  const after = await writeSummary({ runsDir: fixtures, outDir: out, compare: join(baseline, 'summary.json') });
  expect(after.comparison).toEqual(compareTotals(before.totals, after.totals));
  expect(after.comparison).toEqual(expect.arrayContaining([
    { key: 'runs', title: '运行次数', previous: 1, current: 2, trend: 'changed' },
    { key: 'deathsByCause.arrow', title: '弓箭死亡', previous: 0, current: 1, trend: 'worse' },
    expect.objectContaining({ key: 'meanIdle', trend: 'better' }),
    expect.objectContaining({ key: 'bedShare', trend: 'better' }),
    expect.objectContaining({ key: 'totalModelCalls', trend: 'same' }),
  ]));
  expect(await readFile(join(out, 'summary.md'), 'utf8')).toContain('上次（第一轮）');
});

test('a missing event cannot attach the next death’s timeline to the wrong death', async () => {
  const runsDir = await tempDir(), dir = join(runsDir, '7-1');
  await mkdir(dir);
  const report = JSON.parse(await readFile(join(fixtures, 'r24-seed33', 'report.json'), 'utf8'));
  const early = '2026-12-08T23:55:00.000Z';
  const present = '2026-12-09T00:00:06Z';
  for (const modern of [false, true]) {
    const first = { cause: 'arrow', attacker: 'minecraft:skeleton', day: modern ? 1 : 0 };
    const second = { cause: 'arrow', attacker: 'minecraft:skeleton', day: 1 };
    if (modern) { first.wall = early; second.wall = present; }
    await writeFile(join(dir, 'report.json'), JSON.stringify({ ...report, deaths: [first, second] }));
    await cp(join(fixtures, 'r24-seed33', 'timeline.jsonl'), join(dir, 'timeline.jsonl'));
    const result = await writeSummary({ runsDir });
    expect(result.runs[0].deaths).toMatchObject([{ doing: null }, { doing: '去砍树' }]);
    expect(result.totals.totalDeaths).toBe(2);
    const excerpt = await readFile(join(runsDir, 'deaths.md'), 'utf8');
    expect(excerpt).toContain('找不到这次死亡对应的时间线');
    expect(excerpt.indexOf('找不到这次死亡对应的时间线')).toBeLessThan(excerpt.indexOf('第 2 次死亡'));
  }
});

test('incomplete death counts do not imply a survival improvement', () => {
  const before = { totalDeaths: 2, runsWithDeath: 2, deathsByCause: { arrow: 2 }, unknownDeathCounts: 0 };
  const after = { totalDeaths: 0, runsWithDeath: 0, deathsByCause: {}, unknownDeathCounts: 2 };
  const rows = compareTotals(before, after);
  expect(rows.filter(row => ['totalDeaths', 'runsWithDeath', 'deathsByCause.arrow'].includes(row.key)).map(row => row.trend))
    .toEqual(['unknown', 'unknown', 'unknown']);
});

test('a legacy timeline sample just before the day changed still describes the same death', async () => {
  const runsDir = await tempDir(), dir = join(runsDir, 'r24-seed33');
  await cp(join(fixtures, 'r24-seed33'), dir, { recursive: true });
  const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
  report.deaths[0].day = 2;
  await writeFile(join(dir, 'report.json'), JSON.stringify(report));
  const result = await writeSummary({ runsDir });
  expect(result.totals.totalDeaths).toBe(1);
  expect(result.runs[0].deaths[0]).toMatchObject({ day: 2, doing: '去砍树' });
});

test('distinguishes completed harvests and baking from attempts and end inventory', () => {
  const done = (skill, facts, ok = true) => ({ event: { type: 'done', skill, outcome: { ok, facts } } });
  const entries = [{ initial: {} }, done('farm', { harvested: 4, sown: 5 }), done('farm', { harvested: 9 }, false),
    { end: {} }, { initial: {} }, done('craft', { item: 'minecraft:bread', made: 3 }), done('craft', { item: 'minecraft:chest', made: 1 }), { end: {} }];
  expect(production(entries, { end: { inventory: { 'minecraft:bread': 1 }, food: 18 } }))
    .toMatchObject({ planted: 5, harvested: 4, baked: 3, bread: 1, ingots: 0, food: 18 });
  expect(production([], {})).toMatchObject({ planted: null, baked: null, bread: null });
});

test('reports harvest visits and items, separates real smelter iron from trial stone, and spans restarts', () => {
  const done = (skill, facts, ok = true) => ({ event: { type: 'done', skill, outcome: { ok, facts } } });
  const initial = { tick: 123, worldId: 'w', giftCount: 0 };
  const end = { tick: 535, worldId: 'w', giftCount: 0 };
  const ore = { kind: 'smelter', product: 'minecraft:iron_ingot', collected: 3 };
  const entries = [{ initial }, done('farm', { harvested: 0, sown: 1 }), done('farm', { harvested: 4, sown: 5 }),
    done('eat', { eaten: 3 }), done('station_run', { ...ore, product: 'minecraft:stone', collected: 1 }),
    done('smelt', { made: 5 }), done('station_run', ore, false), { end: { ...end, tick: 300 } },
    { initial: { ...initial, tick: 310 } }, done('prospect_iron', { raw: 3, returned: true }), done('station_run', ore),
    done('station_run', { kind: 'collector', product: 'minecraft:cobblestone', collected: 2 }), { end }];
  expect(production(entries, { initial, end })).toMatchObject({ observedTicks: 402, harvestVisits: 1, harvested: 4,
    meals: 1, itemsEaten: 3, smelterIron: 3, collectorItems: 2, mineReturns: 1, mineRaw: 3, assistance: 0 });
  expect(production(entries.slice(0, -1), { initial, end })).toMatchObject({ observedTicks: null, harvested: null,
    meals: null, smelterIron: null, assistance: null });
});

test('distinguishes a quiet or interrupted life from an unassisted settled trial and rejects outside supplies', async () => {
  const dir = await tempDir();
  const initial = { worldId: 'one', inventory: {}, tick: 4, giftCount: 0 };
  const home = { builtAt: 'x', origin: [2, 1, 0], bed: [1, 2, 3], furnace: [1, 2, 1], chest: [0, 1, 2] };
  const end = { worldId: 'one', tick: 288005, giftCount: 0, health: 20, food: 16, home, inventory: { 'minecraft:bread': 2 } };
  for (const [i, name] of ['active-1', 'assisted-1', 'quiet-1', 'critical-1', 'camp-1'].entries()) {
    const finish = { ...end, giftCount: i === 1 ? 1 : 0, health: i === 3 ? 1 : 20 };
    if (name === 'camp-1') finish.home = { ...home, campBed: true };
    const report = { initial, end: finish, ticks: finish.tick, days: 12, finishedDay: 18, modelCalls: 0, deaths: [], home: finish.home };
    const done = (skill, facts) => ({ event: { type: 'done', skill, outcome: { ok: true, progress: true, facts } } });
    const entries = [{ initial }, ...(i === 1 ? [{ event: { type: 'world', event: { type: 'god_action', operation: 'give' } } }] : []),
      ...(i === 2 ? [] : [done('craft', { item: 'minecraft:white_bed', made: 1 }),
        done('build_hut', { origin: home.origin, bed: home.bed, hasBed: true, holes: 0, placed: 58 }),
        done('sleep', { bed: home.bed }), done('eat', { eaten: 1, consumed: { 'minecraft:apple': 1 } }),
        done('eat', { eaten: 2, consumed: { 'minecraft:bread': 2 } }), done('farm', { sown: 4, harvested: 3 }),
        done('craft', { item: 'minecraft:bread', made: 1 })]), { end: finish }];
    const target = join(dir, name);
    await mkdir(target);
    await writeFile(join(target, 'report.json'), JSON.stringify(report));
    await writeFile(join(target, 'timeline.jsonl'), entries.map(o => JSON.stringify(o)).join('\n'));
  }
  const result = await writeSummary({ runsDir: dir });
  expect(result.acceptance.passed).toBe(false);
  expect(result.totals).toMatchObject({ assistedRuns: 1, sustainedRuns: 1 });
  expect(result.runs.find(r => r.name === 'quiet-1').sustained.passed).toBe(false);
  expect(result.runs.find(r => r.name === 'critical-1').sustained.passed).toBe(false);
  expect(result.runs.find(r => r.name === 'camp-1')).toMatchObject({ bed: false, sustained: { passed: false } });
  expect(result.totals.bedShare).toBe(0.8);
  expect(result.runs.find(r => r.name === 'active-1').sustained.passed).toBe(true);
  const summary = await readFile(join(dir, 'summary.md'), 'utf8');
  expect(summary).toContain('自动炉取铁');
  expect(summary).toContain('apple × 1、bread × 2');
  expect(summary).toContain('同色羊毛峰值');
});

test('keeps repeated food production after a real restart separate from one-time settlement', async () => {
  const dir = await tempDir();
  const home = { builtAt: 'x', origin: [2, 1, 0], bed: [1, 2, 3] };
  const initial = { worldId: 'w', inventory: {}, tick: 4, giftCount: 0 };
  const saved = { ...initial, tick: 432020, home, inventory: { 'minecraft:bread': 5 }, edible: 5, food: 17 };
  const end = { ...saved, tick: 864100, health: 20, farm: { growing: 10 } };
  const done = (skill, facts) => ({ event: { type: 'done', skill, outcome: { ok: true, progress: true, facts } } });
  const till = done('farm', { sown: 4, harvested: 6 });
  const bake = done('craft', { item: 'minecraft:bread', made: 2 });
  const eat = done('eat', { eaten: 1, consumed: { 'minecraft:bread': 1 } });
  const state = { tick: 443000, edible: 4, food: 17 };
  for (const name of ['settled-1', 'coast-1', 'backwards-1', 'hungry-1', 'unknown-1', 'dying-1', 'short-1', 'noField-1', 'sparse-1']) {
    const finish = name === 'noField-1' ? { ...end, farm: { growing: 0 } } : end;
    const report = { initial, end: finish, ticks: finish.tick, days: 36, finishedDay: 48, modelCalls: 0,
      deaths: name === 'dying-1' ? [{ day: 4 }] : [], home };
    const late = name === 'coast-1' ? [eat] : name === 'backwards-1' ? [eat, bake, till] : [till, bake, eat];
    const start = name === 'short-1' ? 850000 : 432101;
    const samples = [];
    for (let tick = start + 18000; tick < finish.tick && name !== 'sparse-1'; tick += 18000)
      samples.push({ state: { ...state, tick } });
    const entries = [{ initial }, done('craft', { item: 'minecraft:blue_bed', made: 1 }),
      done('build_hut', { origin: home.origin, bed: home.bed, hasBed: true, holes: 0, placed: 58 }),
      done('sleep', { bed: home.bed }), till, bake, eat, eat, { end: saved }, { initial: { ...saved, tick: start } },
      { state: name === 'unknown-1' ? { food: 15 } : name === 'hungry-1' ? { ...state, edible: 0, food: 0 } : { ...state, tick: start + 1000 } },
      ...samples, ...late, { end: finish }];
    const target = join(dir, name);
    await mkdir(target);
    await writeFile(join(target, 'report.json'), JSON.stringify(report));
    await writeFile(join(target, 'timeline.jsonl'), entries.map(o => JSON.stringify(o)).join('\n'));
  }
  const { totals, runs } = await writeSummary({ runsDir: dir });
  expect(totals.sustainedRuns).toBe(8);
  expect(totals.renewedRuns).toBe(1);
  const run = name => runs.find(r => r.name === name + '-1').renewal;
  expect(run('settled')).toMatchObject({ confirmed: true, breadMealsAfterBake: 1, critical: 0 });
  expect(run('backwards').breadMealsAfterBake).toBe(0);
  expect(run('unknown').critical).toBeNull();
  expect(run('hungry').critical).toBe(1);
  for (const name of ['coast', 'backwards', 'hungry', 'unknown', 'dying', 'short', 'noField', 'sparse'])
    expect(run(name).confirmed).toBe(false);
  expect(await readFile(join(dir, 'summary.md'), 'utf8')).toContain('重开后持续供粮已核实 1 / 9');
});

test('reports food shortages and continued production after a restart independently of past success', () => {
  const checkpoint = { tick: 24_000, worldId: 'w' };
  const end = { tick: 48_000, worldId: 'w', inventory: { 'minecraft:bread': 3 }, edible: 4, food: 17,
    home: { origin: [1, 64, 2], chest: [3, 65, 5], renovation: { site: [1, 64, 2], stage: 5 } },
    farm: { growing: 6 }, pantry: { at: [3, 65, 5], bread: 8 } };
  const done = (skill, facts) => ({ event: { type: 'done', skill, outcome: { ok: true, progress: true, facts } } });
  const harvest = done('farm', { harvested: 2, sown: 2 });
  const bake = done('craft', { item: 'minecraft:bread', made: 3 });
  const rows = [{ initial: { tick: 3, worldId: 'w' } }, harvest, harvest, bake, { end: checkpoint },
    { initial: { ...checkpoint, tick: 24_010 } },
    { state: { tick: 24_030, food: 11, edible: 0 } }, { state: { tick: 25_000, food: 4, edible: 1 } },
    { state: { tick: 26_120, food: 0, edible: 0 } }, { state: { tick: 26_140, food: 18, edible: 1 } },
    harvest, bake, done('eat', { eaten: 1, consumed: { 'minecraft:bread': 1 } }), { end }];
  expect(production(rows, { end }).continuity).toEqual({
    stage: 5, growing: 6, edible: 4, storedBread: 8, sampledEmpty: 2, sampledCritical: 1, observations: 4,
    afterRestart: { observedTicks: 23_990, harvests: 1, planted: 2, baked: 3, meals: 1 },
  });
  expect(production(rows.slice(0, -1), { end }).continuity).toBeNull();
  const other = { ...end, home: { origin: [2, 64, 2], chest: [5, 65, 1], renovation: end.home.renovation } };
  expect(production([{ initial: checkpoint }, { state: { food: 0 } }, { end: other }], { end: other }).continuity)
    .toMatchObject({ afterRestart: null, stage: null, storedBread: null, sampledEmpty: null, sampledCritical: null });
});

test('separates food consumed, observed supplies and single-target wool searches over a restart', () => {
  const search = (...animals) => ({ do: 'hunt', args: { animals } });
  const eat = (consumed, eaten = 1) => ({ event: { type: 'done', skill: 'eat', outcome: { ok: true, progress: true, facts: { eaten, consumed } } } });
  const entries = [{ initial: { tick: 4, worldId: 'w', inventory: {}, food: 20 } },
    search('minecraft:cow', 'minecraft:sheep'), search('minecraft:sheep'), search('minecraft:spider'),
    { state: { inventory: { 'minecraft:white_wool': 2, 'minecraft:black_wool': 1, 'minecraft:string': 3 }, food: 0 } },
    eat({ 'minecraft:bread': 2 }, 2), eat({ 'minecraft:apple': 2 }), { end: { tick: 40, worldId: 'w' } },
    { initial: { tick: 48, worldId: 'w' } }, search('minecraft:sheep'), eat({ 'minecraft:bread': 1 }),
    { end: { tick: 84, worldId: 'w', inventory: { 'minecraft:string': 2 }, food: 15 } }];
  expect(production(entries, {})).toMatchObject({ verifiedMeals: 2, supplies: {
    consumed: { 'minecraft:bread': 3 }, minSampledFood: 0, peakSameWool: 2, peakString: 3, sheepSearches: 2, spiderSearches: 1,
  } });
  expect(production(entries.slice(0, -1), {}).supplies).toBeNull();
  expect(production([{ initial: {} }, eat(undefined), { end: {} }], {}).supplies).toEqual({
    consumed: null, minSampledFood: null, peakSameWool: null, peakString: null, sheepSearches: null, spiderSearches: null,
  });
  expect(production([{ initial: {} }, search('minecraft:sheep'), { do: 'hunt' }, { end: {} }], {}).supplies)
    .toMatchObject({ sheepSearches: null, spiderSearches: null });
  expect(production([{ initial: { inventory: {} } }, { do: 'farm' }, { end: {} }], {}).supplies)
    .toMatchObject({ consumed: {}, peakSameWool: 0, peakString: 0, sheepSearches: 0, spiderSearches: 0 });
});

test('checks the actual bed at the final home across restart and rejects waits, planned furniture and old meal attempts', () => {
  const home = { origin: [2, 1, 0], bed: [1, 2, 3] };
  const initial = { worldId: 'w', tick: 5 };
  const end = { ...initial, tick: 55, home };
  const done = (skill, facts, extra = {}) => ({ event: { type: 'done', skill, outcome: { ok: true, progress: true, facts, ...extra } } });
  const hut = { ...home, hasBed: false, holes: 1, placed: 56 };
  const start = [{ initial }, done('craft', { item: 'minecraft:white_bed', made: 1 }), done('build_hut', hut),
    done('eat', { eaten: 1, consumed: {} }), done('eat', { eaten: 3, consumed: { 'minecraft:bread': 1 } }),
    done('sleep', { bed: home.bed }, { wait: { reason: 'not_night' } }), done('sleep', { bed: home.bed }, { progress: false }),
    done('build_hut', { ...hut, origin: [9, 1, 0], hasBed: true, holes: 0 }), { end }];
  expect(production(start, { end })).toMatchObject({ slept: 0, verifiedMeals: 0, meals: 2,
    homeEvidence: { builtHere: true, lastHoles: 1, craftedBeds: 1, installed: false, sleptHere: 0 } });
  expect(production([{ initial }, done('eat', { eaten: 1 }), { end }], { end }).verifiedMeals).toBeNull();
  const resumed = [...start, { initial: end }, done('build_hut', { ...hut, hasBed: true, holes: 0, placed: 1 }),
    done('sleep', { bed: [9, 0, 0] }), done('sleep', { bed: home.bed }),
    done('eat', { eaten: 2, consumed: { 'minecraft:bread': 1, 'minecraft:apple': 1 } }), { end: { ...end, tick: 80 } }];
  expect(production(resumed, { end })).toMatchObject({ verifiedMeals: 1, slept: 2,
    homeEvidence: { builtHere: true, lastHoles: 0, craftedBeds: 1, installed: true, sleptHere: 1 } });
  expect(production(resumed, { end: { ...end, home: { ...home, campBed: true } } }).homeEvidence.installed).toBe(false);
  expect(production(resumed.slice(0, -1), { end })).toMatchObject({ homeEvidence: null, verifiedMeals: null });
});
