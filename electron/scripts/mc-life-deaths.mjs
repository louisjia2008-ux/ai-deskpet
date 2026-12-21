const skillNames = {
  go_to: '走到目的地', collect: '收集物品', chop_tree: '砍树', mine: '采矿', craft: '制作物品',
  place: '放置方块', eat: '吃东西', sleep: '睡觉', chest_store: '往箱子里存东西', chest_take: '从箱子里取东西',
  farm: '照料农田', fight: '战斗', flee: '逃离危险', follow: '跟随', give: '送东西', wander: '散步',
  rest: '休息', smelt: '烧炼物品', hunt: '打猎', build_hut: '建小屋', explore: '探索', dig_in: '挖掩体', dig_out: '挖路脱困',
};
const names = { arrow: '箭', 'minecraft:skeleton': '骷髅', fall: '摔落', drown: '溺水' };

function short(value, limit = 100) {
  if (value == null) return '未知';
  const text = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/gu, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function details(record) {
  return Object.entries(record ?? {}).map(([key, value]) => `${key}=${short(value)}`).join(' ');
}

function skill(id) {
  return Object.hasOwn(skillNames, id) ? `${skillNames[id]}（${id}）` : short(id);
}

function name(id) {
  return Object.hasOwn(names, id) ? `${names[id]}（${id}）` : short(id);
}

function describe(entry) {
  if (entry.do) return `开始 ${skill(entry.do)} ${short(details(entry.args))}`.trimEnd();
  if (entry.state) {
    const { day, health, food, doing, at } = entry.state;
    return `状态 第 ${day ?? '?'} 天  生命 ${health ?? '?'}  饱食度 ${food ?? '?'}  ${short(doing)}  位置 ${short(at)}`;
  }
  if (entry.say) return `她说 ${short(entry.say)}`;
  const e = entry.event;
  switch (e?.type) {
    case 'done': {
      const result = e.outcome?.ok === true ? '成功' : e.outcome?.ok === false ? '失败' : '结果未知';
      return [`结束 ${skill(e.skill)}`, result, e.outcome?.kind, e.outcome?.reason, short(details(e.outcome?.facts), 140)].filter(Boolean).join(' ');
    }
    case 'danger': {
      const threats = (e.threats ?? []).map(t => `${name(t.type)} 距 ${t.distance ?? '?'} 格`);
      return [`危险 生命 ${e.health ?? '?'}`, e.hurt && '受伤', e.cause && name(e.cause),
        `附近威胁 ${short(threats.join('、') || '无', 180)}`, e.during && skill(e.during)].filter(Boolean).join('  ');
    }
    case 'died': return `死亡 ${name(e.cause)}  攻击者 ${name(e.attacker)}  位置 ${short(e.at)}`;
    case 'respawned': return `重生 位置 ${short(e.at)}`;
    case 'world': return `世界 ${short(e.event?.description ?? e.event?.type ?? e.event)}`;
    case 'chat': return `${short(e.from)} 说 ${short(e.text)}`;
    default: return short(e ?? entry);
  }
}

// Use file order as the tiebreaker: a respawn or skill after the death can have the same millisecond.
function windowLines(entries, deathIndex) {
  const end = Date.parse(entries[deathIndex].wall);
  if (!Number.isFinite(end)) return ['死亡时间未知，无法确定此前 90 秒的范围。'];
  const lines = [];
  for (let i = deathIndex; i >= 0; i--) {
    const entry = entries[i];
    const time = Date.parse(entry.wall);
    if (time < end - 90_000) break;
    if (Number.isFinite(time) && time <= end) {
      lines.push(`${new Date(time).toISOString().slice(11, 23)}  ${describe(entry)}`);
    }
  }
  return lines.reverse();
}

export function collectDeathEvidence(entries) {
  const deaths = [];
  let day = null;
  let doing = null;
  for (const [index, entry] of entries.entries()) {
    const event = entry.event;
    day = entry.state?.day ?? event?.event?.gameDay ?? day;
    if (entry.do) doing = skill(entry.do);
    if (entry.state?.doing) doing = entry.state.doing;
    if (event?.type === 'danger' && event.during) doing = skill(event.during);
    if (event?.type === 'done') doing = event.outcome?.reason === 'died' ? skill(event.skill) : null;
    if (event?.type === 'died') {
      deaths.push({ wall: entry.wall, cause: event.cause ?? null, attacker: event.attacker ?? null,
        day, doing, lines: windowLines(entries, index) });
      doing = null;
    }
  }
  return deaths;
}

export function renderDeathsMarkdown(runs) {
  const output = ['# 死亡前 90 秒', ''];
  for (const run of runs) {
    for (const [index, death] of run.deaths.entries()) {
      output.push(
        `## ${short(run.name)} · 第 ${index + 1} 次死亡`, '',
        `游戏第 ${death.day ?? '?'} 天。死因 ${name(death.cause)}，攻击者 ${name(death.attacker)}，当时的动作是${short(death.doing)}。`,
        '',
      );
      if (death.lines?.length) {
        output.push(`死亡时间（UTC） ${short(death.wall)}`, '', ...death.lines.map(line => `    ${line}`), '');
      } else {
        output.push('找不到这次死亡对应的时间线。', '');
      }
    }
  }
  if (output.length === 2) output.push('没有记录到死亡。', '');
  return output.join('\n');
}
