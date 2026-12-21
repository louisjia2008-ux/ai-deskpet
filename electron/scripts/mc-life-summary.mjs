import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { collectDeathEvidence, renderDeathsMarkdown } from './mc-life-deaths.mjs';
import { development, developmentTable, developmentTotals } from './mc-life-development.mjs';
import { defaultThresholds, parseThresholds, thresholdOptions } from './mc-life-thresholds.mjs';

const finite = value => Number.isFinite(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const statusText = { ok: '完成', 'timed-out': '超时', crashed: '异常结束' };
const batchName = /^(.+)-(\d+)$/u;
const legacyName = /^r\d+-seed(.+)$/u;

async function optionalText(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function parseRecord(text, file, problems) {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // A server or harness stopped during a write can leave a partial file.
  }
  problems.push(`${file} 无法读取`);
  return null;
}

async function discover(runsDir, prefix) {
  const names = [];
  for (const dir of await readdir(runsDir, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('.') || !dir.name.startsWith(prefix)) continue;
    if (legacyName.test(dir.name) || /^-?\d+-\d+$/u.test(dir.name)) {
      names.push(dir.name);
      continue;
    }
    const files = await readdir(join(runsDir, dir.name));
    if (['run-status.json', 'report.json', 'timeline.jsonl'].some(file => files.includes(file))) names.push(dir.name);
  }
  return names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function topFailures(skills) {
  if (!skills) return null;
  const counts = new Map();
  for (const skill of Object.values(skills)) {
    for (const [reason, n] of Object.entries(skill?.reasons ?? {})) {
      if (count(n) > 0) counts.set(reason, (counts.get(reason) ?? 0) + n);
    }
  }
  return Array.from(counts, ([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'en')).slice(0, 3);
}

function combineDeaths(recorded, evidence) {
  const deaths = [];
  let cursor = 0;
  const sameCause = (a, b) => ['cause', 'attacker'].every(key => a[key] == null || b[key] == null || a[key] === b[key]);
  // Old reports sampled the day each second; timeline state appeared only every 15 seconds.
  // Allow that day lag only when the entire sequence matches one to one in order.
  const aligned = recorded.length === evidence.length && recorded.every((death, i) => {
    const event = evidence[i];
    if (death.wall) return death.wall === event.wall;
    return sameCause(death, event) && (death.day == null || event.day == null || death.day === event.day || death.day === event.day + 1);
  });
  for (const [n, death] of recorded.entries()) {
    const index = aligned ? n : evidence.findIndex((event, i) => {
      if (i < cursor) return false;
      if (death.wall) return death.wall === event.wall;
      return sameCause(death, event) && (death.day == null || event.day == null || death.day === event.day);
    });
    const event = evidence[index] ?? {};
    if (index >= 0) {
      deaths.push(...evidence.slice(cursor, index));
      cursor = index + 1;
    }
    deaths.push({
      ...event, ...death,
      wall: death.wall ?? event.wall ?? null, cause: death.cause ?? event.cause ?? null,
      attacker: death.attacker ?? event.attacker ?? null, day: death.day ?? event.day ?? null,
      doing: death.doing ?? death.activity ?? event.doing ?? null,
    });
  }
  return deaths.concat(evidence.slice(cursor));
}

// Timelines are appended across restarts. The pause between sessions is
// outside the observation window. An unfinished last session is not a zero.
function observationWindow(entries) {
  let start, worldId, previous, ticks = 0, clock = true, segments = 0;
  for (const entry of entries) {
    if (entry.initial) {
      if (start || entry.end) return null;
      start = entry.initial;
      worldId ??= start.worldId;
      if (start.worldId !== worldId || start.tick < previous) return null;
    } else if (entry.end) {
      if (!start || entry.end.worldId !== worldId) return null;
      if (count(start.tick) === null || count(entry.end.tick) === null) clock = false;
      else if (entry.end.tick < start.tick) return null;
      else ticks += entry.end.tick - start.tick;
      previous = entry.end.tick;
      segments++;
      start = undefined;
    } else if (!start && entry.event?.type === 'done') return null;
  }
  return !start && segments ? { ticks: clock ? ticks : null, segments } : null;
}

const isPoint = pos => Array.isArray(pos) && pos.length === 3 && pos.every(Number.isSafeInteger);
const samePoint = (a, b) => isPoint(a) && isPoint(b) && a.every((n, i) => n === b[i]);

// A BuildHut result includes planned furniture coordinates even in an empty room. Match the actual
// furnishing flag and a later wake-up to the same home. A wait until dusk never means she slept.
function homeEvidence(events, home) {
  let builtHere = false, lastHoles = null, craftedBeds = 0, installed = false, sleptHere = 0;
  for (const { skill, outcome } of events) {
    const facts = outcome.facts ?? {};
    if (skill === 'craft' && outcome.progress && /^minecraft:[a-z_]+_bed$/u.test(facts.item) && count(facts.made) > 0)
      craftedBeds += facts.made;
    if (skill === 'build_hut' && samePoint(facts.origin, home?.origin)) {
      if (outcome.progress && count(facts.placed) > 0) builtHere = true;
      lastHoles = count(facts.holes);
      installed = craftedBeds > 0 && facts.hasBed === true && samePoint(facts.bed, home?.bed) && !home.campBed;
    }
    if (installed && skill === 'sleep' && outcome.progress && samePoint(facts.bed, home.bed)) sleptHere++;
  }
  return { builtHere, lastHoles, craftedBeds, installed, sleptHere };
}

// Older servers counted item-use attempts. Preserve that number for comparison, and separately
// require vanilla consumption evidence before claiming a verified meal.
function verifiedMeal(facts) {
  const items = Object.entries(facts?.consumed ?? {});
  return count(facts?.eaten) > 0 && items.every(([id, n]) => /^minecraft:[a-z0-9_]+$/u.test(id) && count(n) > 0)
    && items.reduce((n, [, value]) => n + value, 0) === facts.eaten;
}

// A mixed hunt is for food, even when sheep are on the list. Inventory snapshots
// can miss a short-lived stack. Keep these diagnostics out of the acceptance gates.
function supplyEvidence(entries, verified) {
  let minSampledFood = null, peakSameWool = null, peakString = null;
  let hasActions = false, knownTargets = true, sheep = 0, spider = 0;
  for (const entry of entries) {
    if (entry.do) hasActions = true;
    if (entry.do === 'hunt') {
      const animals = entry.args?.animals;
      if (!Array.isArray(animals) || !animals.length || animals.some(id => typeof id !== 'string')) knownTargets = false;
      else if (animals.length === 1 && animals[0] === 'minecraft:sheep') sheep++;
      else if (animals.length === 1 && animals[0] === 'minecraft:spider') spider++;
    }
    const sample = entry.state ?? entry.initial ?? entry.end;
    if (count(sample?.food) !== null && sample.food <= 20) minSampledFood = Math.min(minSampledFood ?? 20, sample.food);
    const inv = sample?.inventory;
    if (!inv || typeof inv !== 'object' || Array.isArray(inv) || Object.values(inv).some(n => count(n) === null)) continue;
    peakString = Math.max(peakString ?? 0, inv['minecraft:string'] ?? 0);
    peakSameWool ??= 0;
    for (const [item, n] of Object.entries(inv)) {
      if (/^minecraft:[a-z_]+_wool$/u.test(item)) peakSameWool = Math.max(peakSameWool, n);
    }
  }
  const consumed = {};
  for (const meal of verified ?? []) {
    for (const [item, n] of Object.entries(meal.outcome.facts.consumed)) consumed[item] = (consumed[item] ?? 0) + n;
  }
  return {
    minSampledFood, peakSameWool, peakString, consumed: verified ? consumed : null,
    sheepSearches: hasActions && knownTargets ? sheep : null,
    spiderSearches: hasActions && knownTargets ? spider : null,
  };
}

// An early harvest and a full stomach on the last tick can both hide a
// lengthy shortage. Keep the measurements separate from the established gate.
function shortageSamples(entries, interval) {
  const samples = entries.filter(e => e.state).map(e => e.state);
  const measured = samples.length > 0 && samples.every(s => count(s.edible) !== null && count(s.food) !== null && s.food <= 20);
  const empty = measured ? samples.filter(s => s.edible === 0) : null;
  const ticks = interval ? [interval.from, ...samples.map(s => s.tick), interval.to] : [];
  const covered = ticks.every((t, i) => count(t) !== null && (!i || t >= ticks[i - 1] && t - ticks[i - 1] <= 24_000));
  return { observations: samples.length, sampledEmpty: empty?.length ?? null,
    sampledCritical: covered ? empty?.filter(s => s.food <= 6).length ?? null : null };
}

function continuityEvidence(entries, report, window) {
  const end = report?.end;
  const home = end?.home, project = home?.renovation;
  const stage = project ? samePoint(project.site, home.origin) ? count(project.stage) : null : home?.builtAt ? 1 : null;
  const storedBread = samePoint(home?.chest, end?.pantry?.at) ? count(end.pantry.bread) : null;
  let afterRestart = null;
  if (window.segments > 1) {
    // Only one final, complete session. Never count the pre-restart work twice.
    const tail = entries.slice(entries.findLastIndex(e => e.initial));
    const p = production(tail, report);
    afterRestart = { observedTicks: p.observedTicks, harvests: p.harvestVisits, planted: p.planted, baked: p.baked, meals: p.verifiedMeals };
  }
  return { stage, growing: count(end?.farm?.growing), edible: count(end?.edible), storedBread,
    ...shortageSamples(entries), afterRestart };
}

/** Count completed work only. Missing evidence is distinct from a recorded zero. */
export function production(entries, report) {
  const window = observationWindow(entries);
  const events = entries.map(entry => entry.event).filter(event => event?.type === 'done' && event.outcome?.ok && !event.outcome.wait);
  const countEvents = (skill, match = () => true) => window
    ? events.filter(event => event.skill === skill && match(event.outcome.facts)).length : null;
  const gifts = entries.filter(({ event }) => event?.type === 'world' && event.event?.type === 'god_action'
    && ['give', 'feed', 'heal'].includes(event.event.operation)).length;
  const remembered = count(report?.end?.giftCount);
  const visibleAid = Math.max(gifts, remembered ?? 0, count(report?.initial?.giftCount) ?? 0);
  const sum = (skill, key, match = () => true) => {
    if (!window) return null;
    let total = 0;
    for (const event of events) {
      if (event.skill !== skill || !match(event.outcome.facts)) continue;
      const n = count(event.outcome.facts?.[key]);
      if (n === null) return null;
      total += n;
    }
    return total;
  };
  const inv = report?.end?.inventory;
  const meals = events.filter(e => e.skill === 'eat' && e.outcome.facts?.eaten > 0);
  const verified = window && meals.every(e => e.outcome.facts?.consumed != null)
    ? meals.filter(e => e.outcome.progress && verifiedMeal(e.outcome.facts)) : null;
  return {
    // A positive count is sufficient to exclude this world even on a partial timeline.
    assistance: visibleAid || (window && remembered === 0 ? 0 : null),
    observedTicks: window?.ticks ?? null, segments: window?.segments ?? null,
    continuity: window ? continuityEvidence(entries, report, window) : null,
    harvestVisits: countEvents('farm', facts => facts?.harvested > 0),
    meals: countEvents('eat', facts => facts?.eaten > 0), itemsEaten: sum('eat', 'eaten'),
    verifiedMeals: verified?.length ?? null,
    supplies: window ? supplyEvidence(entries, verified) : null,
    homeEvidence: window ? homeEvidence(events, report?.end?.home) : null,
    slept: window ? events.filter(e => e.skill === 'sleep' && e.outcome.progress && isPoint(e.outcome.facts?.bed)).length : null,
    mineRaw: sum('prospect_iron', 'raw'),
    mineReturns: countEvents('prospect_iron', facts => facts?.returned === true),
    smelterIron: sum('station_run', 'collected', f => f?.kind === 'smelter' && f.product === 'minecraft:iron_ingot'),
    collectorItems: sum('station_run', 'collected', f => f?.kind === 'collector'),
    ticks: count(report?.ticks), planted: sum('farm', 'sown'), harvested: sum('farm', 'harvested'),
    baked: sum('craft', 'made', facts => facts?.item === 'minecraft:bread'),
    bread: inv ? count(inv['minecraft:bread'] ?? 0) : null, ingots: inv ? count(inv['minecraft:iron_ingot'] ?? 0) : null,
    food: count(report?.end?.food), health: finite(report?.end?.health),
  };
}

// Keep the established death gate comparable while reporting a more
// demanding, independently inspectable survival result for each fresh seed.
function sustained(run, report) {
  const reasons = [];
  const p = run.production;
  const first = report?.initial;
  if (run.status !== 'ok' || !run.deathCountKnown || run.deaths.length) reasons.push('未完整存活');
  if (!first?.worldId || first.worldId !== report?.end?.worldId || count(first.tick) === null
      || first.tick > 1200 || !first.inventory || Object.keys(first.inventory).length) reasons.push('缺少空包开局记录');
  if (p.ticks < 288000 || p.observedTicks < 286800) reasons.push('观察不足 12 日');
  if (p.assistance !== 0) reasons.push(p.assistance ? '受到援助' : '援助记录未知');
  if (run.modelCalls !== 0) reasons.push('未确认零模型调用');
  const house = p.homeEvidence;
  if (!run.hut || report?.end?.home?.repair || !house?.builtHere || house.lastHoles !== 0) reasons.push('未确认自建小屋墙顶完整');
  if (!run.bed || !house?.installed || !house.sleptHere) reasons.push('缺少做床、安床或在家入睡记录');
  if (p.verifiedMeals === null) reasons.push('缺少食物消耗记录');
  else if (p.verifiedMeals < 2) reasons.push('服务器确认进食不足两次');
  if (!p.planted || !p.harvested || !p.baked) reasons.push('种粮到面包未跑通');
  if (p.health < 12 || p.food < 10) reasons.push('结束时生命或饱食不足');
  return { passed: !reasons.length, reasons };
}

// Only count a later bread meal if the last session itself contains a
// successful harvest and a subsequent bake. This is a sequence of events,
// not a claim about the provenance of a particular loaf in a mixed stack.
function renewalEvidence(entries, report, p, settled) {
  const tail = p.continuity?.afterRestart;
  const rows = tail ? entries.slice(entries.findLastIndex(e => e.initial)) : [];
  const start = rows[0]?.initial, end = rows.at(-1)?.end;
  const linked = tail && start?.worldId && start.worldId === report?.initial?.worldId
    && end?.worldId === report?.end?.worldId && end?.tick === report?.end?.tick;
  const critical = linked ? shortageSamples(rows, { from: start.tick, to: end.tick }).sampledCritical : null;
  let harvest = false, baked = false, breadMealsAfterBake = linked && tail.meals !== null ? 0 : null;
  for (const { event } of rows) {
    if (event?.type !== 'done' || !event.outcome?.ok || event.outcome.wait || !event.outcome.progress) continue;
    const facts = event.outcome.facts;
    if (event.skill === 'farm' && count(facts?.harvested) > 0) harvest = true;
    if (event.skill === 'craft' && harvest && facts?.item === 'minecraft:bread' && count(facts.made) > 0) baked = true;
    if (event.skill === 'eat' && baked && breadMealsAfterBake !== null && verifiedMeal(facts)
        && facts.consumed['minecraft:bread'] > 0) breadMealsAfterBake++;
  }
  const reasons = [];
  if (!settled.passed) reasons.push('持续生活未通过');
  if (!linked || !(tail.observedTicks >= 286800)) reasons.push('重开后同一存档观测不足 12 日');
  if (linked) {
    if (critical !== 0) reasons.push(critical === null ? '缺少重开后饥饿采样' : '重开后出现危急缺粮');
    if (!(tail.planted > 0) || !(p.harvestVisits >= 2)) reasons.push('缺少复种或多次收割');
    if (!breadMealsAfterBake) reasons.push('缺少重开后依次收割、做面包、吃面包的记录');
    const { growing, edible, storedBread } = p.continuity;
    if (!growing || !(edible > 0 || storedBread > 0)) reasons.push('尚未确认在田作物与余粮');
  }
  return { confirmed: !reasons.length, breadMealsAfterBake, critical, reasons };
}

async function readRun(runsDir, name) {
  const dir = join(runsDir, name);
  const [statusText, reportText, timeline] = await Promise.all(
    ['run-status.json', 'report.json', 'timeline.jsonl'].map(file => optionalText(join(dir, file))),
  );
  const problems = [];
  const marker = parseRecord(statusText, 'run-status.json', problems);
  const report = parseRecord(reportText, 'report.json', problems);
  // Optional evidence must never change the established acceptance test.
  const evidence = async path => parseRecord(await optionalText(join(dir, path)), path, []);
  const before = report?.restart ? await evidence('before-restart.json') : null;
  const id = report?.end?.worldId;
  const memory = typeof id === 'string' && /^[a-f0-9-]{36}$/iu.test(id) ? await evidence(`memory/${id}.json`) : null;
  const entries = [];
  for (const [i, line] of (timeline ?? '').split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    const entry = parseRecord(line, `时间线第 ${i + 1} 行`, problems);
    if (entry) entries.push(entry);
  }
  if (marker && !['ok', 'timed-out', 'crashed'].includes(marker.status)) problems.push('运行状态无法识别');
  if (reportText === null) problems.push('缺少结束报告');
  const recorded = Array.isArray(report?.deaths) ? report.deaths.filter(d => d && typeof d === 'object' && !Array.isArray(d)) : [];
  const deathCountKnown = recorded.length === report?.deaths?.length && Array.isArray(report?.deaths);
  if (report) {
    if (!deathCountKnown) problems.push('死亡记录不完整');
    if (count(report.finishedDay) === null || count(report.ticks) === null || !Number.isFinite(report.days) || report.days <= 0) {
      problems.push('缺少结束时间或目标天数');
    } else if (report.ticks < report.days * 24_000) {
      problems.push('提前结束，未达到目标天数');
    }
  }
  let status = problems.length ? 'crashed' : 'ok';
  if (marker?.status === 'timed-out' || marker?.status === 'crashed') status = marker.status;
  const reason = [marker?.reason, ...problems].filter(Boolean).join('；') || null;
  const legacy = name.match(legacyName), batch = legacy ? null : name.match(batchName);
  const seed = String(marker?.seed ?? report?.seed ?? legacy?.[1] ?? batch?.[1] ?? name);
  const deaths = combineDeaths(recorded, collectDeathEvidence(entries));
  const { stats, home } = report ?? {};
  const hasAtHome = key => home && Object.hasOwn(home, key) ? Boolean(home[key]) : null;
  let hut = hasAtHome('builtAt');
  if (count(stats?.built) !== null) hut = stats.built > 0 || hut === true;
  const run = {
    name, seed, repeat: marker?.repeat ?? (batch ? Number(batch[2]) : 1), status, reason,
    production: production(entries, report), development: development(entries, report, before, memory),
    deaths, deathCountKnown, finishedDay: count(report?.finishedDay),
    bed: home?.campBed === true || report?.end?.home?.campBed === true ? false : hasAtHome('bed'),
    nights: count(stats?.nights), hut,
    furnace: hasAtHome('furnace'), chest: hasAtHome('chest'),
    meals: count(stats?.meals), trees: count(stats?.trees), idleShare: finite(report?.idleShare),
    modelCalls: count(report?.modelCalls), topFailures: topFailures(report?.skills),
  };
  const settled = sustained(run, report);
  return { ...run, sustained: settled, renewal: renewalEvidence(entries, report, run.production, settled) };
}

function average(runs, key) {
  const samples = runs.map(run => run[key]).filter(value => value != null);
  return samples.length ? samples.reduce((sum, n) => sum + Number(n), 0) / samples.length : null;
}

export function getTotals(runs) {
  const deaths = runs.flatMap(run => run.deaths);
  const causes = new Map();
  for (const death of deaths) {
    const cause = death.cause || 'unknown';
    causes.set(cause, (causes.get(cause) ?? 0) + 1);
  }
  return {
    development: developmentTotals(runs),
    assistedRuns: runs.filter(run => run.production?.assistance > 0).length,
    unknownAssistance: runs.filter(run => run.production?.assistance == null).length,
    sustainedRuns: runs.filter(run => run.sustained?.passed).length,
    renewedRuns: runs.filter(run => run.renewal?.confirmed).length,
    runs: runs.length, failedRuns: runs.filter(run => run.status !== 'ok').length,
    runsWithDeath: runs.filter(run => run.deaths.length > 0).length, totalDeaths: deaths.length,
    deathsByCause: Object.fromEntries(causes), unknownDeathCounts: runs.filter(run => !run.deathCountKnown).length,
    meanNights: average(runs, 'nights'), bedShare: average(runs, 'bed'), furnaceShare: average(runs, 'furnace'),
    meanIdle: average(runs, 'idleShare'),
    totalModelCalls: runs.length && runs.every(run => run.modelCalls != null)
      ? runs.reduce((sum, run) => sum + run.modelCalls, 0) : null,
  };
}

export function checkAcceptance(totals, limits = {}) {
  const thresholds = { ...defaultThresholds, ...limits };
  const { runs, totalDeaths, failedRuns, unknownDeathCounts, totalModelCalls } = totals;
  const reasons = [];
  if (!runs) reasons.push('没有找到符合条件的记录');
  if (totalDeaths * 15 > thresholds.maxDeathsPer15 * runs) {
    reasons.push(`${runs} 次运行中死亡 ${totalDeaths} 次，超过每 15 次运行最多死亡 ${thresholds.maxDeathsPer15} 次的上限`);
  }
  if (failedRuns > thresholds.maxFailedRuns) reasons.push(`${failedRuns} 次运行超时或异常结束，允许 ${thresholds.maxFailedRuns} 次`);
  if (totals.assistedRuns) reasons.push(`${totals.assistedRuns} 次运行记录了赠送、喂食或治疗`);
  if (unknownDeathCounts) reasons.push(`${unknownDeathCounts} 次运行的最终死亡次数未知`);
  if (totalModelCalls === null && runs) reasons.push('模型调用总数未知');
  if (totalModelCalls > thresholds.maxModelCalls) reasons.push(`模型调用 ${totalModelCalls} 次，允许 ${thresholds.maxModelCalls} 次`);
  return { passed: !reasons.length, reasons, thresholds };
}

const metrics = [
  ['runs', '运行次数', 0], ['failedRuns', '超时或异常结束', -1], ['runsWithDeath', '发生死亡的运行', -1],
  ['totalDeaths', '死亡次数', -1], ['meanNights', '平均睡过的夜晚', 1], ['bedShare', '有床的比例', 1],
  ['furnaceShare', '有熔炉的比例', 1], ['meanIdle', '平均空闲时间占比', -1], ['totalModelCalls', '模型调用总数', -1],
];
const percentage = new Set(['bedShare', 'furnaceShare', 'meanIdle']);
const trends = { better: '变好', worse: '变差', changed: '数量变化', same: '持平', unknown: '未知' };
const causesZh = { arrow: '弓箭', fall: '摔落', drown: '溺水', mob: '生物攻击', unknown: '未知' };
const attackersZh = { 'minecraft:skeleton': '骷髅', 'minecraft:zombie': '僵尸', 'minecraft:creeper': '苦力怕' };
const failuresZh = {
  cancelled: '行动取消', died: '行动中死亡', needs_tool: '缺少工具', cornered: '被困住', low_health: '生命值过低',
  not_on_ground: '没有站稳', nowhere_to_go: '无路可走', stuck_in_pit: '困在坑里', furnace_busy: '熔炉使用中',
  no_animals_nearby: '附近没有动物', no_flat_site: '找不到平地', no_reachable_tree: '走不到树旁',
  no_tree_nearby: '附近没有树', none_nearby: '附近没有目标', too_many_failed_steps: '多次尝试失败',
};

export function compareTotals(previous, current) {
  const rows = [];
  function compare(key, title, before, after, direction, deathMetric) {
    let trend = 'unknown';
    const incomplete = deathMetric && (previous.unknownDeathCounts > 0 || current.unknownDeathCounts > 0);
    if (!incomplete && Number.isFinite(before) && Number.isFinite(after)) {
      if (before === after) trend = 'same';
      else if (direction === 0) trend = 'changed';
      else trend = (after - before) * direction > 0 ? 'better' : 'worse';
    }
    rows.push({ key, title, previous: before ?? null, current: after ?? null, trend });
  }
  for (const [key, title, direction] of metrics) {
    compare(key, title, previous[key], current[key], direction, key === 'totalDeaths' || key === 'runsWithDeath');
  }
  const allCauses = new Set([...Object.keys(previous.deathsByCause ?? {}), ...Object.keys(current.deathsByCause)]);
  for (const cause of allCauses) {
    compare(`deathsByCause.${cause}`, `${causesZh[cause] ?? cause}死亡`,
      previous.deathsByCause?.[cause] ?? 0, current.deathsByCause[cause] ?? 0, -1, true);
  }
  return rows;
}

const cell = value => String(value ?? '未知').replaceAll('|', '\\|').replace(/[\r\n]+/gu, ' ');
const numberText = (key, n) => n == null ? '未知' : percentage.has(key)
  ? `${Number((n * 100).toFixed(1))}%` : String(Number(n.toFixed(2)));
const yesNo = value => value == null ? '未知' : value ? '有' : '无';

function formatSummary({ label, totals, runs, acceptance, comparison, previousLabel }) {
  const { thresholds, reasons, passed } = acceptance;
  const lines = [
    `# 生存回归记录${label ? ` · ${cell(label)}` : ''}`, '',
    `**基础验收 ${passed ? 'PASS（通过）' : 'FAIL（未通过）'}**`, '',
    `每 15 次运行最多死亡 ${thresholds.maxDeathsPer15} 次，按实际次数折算。允许超时或异常结束 ${thresholds.maxFailedRuns} 次，允许调用模型 ${thresholds.maxModelCalls} 次。`,
  ];
  if (reasons.length) lines.push('', ...reasons.map(reason => `- ${reason}`));
  lines.push('', '## 总体情况', '');
  if (comparison) {
    lines.push(`| 项目 | 上次（${cell(previousLabel || '对照')}） | 本次 | 变化 |`, '| --- | ---: | ---: | --- |');
    for (const row of comparison) {
      lines.push(`| ${cell(row.title)} | ${numberText(row.key, row.previous)} | ${numberText(row.key, row.current)} | ${trends[row.trend]} |`);
    }
    if (comparison[0].previous !== totals.runs) lines.push('', '两次运行数量不同。死亡和模型调用比较的是实际次数。');
  } else {
    lines.push('| 项目 | 本次 |', '| --- | ---: |');
    for (const [key, title] of metrics) lines.push(`| ${title} | ${numberText(key, totals[key])} |`);
    for (const [cause, n] of Object.entries(totals.deathsByCause)) lines.push(`| ${cell(causesZh[cause] ?? cause)}死亡 | ${n} |`);
  }
  if (totals.unknownDeathCounts) lines.push('', '死亡次数仅含已记录的死亡。');
  lines.push(...developmentTable(totals.development, runs));
  lines.push('', '平均值和比例按各项有记录的运行计算。', '', '## 每次运行', '',
    '| 记录 | 种子 | 第几次 | 状态 | 结束日 | 死亡 | 床 | 睡过的夜晚 | 小屋 | 熔炉 | 箱子 | 吃饭 | 砍树 | 空闲占比 | 模型调用 | 常见失败原因 |',
    '| --- | ---: | ---: | --- | ---: | ---: | --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |');
  for (const run of runs) {
    let failures = '未知';
    if (run.topFailures) failures = run.topFailures.map(({ reason, count }) => `${failuresZh[reason.split(':').at(-1)] ?? reason} × ${count}`).join('，') || '无';
    const nDeaths = run.deathCountKnown ? run.deaths.length : run.deaths.length ? `至少 ${run.deaths.length}` : '未知';
    const values = [run.name, run.seed, run.repeat, statusText[run.status], run.finishedDay, nDeaths, yesNo(run.bed), run.nights,
      yesNo(run.hut), yesNo(run.furnace), yesNo(run.chest), run.meals, run.trees, numberText('meanIdle', run.idleShare), run.modelCalls, failures];
    lines.push(`| ${values.map(cell).join(' | ')} |`);
  }
  if (runs.some(run => run.production)) {
    lines.push('', '## 种植、收成与背包', '', '播种、收割和做面包只统计成功动作。背包和身体状态取结束时的观测。小屋一栏只表示曾经建成，最终是否完好需要检查存档。', '',
      '| 记录 | 服务器刻数 | 播种 | 收割 | 做面包 | 随身面包 | 随身铁锭 | 生命 | 饱食度 |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const run of runs) {
      const p = run.production;
      if (p) lines.push(`| ${[run.name, p.ticks, p.planted, p.harvested, p.baked, p.bread, p.ingots,
        p.health === null ? null : Number(p.health.toFixed(1)), p.food].map(value => cell(value ?? '未知')).join(' | ')} |`);
    }
  }
  lines.push('', '## 持续生活与生产', '',
    `持续生活通过 ${totals.sustainedRuns} / ${totals.runs}。记录到援助 ${totals.assistedRuns} 次运行，援助未知 ${totals.unknownAssistance} 次运行。`,
    '本项单独检查从空背包到 288,000 刻，开局与重启合计最多缺 1,200 刻。要求完整无死亡、零模型调用、未收到赠送或治疗、建屋有床且睡过、至少进食两次、种收并做过面包，结束生命至少 12、饱食至少 10。',
    '核实进食需要服务器记录实际吃掉的食物种类和数量，旧版只能报告动作次数。墙顶缺口和安床取本宅最近一次成功检查，在家睡过要求先合成、在小屋确认床位、再从该床醒来。最终方块以存档为准。', '',
    '| 记录 | 自建小屋 | 墙顶缺口 | 做床数 | 本宅安床 | 在家睡过 | 核实进食次数 |',
    '| --- | --- | ---: | ---: | --- | ---: | ---: |');
  for (const run of runs) {
    const h = run.production.homeEvidence;
    const values = [run.name, yesNo(h?.builtHere ?? null), h?.lastHoles, h?.craftedBeds, yesNo(h?.installed ?? null), h?.sleptHere, run.production.verifiedMeals];
    lines.push(`| ${values.map(v => cell(v ?? '未知')).join(' | ')} |`);
  }
  lines.push('', '背包缺粮指没有能直接吃的食物，危急指同时饱食不高于 6。这里统计采样次数，不能据此推算持续时间。箱存按自家箱子的最近存取记录，田地和房屋按最近勘查，交付前还要核对世界存档。', '',
    '| 记录 | 房屋阶段 | 在田株数 | 背包食物 | 箱存面包 | 采样 | 背包缺粮 | 危急 | 末次重开后收割次数 | 重开后播种株数 | 重开后面包产量 | 重开后核实进食次数 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const { name, production: p } of runs) {
    const c = p.continuity, r = c?.afterRestart;
    const values = [name, c?.stage, c?.growing, c?.edible, c?.storedBread, c?.observations, c?.sampledEmpty, c?.sampledCritical,
      r?.harvests, r?.planted, r?.baked, r?.meals];
    lines.push(`| ${values.map(cell).join(' | ')} |`);
  }
  lines.push('', `重开后持续供粮已核实 ${totals.renewedRuns} / ${totals.runs}。这项附加检查要求持续生活已通过、全程至少两次收割、末次重开后观察至少 12 日（最多缺 1,200 刻）。`,
    '她还要在重开后播种，并依次收割、做面包、吃面包。重开后采样间隔不能超过 24,000 刻，采样里不能出现危急缺粮，结束时要有作物和余粮。这些记录能确认先后顺序，无法区分同一叠中每个面包的来源。缺证据的世界单独列出原因。', '',
    '| 记录 | 重开后观测刻数 | 危急采样 | 收割并烘焙后吃面包的次数 | 持续供粮 |',
    '| --- | ---: | ---: | ---: | --- |');
  for (const { name, production: p, renewal: r } of runs) {
    const values = [name, p.continuity?.afterRestart?.observedTicks, r.critical, r.breadMealsAfterBake,
      r.confirmed ? '已核实' : r.reasons.join('、')];
    lines.push(`| ${values.map(v => cell(v ?? '未知')).join(' | ')} |`);
  }
  lines.push('', '找羊和找蜘蛛只计单独以它们为目标的尝试。消耗只列服务器核实的食物。饱食和材料取时间线采样，采样间的短暂变化可能未记录。', '',
    '| 记录 | 饱食最低采样 | 结束饱食 | 已核实消耗 | 找羊次数 | 找蜘蛛次数 | 同色羊毛峰值 | 线峰值 |',
    '| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |');
  for (const { name, production: p } of runs) {
    const s = p.supplies;
    const items = s?.consumed ? Object.keys(s.consumed).sort()
      .map(id => `${id.slice('minecraft:'.length)} × ${s.consumed[id]}`).join('、') || '无' : null;
    const values = [name, s?.minSampledFood, p.food, items, s?.sheepSearches, s?.spiderSearches, s?.peakSameWool, s?.peakString];
    lines.push(`| ${values.map(cell).join(' | ')} |`);
  }
  lines.push('', '次数只看本次时间线。自动炉只计从出料箱取回的铁锭，试烧石头和普通炉不计。矿道返程按成功动作结束时距家 6 格以内计，采矿栏仅统计阶梯采矿。', '',
    '| 记录 | 观测刻数 | 进食次数 | 吃掉的食物 | 收割次数 | 收割株数 | 采得粗铁 | 矿道返程 | 自动炉取铁 | 收集箱过货 | 持续生活 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const run of runs) {
    const p = run.production;
    const values = [run.name, p.observedTicks, p.meals, p.itemsEaten, p.harvestVisits, p.harvested, p.mineRaw,
      p.mineReturns, p.smelterIron, p.collectorItems, run.sustained.passed ? '通过' : run.sustained.reasons.join('、')];
    lines.push(`| ${values.map(v => cell(v ?? '未知')).join(' | ')} |`);
  }
  const problems = runs.filter(run => run.reason);
  if (problems.length) lines.push('', '### 运行说明', '', ...problems.map(run => `- ${cell(run.name)} · ${cell(run.reason)}`));
  if (totals.totalDeaths) {
    lines.push('', '### 死亡记录', '', '| 记录 | 游戏日 | 死因 | 攻击者 | 当时在做什么 |', '| --- | ---: | --- | --- | --- |');
    for (const run of runs) for (const death of run.deaths) {
      const values = [run.name, death.day, causesZh[death.cause] ?? death.cause, attackersZh[death.attacker] ?? death.attacker, death.doing];
      lines.push(`| ${values.map(cell).join(' | ')} |`);
    }
    lines.push('', '[查看每次死亡前 90 秒的记录](deaths.md)');
  }
  return lines.join('\n') + '\n';
}

export async function writeSummary({ runsDir, outDir = runsDir, prefix = '', runNames, label = '', compare, thresholds }) {
  const names = runNames ?? await discover(runsDir, prefix);
  const runs = [];
  for (const name of names) runs.push(await readRun(runsDir, name));
  const totals = getTotals(runs);
  const acceptance = checkAcceptance(totals, thresholds);
  const excerpts = renderDeathsMarkdown(runs);
  for (const run of runs) for (const death of run.deaths) delete death.lines;
  const summary = { label, runs, totals, acceptance };
  if (compare) {
    const previous = JSON.parse(await readFile(compare, 'utf8'));
    if (!Number.isInteger(previous?.totals?.runs)) throw new Error('对照文件缺少运行总数');
    summary.previousLabel = previous.label ?? '';
    summary.comparison = compareTotals(previous.totals, totals);
  }
  await mkdir(outDir, { recursive: true });
  await Promise.all([
    writeFile(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n'),
    writeFile(join(outDir, 'summary.md'), formatSummary(summary)),
    writeFile(join(outDir, 'deaths.md'), excerpts),
  ]);
  return summary;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    runs: { type: 'string' }, out: { type: 'string' }, prefix: { type: 'string' }, label: { type: 'string' },
    compare: { type: 'string' }, ...thresholdOptions,
  } });
  const runsDir = values.runs ?? positionals[0] ?? values.out;
  if (!runsDir || positionals.length > (values.runs ? 0 : 1)) {
    throw new Error('用法：node mc-life-summary.mjs --runs <记录目录> [--prefix r24-seed] [--out <输出目录>] [--compare <summary.json>]');
  }
  const { acceptance } = await writeSummary({ runsDir, outDir: values.out, prefix: values.prefix, label: values.label,
    compare: values.compare, thresholds: parseThresholds(values) });
  process.stdout.write(`${acceptance.passed ? 'PASS' : 'FAIL'} ${acceptance.reasons.join('；')}\n`);
  if (!acceptance.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 2; });
}
