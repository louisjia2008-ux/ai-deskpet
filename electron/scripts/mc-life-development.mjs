// A batch day is 24,000 elapsed ticks. Sleeping advances the sky clock only.
const days = [3, 6, 12];
const missing = '无数据';
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const pos = p => Array.isArray(p) && p.length === 3 && p.every(Number.isSafeInteger);
const same = (a, b) => pos(a) && pos(b) && a.every((n, i) => n === b[i]);
const present = p => pos(p) ? true : p === null ? false : null;
const bool = b => typeof b === 'boolean' ? b : null;
const tools = { iron: '铁', stone: '石', wooden: '木', none: '无' };

function toolTier(inv) {
  if (!inv || typeof inv !== 'object' || Array.isArray(inv) || Object.values(inv).some(n => count(n) === null)) return null;
  for (const tier of ['iron', 'stone', 'wooden']) {
    if (['pickaxe', 'axe', 'hoe', 'sword', 'shovel'].some(kind => inv[`minecraft:${tier}_${kind}`] > 0)) return tier;
  }
  return 'none';
}

function settlement({ home, farm, stats, pantry }) {
  const chest = present(home?.chest);
  return {
    hut: home?.builtAt ? true : count(stats?.built) !== null ? stats.built > 0 : home?.builtAt === null ? false : null,
    bed: home?.campBed ? false : present(home?.bed), chest, furnace: present(home?.furnace),
    field: farm === null ? false : pos(farm?.centre) ? true : null,
    growing: count(farm?.growing), nights: count(stats?.nights),
    storedBread: chest === false ? 0 : same(home?.chest, pantry?.at) ? count(pantry.bread) : null,
  };
}

// Replay only completed events up to the inventory sample. A BuildHut position
// alone is just a planned slot. A farm's sown count is not a crop census.
function atSample(entries, index) {
  const begin = entries.findLastIndex((e, i) => i <= index && e.initial);
  if (begin < 0) return {};
  const facts = settlement(entries[begin].initial);
  let chest = entries[begin].initial.home?.chest;
  let action;
  for (let i = begin + 1; i <= index; i++) {
    const { event, do: skill, args } = entries[i];
    if (skill) action = { skill, args };
    if (event?.type !== 'done') continue;
    const done = event.outcome, f = done?.facts ?? {};
    const request = action?.skill === event.skill ? action.args : null;
    action = undefined;
    if (!done?.ok || done.wait) continue;
    if (event.skill === 'sleep' && done.progress && facts.nights !== null) facts.nights++;
    if (event.skill === 'build_hut') {
      facts.hut = true;
      facts.bed = bool(f.hasBed);
      facts.furnace = bool(f.hasFurnace);
      facts.chest = bool(f.hasChest);
      if (!facts.chest || !same(chest, f.chest)) facts.storedBread = facts.chest === false ? 0 : null;
      chest = facts.chest ? f.chest : null;
    }
    if (event.skill === 'place' && pos(f.at)) {
      if (f.block === 'minecraft:furnace' && request && !request.workshop) facts.furnace = true;
      if (f.block === 'minecraft:chest') {
        if (!same(chest, f.at)) facts.storedBread = null;
        facts.chest = true;
        chest = f.at;
      }
    }
    if (event.skill === 'farm') {
      if (count(f.sown) > 0 || count(f.growing) > 0) facts.field = true;
      facts.growing = count(f.growing);
    }
    if (['chest_store', 'chest_take'].includes(event.skill) && same(chest, f.chest)) {
      // Moving an item proves a transfer, not the resulting balance.
      if (!request?.items || request.items.includes('minecraft:bread')) facts.storedBread = null;
    }
  }
  return facts;
}

