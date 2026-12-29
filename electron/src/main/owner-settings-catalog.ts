import { careFrequencies, type CareFrequency } from '../shared/care-frequency';
import { proactiveMode, type ProactivePolicy, type ProactivePolicyInput } from '../shared/automation';
import type { CompanionPreferences } from '../shared/companion-journal';
import type { KnowledgeFolder, KnowledgeSharing } from '../shared/knowledge';
import type { Locale, ProviderConfig, Theme } from '../shared';
import { effortLabel, effortLevels, parseEffort } from '../shared/reply-effort';
import type { ReplyEffort, ReplyPlace } from '../shared/reply-effort';
import type { WeChatCloudRoute } from '../shared/wechat-channel';
import type { OwnerControls } from './owner-controls';
import { clockRange, clockTime, onOff, onOffOptions, showOnOff } from './domain/owner-settings';
import type { OwnerSetting } from './domain/owner-settings';

export interface OwnerSettingsHost {
  controls: OwnerControls;
  providers(): ProviderConfig[];
  modelsOf(providerId: string): Promise<string[]>;
  activeProvider(): ProviderConfig | undefined;
  setActiveProvider(id: string): Promise<void>;
  proactive: { getPolicy(): ProactivePolicy; patch(fields: Partial<ProactivePolicyInput>): Promise<unknown> };
  journal: { preferences(): CompanionPreferences; configure(value: CompanionPreferences): Promise<unknown> };
  voice: { enabled(): boolean; ready(): boolean; set(enabled: boolean): Promise<void> };
  look: { locale(): Locale; theme(): Theme; visible(): boolean; autoLaunch(): boolean; scale(): number;
    setLocale(value: Locale): Promise<void>; setTheme(value: Theme): Promise<void>; setVisible(value: boolean): Promise<void>; setAutoLaunch(value: boolean): Promise<void>; setScale(value: number): Promise<void> };
  autoMemory: { enabled(): boolean; set(enabled: boolean): Promise<void> };
  /** Null while no group or friend can reach her. */
  guests: null | { paused(): boolean; setPaused(paused: boolean): Promise<void> };
  folders: { list(): KnowledgeFolder[]; share(folder: string | null, level: KnowledgeSharing): Promise<void> };
  /** Null while WeChat is not connected on this Mac. */
  wechat: null | {
    route(): WeChatCloudRoute | null;
    /** Reply services WeChat may use. */
    providers(): ProviderConfig[];
    setRoute(route: WeChatCloudRoute): Promise<void>;
    paused(): boolean;
    setPaused(paused: boolean): Promise<void>;
  };
}

const wordsFor = (map: ReadonlyArray<readonly [string, RegExp]>) => (text: string): string | null => map.find(([, pattern]) => pattern.test(text.trim()))?.[0] ?? null;
const named = (names: Record<string, [string, string]>) => (value: string, zh: boolean): string => names[value]?.[zh ? 0 : 1] ?? value;
/** Limits for a named frequency, or for a pair the owner once set on the settings page. */
const checkIns = (value: string): { dailyLimit: number; cooldownMinutes: number } => {
  const [, dailyLimit, cooldownMinutes] = value.split('/');
  return value.startsWith('custom/') ? { dailyLimit: Number(dailyLimit), cooldownMinutes: Number(cooldownMinutes) } : { ...careFrequencies[value as CareFrequency] };
};

/** A service, a service and one of its models, or a model name that only one service has. */
async function parseRoute(text: string, providers: ProviderConfig[], modelsOf: OwnerSettingsHost['modelsOf'], current: string | undefined): Promise<string | null> {
  const wanted = text.normalize('NFKC').trim().toLowerCase();
  if (!wanted) return null;
  const encode = (id: string, model: string | null): string => `${id}|${model ?? ''}`;
  const exact = providers.filter(item => [item.name, item.model].some(name => name.toLowerCase() === wanted));
  const matches = exact.length ? exact : providers.filter(item => [item.name, item.model].some(name => name.toLowerCase().includes(wanted)));
  if (matches.length === 1) return encode(matches[0]!.id, null);
  if (matches.length > 1) return null;
  // Not a service's own model: look through the list of the service in use, then of the others.
  for (const provider of [...providers].sort((a, b) => Number(b.id === current) - Number(a.id === current))) {
    const models = await modelsOf(provider.id).catch(() => [] as string[]);
    const same = models.find(model => model.toLowerCase() === wanted);
    const partial = models.filter(model => model.toLowerCase().includes(wanted));
    const model = same ?? (partial.length === 1 ? partial[0] : undefined);
    if (model !== undefined) return encode(provider.id, model);
    if (partial.length) return null;
  }
  return null;
}

