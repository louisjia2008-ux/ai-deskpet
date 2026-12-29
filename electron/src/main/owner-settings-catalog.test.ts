// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../shared';
import type { ProactivePolicy } from '../shared/automation';
import { OwnerSettings } from './domain/owner-settings';
import { OwnerControls } from './owner-controls';
import { ownerSettingsCatalog } from './owner-settings-catalog';
import type { OwnerSettingsHost } from './owner-settings-catalog';

const provider = (id: string, name: string, model: string, local: boolean): ProviderConfig => ({ id, name, model, enabled: true, localExecutionConfirmed: local, kind: local ? 'ollama' : 'openai', baseUrl: local ? 'http://127.0.0.1:11434/v1' : 'https://api.openai.com/v1' } as ProviderConfig);
const own = provider('11111111-1111-4111-8111-111111111111', '她的本机引擎', 'qwen4-35b', true), cloud = provider('22222222-2222-4222-8222-222222222222', 'OpenAI', 'gpt-6.3-sol', false);
let root = '', controls: OwnerControls, policy: ProactivePolicy, state: { paused: boolean; route: { providerId: string; model: string | null }; theme: string; shared: string[]; guests: boolean };
const said = { place: 'wechat', key: 'wechat', zh: true, typed: false, trusted: true } as const;

const host = (): OwnerSettingsHost => ({
  controls, providers: () => [own, cloud], modelsOf: async id => id === cloud.id ? ['gpt-6.3-sol', 'gpt-6.1-terra'] : ['qwen4-35b'], activeProvider: () => own, setActiveProvider: vi.fn(async () => undefined),
  proactive: { getPolicy: () => policy, patch: async fields => { policy = { ...policy, ...fields }; } },
  journal: { preferences: () => ({ frequency: 'normal', destination: 'desktop', wechatVoice: false, diaryEnabled: false }), configure: async () => undefined },
  voice: { enabled: () => true, ready: () => false, set: async () => undefined },
  look: { locale: () => 'system', theme: () => state.theme as 'dark', visible: () => true, autoLaunch: () => false, scale: () => 1, setLocale: async () => undefined, setTheme: async value => { state.theme = value; }, setVisible: async () => undefined, setAutoLaunch: async () => undefined, setScale: async () => undefined },
  autoMemory: { enabled: () => true, set: async () => undefined },
  guests: { paused: () => state.guests, setPaused: async paused => { state.guests = paused; } },
  folders: { list: () => [{ name: '课程', sharing: state.shared.includes('课程') ? 'shareable' : 'local', writable: true, diaryProtected: false }], share: async (name, level) => { state.shared = level === 'shareable' ? [name!] : []; } },
  wechat: { route: () => state.route, providers: () => [own, cloud], setRoute: async route => { state.route = route; }, paused: () => state.paused, setPaused: async paused => { state.paused = paused; } },
});
const settings = (): OwnerSettings => new OwnerSettings(controls, async () => ownerSettingsCatalog(host()));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'catalog-')); controls = new OwnerControls(join(root, 'c.json')); await controls.initialize();
  policy = { enabled: true, mode: 'auto', revision: 3, eventKinds: ['explicit-check-in'], quietStart: '22:00', quietEnd: '08:00', timezone: 'Asia/Shanghai', cooldownMinutes: 77, dailyLimit: 5, topics: [], privacy: 'cloud-allowed', providerId: null, model: null };
  state = { paused: false, route: { providerId: cloud.id, model: null }, theme: 'system', shared: [], guests: false };
});
afterEach(() => rm(root, { recursive: true, force: true }));

it('sets the quiet hours from a range or just a start, and only those fields', async () => {
  const { eventKinds, dailyLimit } = policy;
  expect((await settings().change('安静时间', '晚上十一点后', said)).text).toBe('已把「安静时间」从22:00-08:00改成23:00-08:00。说「撤销」可以改回来。');
  await settings().change('免打扰', '23:30-07:00', said);
  expect(policy).toMatchObject({ quietStart: '23:30', quietEnd: '07:00', eventKinds, dailyLimit });
});

it('undoes a frequency back to a pair the owner had set by hand', async () => {
  await settings().change('主动问候频率', '少一点', said);
  expect(policy).toMatchObject({ dailyLimit: 1 });
  expect(await settings().undo(true)).toBe('已撤销：「主动问候频率」改回每天最多 5 次，至少隔 77 分钟。');
  expect(policy).toMatchObject({ dailyLimit: 5, cooldownMinutes: 77 });
});

it('asks before switching the WeChat model, sharing notes or going silent, and says what it means', async () => {
  const back = await settings().change('微信模型', '本机', said);
  expect(back.text).toBe('要把「微信回复用的模型」从OpenAI · gpt-6.3-sol改成她的本机引擎 · qwen4-35b吗？还没改，回复「改吧」就改。');
  state.route = { providerId: own.id, model: null };
  const live = settings();
  expect((await live.change('微信模型', 'terra', said)).text).toContain('聊天内容会发给这个云端服务');
  expect(await live.answer('wechat', true, 'wechat', true)).toContain('gpt-6.1-terra');
  expect(state.route).toEqual({ providerId: cloud.id, model: 'gpt-6.1-terra' });
  expect((await settings().change('共享课程', '开', said)).text).toContain('可以发给云端模型'); expect(state.shared).toEqual([]);
  expect((await settings().change('微信自动回复', '关', said)).text).toContain('只能在桌面上重新打开'); expect(state.paused).toBe(false);
});

it('has no entry for secrets, permissions, payments, backups or her own approvals', async () => {
  for (const name of ['密码', 'API key', '密钥', '权限', '审批', '付款', '备份', '恢复码', 'permissions', 'backup']) {
    expect([name, (await settings().change(name, '开', { ...said, typed: true })).status]).toEqual([name, 'unknown-setting']);
  }
});

it('sets the daily summary time, the look and the thinking level, and hides what cannot work here', async () => {
  await settings().change('每日小结', '晚上九点', said); expect(controls.get().summary).toEqual({ enabled: true, time: '21:00' });
  await settings().change('小结', '关', said); expect(controls.get().summary).toEqual({ enabled: false, time: '21:00' });
  await settings().change('外观', '深色', said); expect(state.theme).toBe('dark');
  await settings().change('微信思考强度', '高', said); expect(controls.effort('wechat')).toBe('high');
  expect(await settings().change('微信思考强度', '中', said)).toMatchObject({ status: 'applied' });
  state.route = { providerId: own.id, model: null };
  expect(await settings().change('微信思考强度', '低', said)).toEqual({ status: 'unknown-value', text: '「微信思考强度」可以写：自动、不思考' });
  const listed = await settings().list(true);
  expect(listed.some(item => item.id === 'voice')).toBe(false);
  const local = ownerSettingsCatalog({ ...host(), wechat: null }).map(item => item.id);
  expect(local.filter(id => id.includes('wechat'))).toEqual([]);
});

it('keeps to the owner’s own chat when told, and opens up again', async () => {
  expect((await settings().change('只理我', '开', said)).text).toContain('只在和我的私聊里说话');
  expect(state.guests).toBe(true);
  await settings().change('只在和我的私聊里说话', '关', said);
  expect(state.guests).toBe(false);
});