function point(entries, report, before, memory, day) {
  const target = day * 24_000;
  const stopped = report?.days === day ? report.end : report?.restart?.before;
  const first = before?.seed === report?.seed && before?.end?.tick === stopped?.tick
    && before?.end?.worldId === stopped?.worldId ? before : null;
  const segment = report?.days === day ? report : first;
  if (stopped?.tick >= target && (segment?.days === day || stopped.tick - target < 1200)) {
    const final = stopped === report?.end;
    const fallback = final && memory?.worldId && memory.worldId === stopped.worldId ? memory : {};
    const state = { ...fallback, ...stopped };
    const idle = segment?.idleShare;
    return { source: final ? 'end' : 'restart', state, facts: settlement(state),
      idleShare: Number.isFinite(idle) && idle >= 0 && idle <= 1 ? idle : null };
  }
  if (!(report?.ticks >= target)) return {};
  const index = entries.findLastIndex(e => count(e.state?.tick) !== null && e.state.tick <= target);
  const state = entries[index]?.state;
  // Harness state samples are 15 s apart. Do not carry a stale or unrelated session forward.
  if (!state || target - state.tick > 20 * report.tickRate || !report.tickRate) return {};
  const start = entries.slice(0, index).findLast(e => e.initial)?.initial;
  if (!start?.worldId || start.worldId !== report.end?.worldId || start.tick > state.tick) return {};
  return { source: 'timeline', state, facts: atSample(entries, index) };
}

export function development(entries, report, before, memory) {
  return days.map(day => {
    const { source, state, facts, idleShare } = point(entries, report, before, memory, day);
    const carried = count(state?.edible), stored = facts?.storedBread;
    return {
      day, source: source ?? missing, tick: state?.tick ?? missing,
      bed: facts?.bed ?? missing, hut: facts?.hut ?? missing, field: facts?.field ?? missing,
      growing: facts?.growing ?? missing, chest: facts?.chest ?? missing, furnace: facts?.furnace ?? missing,
      tool: toolTier(state?.inventory) ?? missing, carried: carried ?? missing, storedBread: stored ?? missing,
      foodDays: carried != null && stored != null ? (carried + stored) / 3 : missing,
      idleShare: idleShare ?? missing, nights: facts?.nights ?? missing,
    };
  });
}

const flags = ['bed', 'hut', 'field', 'chest', 'furnace'];
const means = ['growing', 'carried', 'storedBread', 'foodDays', 'idleShare', 'nights'];
export function developmentTotals(runs) {
  return days.map((day, i) => {
    const rows = runs.map(run => run.development[i]);
    const result = { day, samples: {} };
    for (const key of [...flags, ...means, 'tool']) {
      const values = rows.map(row => row[key]).filter(value => value !== missing);
      result.samples[key] = values.length;
      if (!values.length) result[key] = missing;
      else if (key === 'tool') result.tool = Object.fromEntries(Object.keys(tools).map(k => [k, values.filter(v => v === k).length]));
      else {
        const total = values.reduce((sum, n) => sum + Number(n), 0);
        result[key] = flags.includes(key) ? total : total / values.length;
      }
    }
    return result;
  });
}

export function developmentTable(totals, runs) {
  function display(row, key) {
    const value = row[key];
    if (value === missing) return missing;
    const n = row.samples?.[key];
    if (flags.includes(key)) return n ? `${value}/${n}` : value ? '有' : '无';
    if (key === 'tool') return n ? Object.keys(tools).map(k => value[k]).join('/') : tools[value];
    const text = key === 'idleShare' ? (value * 100).toFixed(2) + '%' : Number(value.toFixed(2));
    return n ? `${text}（${n}）` : text;
  }
  const keys = ['bed', 'hut', 'field', 'growing', 'chest', 'furnace', 'tool', 'carried', 'storedBread', 'foodDays', 'idleShare', 'nights'];
  const lines = ['', '## 第 3、6、12 天的发展', '',
    '每 24,000 刻计一天。优先使用停服或重开前的检查点，其余取截至当日最后一次采样和此前的完成记录。空闲占比只取对应时段累计计数。营地床不计，作物看最近一次清点，工具看背包中最高档的镐、斧、锄、剑或铲。', '',
    '存粮天数按随身食物和自家箱中有记录的面包合计，每天三份。未清点的箱存不当作零。汇总列出有记录的分母，均值后的括号内是样本数。', '',
    '| 记录 | 天 | 采样刻 | 床 | 小屋 | 田 | 在长格数 | 箱子 | 熔炉 | 工具（铁/石/木/无） | 随身食物 | 箱存面包 | 存粮天数 | 空闲占比 | 睡过的夜晚 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  const add = (name, row) => lines.push(`| ${name} | ${row.day} | ${row.tick ?? '—'} | ${keys.map(k => display(row, k)).join(' | ')} |`);
  for (const row of totals) add('汇总', row);
  for (const run of runs) for (const row of run.development) add(run.name.replace(/[|\r\n]/gu, ' '), row);
  return lines;
}