export const decodeRoute = (value: string): WeChatCloudRoute => {
  const at = value.indexOf('|');
  return { providerId: value.slice(0, at), model: value.slice(at + 1) || null };
};

export function ownerSettingsCatalog(host: OwnerSettingsHost): OwnerSetting[] {
  const { controls, proactive, look } = host;
  const policy = proactive.getPolicy(), mode = proactiveMode(policy);
  const toggle = (id: string, zh: string, en: string, read: () => boolean | null, set: (on: boolean) => Promise<unknown>, extra: Partial<OwnerSetting> = {}): OwnerSetting => ({
    id, name: { zh, en }, tier: 'direct', options: onOffOptions, parse: onOff, show: showOnOff,
    read: () => { const value = read(); return value === null ? null : value ? 'on' : 'off'; },
    apply: async value => { await set(value === 'on'); }, ...extra,
  });
  const routeName = (value: string): string => {
    const { providerId, model } = decodeRoute(value), provider = host.providers().find(item => item.id === providerId);
    return provider ? `${provider.name} · ${model ?? provider.model}` : value;
  };
  // Only what the model answering there can do, so “changed” is never an empty promise.
  const levels = (place: ReplyPlace): readonly ReplyEffort[] => {
    const route = place === 'wechat' ? wechat?.route() : null;
    const provider = place === 'wechat' ? host.providers().find(item => item.id === route?.providerId) : host.activeProvider();
    return provider ? effortLevels(provider, route?.model ?? provider.model) : ['auto'];
  };
  const effort = (place: ReplyPlace, zh: string, en: string): OwnerSetting => ({
    id: `effort-${place}`, name: { zh, en }, tier: 'direct', words: place === 'desktop' ? ['思考强度', 'effort'] : [],
    options: { zh: levels(place).map(level => effortLabel(level, true)).join('、'), en: levels(place).map(level => effortLabel(level, false)).join(', ') },
    parse: text => { const level = parseEffort(text); return level !== null && levels(place).includes(level) ? level : null; }, read: () => controls.effort(place),
    show: (value, chinese) => effortLabel(parseEffort(value) ?? 'auto', chinese), apply: value => controls.setEffort(place, parseEffort(value) ?? 'auto'),
  });
  const frequency = (Object.keys(careFrequencies) as CareFrequency[]).find(key =>
    careFrequencies[key].dailyLimit === policy.dailyLimit && careFrequencies[key].cooldownMinutes === policy.cooldownMinutes)
    ?? `custom/${policy.dailyLimit}/${policy.cooldownMinutes}`;
  const { wechat } = host;
  const remoteWarning = (value: string, zh: boolean): string => {
    const provider = host.providers().find(item => item.id === decodeRoute(value).providerId);
    return provider && !provider.localExecutionConfirmed ? zh ? '之后的聊天内容会发给这个云端服务。' : 'What you write will then go to this cloud service. ' : '';
  };
  return [
    {
      id: 'check-in-frequency', name: { zh: '主动问候频率', en: 'Check-in frequency' }, words: ['问候频率', '陪伴频率', '主动找我'], tier: 'direct',
      options: { zh: '较少、正常、较多', en: 'rare, normal, often' }, read: () => frequency,
      parse: wordsFor([['rare', /^(?:rare|less|较?少(?:一点|一些)?)$/iu], ['normal', /^(?:normal|正常|适中)$/iu], ['often', /^(?:often|more|较?多(?:一点|一些)?)$/iu]]),
      show: (value, zh) => {
        const { dailyLimit, cooldownMinutes } = checkIns(value);
        const name = named({ rare: ['较少', 'rare'], normal: ['正常', 'normal'], often: ['较多', 'often'] })(value, zh);
        const limits = zh ? `每天最多 ${dailyLimit} 次，至少隔 ${cooldownMinutes} 分钟` : `at most ${dailyLimit} a day, ${cooldownMinutes} minutes apart`;
        return value.startsWith('custom/') ? limits : `${name}（${limits}）`;
      },
      apply: async value => { await proactive.patch(checkIns(value)); },
    },
    toggle('check-ins', '主动问候', 'Check-ins', () => mode === 'auto', on => proactive.patch(on ? { enabled: true, mode: 'auto' } : { enabled: false, mode: 'off' }),
      { words: ['主动关心', '主动消息'], ...(mode === 'off' && policy.eventKinds.length === 0 ? { tier: 'confirm' as const } : {}) }),
    {
      id: 'quiet-hours', name: { zh: '安静时间', en: 'Quiet hours' }, words: ['免打扰', '勿扰', '安静时段'], tier: 'direct',
      options: { zh: '起止时间，如 23:00-08:00', en: 'a range such as 23:00-08:00' }, read: () => `${policy.quietStart}-${policy.quietEnd}`,
      parse: text => {
        const range = clockRange(text);
        if (range) return `${range.start}-${range.end}`;
        // "十一点后别找我" gives only a start; the morning end stays as it is.
        const start = clockTime(text.replace(/(?:以后|之后|后|after)\s*$/iu, '').replace(/^after\s+/iu, ''));
        return start && start !== policy.quietEnd ? `${start}-${policy.quietEnd}` : null;
      },
      apply: async value => { const [quietStart, quietEnd] = value.split('-') as [string, string]; await proactive.patch({ quietStart, quietEnd }); },
    },
    {
      id: 'daily-summary', name: { zh: '每日小结', en: 'Daily summary' }, words: ['小结', '小结时间'], tier: 'direct',
      options: { zh: '时间如 21:30，或 关', en: 'a time such as 21:30, or off' },
      read: () => { const { enabled, time } = controls.get().summary; return enabled ? time : 'off'; },
      parse: text => onOff(text) === 'off' ? 'off' : onOff(text) === 'on' ? controls.get().summary.time : clockTime(text),
      show: (value, zh) => value === 'off' ? zh ? '关' : 'off' : value,
      apply: value => controls.update(draft => { draft.summary = value === 'off' ? { ...draft.summary, enabled: false } : { enabled: true, time: value }; }),
    },
    toggle('ask-before-web', '查资料前先问我', 'Ask before web research', () => controls.get().askBeforeWeb, on => controls.update(draft => { draft.askBeforeWeb = on; }), { words: ['上网前先问', '搜索前先问'] }),
    effort('desktop', '桌面思考强度', 'Desktop thinking'),
    ...(wechat ? [effort('wechat', '微信思考强度', 'WeChat thinking')] : []),
    toggle('voice', '说话声音', 'Speaking aloud', () => host.voice.ready() ? host.voice.enabled() : null, on => host.voice.set(on), { words: ['语音', '声音', '朗读'] }),
    toggle('diary', '写日记', 'Diary', () => host.journal.preferences().diaryEnabled, on => host.journal.configure({ ...host.journal.preferences(), diaryEnabled: on }), { words: ['日记'] }),
    toggle('visible', '显示在桌面', 'Shown on the desktop', () => look.visible(), on => look.setVisible(on), { words: ['桌面显示', '桌宠显示'] }),
    {
      id: 'size', name: { zh: '桌宠大小', en: 'Size' }, words: ['大小', '尺寸'], tier: 'direct', options: { zh: '20 到 300 的百分比', en: '20 to 300 percent' },
      read: () => String(Math.round(look.scale() * 100)), show: value => `${value}%`,
      parse: text => { const value = Number(/^(\d{2,3})\s*%?$/u.exec(text.trim())?.[1]); return value >= 20 && value <= 300 ? String(value) : null; },
      apply: value => look.setScale(Number(value) / 100),
    },
    {
      id: 'theme', name: { zh: '外观', en: 'Theme' }, words: ['主题', '深色模式', '暗色'], tier: 'direct', options: { zh: '跟随系统、浅色、深色', en: 'system, light, dark' }, read: () => look.theme(),
      parse: wordsFor([['system', /^(?:system|auto|跟随系统|系统|自动)$/iu], ['light', /^(?:light|浅色|亮色|白色?)$/iu], ['dark', /^(?:dark|深色|暗色|黑色?)$/iu]]),
      show: named({ system: ['跟随系统', 'system'], light: ['浅色', 'light'], dark: ['深色', 'dark'] }), apply: value => look.setTheme(value as Theme),
    },
    {
      id: 'language', name: { zh: '语言', en: 'Language' }, tier: 'direct', options: { zh: '跟随系统、中文、英文', en: 'system, Chinese, English' }, read: () => look.locale(),
      parse: wordsFor([['system', /^(?:system|auto|跟随系统|系统)$/iu], ['zh-CN', /^(?:zh|zh-cn|chinese|中文|简体中文)$/iu], ['en', /^(?:en|english|英文|英语)$/iu]]),
      show: named({ system: ['跟随系统', 'system'], 'zh-CN': ['中文', 'Chinese'], en: ['英文', 'English'] }), apply: value => look.setLocale(value as Locale),
    },
    toggle('open-at-login', '开机启动', 'Open at login', () => look.autoLaunch(), on => look.setAutoLaunch(on), { words: ['开机自启', '自动启动'] }),
    toggle('auto-memory', '自动记忆', 'Automatic memory', () => host.autoMemory.enabled(), on => host.autoMemory.set(on), { tier: 'confirm',
      warning: (value, zh) => value === 'on' ? zh ? '她会自己从聊天里挑要记住的事。' : 'She will pick things to remember from chats. ' : '' }),
    {
      id: 'desktop-model', name: { zh: '桌面默认模型', en: 'Default desktop model' }, words: ['默认模型', '聊天模型'], tier: 'confirm',
      options: { zh: '模型服务的名称', en: 'the name of a model service' }, read: () => { const active = host.activeProvider(); return active ? `${active.id}|` : null; },
      parse: async text => { const value = await parseRoute(text, host.providers(), () => Promise.resolve([]), host.activeProvider()?.id); return value; },
      show: routeName, warning: remoteWarning, apply: value => host.setActiveProvider(decodeRoute(value).providerId),
    },
    ...(wechat ? [{
      id: 'wechat-model', name: { zh: '微信回复用的模型', en: 'WeChat reply model' }, words: ['微信模型'], tier: 'confirm' as const,
      options: { zh: '模型或服务的名称', en: 'the name of a model or service' },
      read: () => { const route = wechat.route(); return route ? `${route.providerId}|${route.model ?? ''}` : null; },
      parse: (text: string) => parseRoute(text, wechat.providers(), host.modelsOf, wechat.route()?.providerId),
      show: routeName, warning: remoteWarning, apply: (value: string) => wechat.setRoute(decodeRoute(value)),
    } satisfies OwnerSetting,
    toggle('wechat', '微信自动回复', 'WeChat replies', () => !wechat.paused(), on => wechat.setPaused(!on), { words: ['微信监听'], tier: 'confirm',
      warning: (value, zh) => value === 'off' ? zh ? '停了以后，她在微信里收不到你的话，只能在桌面上重新打开。' : 'She will then not hear you in WeChat; only the desktop can turn it on again. ' : '' })] : []),
    ...(host.guests ? [toggle('guests-paused', '只在和我的私聊里说话', 'Answer only me', () => host.guests!.paused(), on => host.guests!.setPaused(on),
      { words: ['只理我', '只回我', '不理别人', '别理别人', '暂停群聊和好友'] })] : []),
    ...host.folders.list().map((folder): OwnerSetting => ({
      id: `folder:${folder.name ?? ''}`, name: folder.name === null ? { zh: '共享未分类笔记', en: 'Share loose notes' } : { zh: `共享文件夹「${folder.name}」`, en: `Share folder “${folder.name}”` },
      words: folder.name === null ? [] : [`共享${folder.name}`, folder.name], tier: 'confirm', options: onOffOptions, parse: onOff, show: showOnOff,
      read: () => folder.sharing === 'shareable' ? 'on' : 'off',
      warning: (value, zh) => value === 'on' ? zh ? '这里的笔记之后可以发给云端模型。' : 'Notes in it may then go to a cloud model. ' : '',
      apply: value => host.folders.share(folder.name, value === 'on' ? 'shareable' : 'local'),
    })),
  ];
}
