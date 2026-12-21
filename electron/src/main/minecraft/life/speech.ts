/**
 * What she says on her own in game. Fixed lines, picked by situation: no model is asked.
 * When the owner talks to her, the ordinary chat (with its model) answers instead.
 */
const pick = <T>(items: readonly T[], seed = Math.random()): T => items[Math.floor(seed * items.length) % items.length]!;

const CAUSES: Record<string, string> = {
  'minecraft:zombie': '僵尸', 'minecraft:skeleton': '骷髅', 'minecraft:creeper': '苦力怕', 'minecraft:spider': '蜘蛛',
  'minecraft:drowned': '溺尸', 'minecraft:husk': '尸壳', 'minecraft:stray': '流浪者', 'minecraft:witch': '女巫', 'minecraft:enderman': '末影人',
  'minecraft:slime': '史莱姆', 'minecraft:phantom': '幻翼', 'minecraft:pillager': '掠夺者',
  fall: '摔', lava: '岩浆', inFire: '火', onFire: '火', drown: '水', lightningBolt: '雷', starve: '饿', cactus: '仙人掌', explosion: '爆炸',
};
export const causeName = (cause: string, attacker?: string | null): string => (attacker && CAUSES[attacker]) || CAUSES[cause] || '意外';

export const lines = {
  greet: (sinceHours: number) => sinceHours > 20
    ? pick(['你终于来啦！好久不见。', '你来了！我好想你。', '你回来啦，我等你好久了。'])
    : pick(['你来啦！', '嘿，你来了。', '欢迎回来～']),
  /** What happened while the owner was away, or null when nothing worth telling did. */
  whileAway: (since: { trees: number; harvests: number; built: number; nights: number }, deaths: string[]): string | null => {
    const done = [
      since.built > 0 ? '盖好了自己的小屋' : null,
      since.trees > 0 ? `砍了 ${since.trees} 棵树` : null,
      since.harvests > 0 ? `收了 ${since.harvests} 次庄稼` : null,
      since.nights > 0 ? `在家睡了 ${since.nights} 晚` : null,
    ].filter((part): part is string => !!part).slice(0, 3);
    const parts: string[] = [];
    if (done.length) parts.push(`你不在的时候，我${done.join('、')}。`);
    if (deaths.length === 1) parts.push(`还被${deaths[0]}打倒过一次，不过现在没事了。`);
    else if (deaths.length > 1) parts.push(`还出了 ${deaths.length} 次事，最后一次是${deaths.at(-1)}……我会更小心的。`);
    if (since.built > 0) parts.push('有空来我家看看吗？');
    return parts.length ? parts.join('') : null;
  },
  thanks: (what: string, fromGod: boolean) => fromGod ? pick([`谢谢你送的${what}！`, `${what}！谢谢～`]) : pick([`收到${what}了，谢谢你！`, `谢谢你的${what}。`]),
  lightning: () => pick(['哇！打雷了，吓我一跳。', '是你在打雷吗？好吓人……', '雷劈得好近，我先躲一躲。']),
  monstersFromGod: () => pick(['怎么突然冒出这么多怪物……', '是你放的怪物吗？我得小心点。']),
  newPlace: (name: string) => pick([`附近出现了${name}，我想去看看。`, `咦，那边多了${name}？`]),
  visited: (name: string) => pick([`我去看了${name}，好特别。`, `${name}原来长这样。`]),
  died: (cause: string) => pick([`刚才被${cause}打倒了……好可怕，我以后会小心的。`, `我又回来了。刚才${cause}太危险了。`]),
  goodNight: () => pick(['天黑了，我先回家睡觉啦。', '我去睡觉了，晚安。']),
  goodMorning: () => pick(['早上好！', '天亮啦。']),
  builtHome: () => '我的小屋盖好了！',
  atNight: () => pick(['天黑了，外面危险，等天亮我就去。', '现在天黑了，明天一早我就去做。']),
  requestStarted: (label: string) => `好，我${label.startsWith('去') ? '' : '去'}${label}。`,
  requestDone: () => pick(['做好啦。', '弄好了，你看看。']),
  stuck: (need: string) => pick([`我找不到${need}了，你能帮帮我吗？`, `${need}不够了，附近也没找到……`]),
  hungry: () => '我好饿，附近找不到吃的……',
  /** The owner's request cannot be done, and why. */
  cannot: (reason: string) => CANNOT[reason] ?? (NEEDS[reason] ? `${NEEDS[reason]}不够了，附近也没找到……` : '这件事我现在做不到。'),
};

const CANNOT: Record<string, string> = {
  station_power: '拉杆和漏斗没有同步开关，装置还不能用。', station_switch: '够不到拉杆，没能完成开关测试。',
  station_changed: '放好的零件有变化，我先停下来。', station_unreachable: '我走不到收集箱旁边。',
  needs_crafting_table: '附近还需要一张工作台。', crafting_table_unreachable: '我走不到附近的工作台。',
  portal_lost: '走到一半找不到传送门了。', wrong_dimension: '传送门通往另一个地方，我先停在这里。',
  already_home: '我已经在主世界了。',
  no_active_portal: '附近没有找到已经开启的传送门。', return_first: '先回主世界再安排这件事吧。',
  not_ready: '我得先恢复体力再出发。', no_dry_route: '没找到能安全走回来的路，我先停在这里。',
  smelter_iron: '三个漏斗共需十五块铁，附近没找到足够的铁，或还缺能用的熔炉和燃料。',
  smelter_parts: '需要三个漏斗、一个箱子、一个熔炉和三块圆石。熔炉还没做好时要再备八块圆石。',
  station_iron: '还需要五块铁锭或一个现成的漏斗。', station_stone: '需要圆石做支架和拉杆。',
  station_no_site: '家附近没找到平整的空地，换个位置或手动选址吧。', station_no_home: '得先有一间带床的小屋，我才知道在哪儿选址。',
  station_out_of_range: '请把收集箱的位置选在我身边 32 格内。', station_occupied: '这里没有足够的空位。',
  station_near_building: '这里离已有的建筑或装置太近了。', station_ground: '收集箱和支架下面都需要平地。',
  portal_timeout: '传送门暂时没能通过。', station_place: '这里够不到要放置的方块。',
  no_farm_ground: '这附近没有挨着水的空地，开不了田。', 'farm:nothing_done': '这附近没有挨着水的空地，开不了田。',
  'follow:owner_away': '我现在看不到你，暂时跟不上你了。',
  owner_away: '你不在我身边，没法把东西给你。', 'give:nothing_done': '东西没能交到你手上。',
  'chest_store:nothing_done': '东西没能放进箱子，看看箱子还有没有空位。', 'chest_store:partial': '只放进去一部分，看看箱子还有没有空位。',
  'give:partial': '没能把东西全部交给你，看看背包还有没有空位。', 'farm:partial': '这块地没能全部种上，帮我看看水边还有没有空地。',
};

const NEEDS: Record<string, string> = {
  no_trees: '树', no_stone: '石头', no_sheep: '羊', no_food_animals: '吃的', no_grass: '种子', no_wheat: '小麦',
};
export const needName = (blocked: string): string => NEEDS[blocked] ?? '需要的东西';
