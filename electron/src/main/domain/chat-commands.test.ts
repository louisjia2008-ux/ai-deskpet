// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../../shared';
import { ChatCommands, parseChatCommand, parseOwnerPhrase } from './chat-commands';
import type { ChatCommandHost, ChatCommandTarget } from './chat-commands';
import type { ReplyEffort } from '../../shared/reply-effort';

const provider = (id: string, name: string, model: string): ProviderConfig => ({ id, name, model, enabled: true, kind: id === 'local' ? 'ollama' : 'openai', baseUrl: id === 'local' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1' } as ProviderConfig);
const local = provider('local', 'Ollama', 'kitty-qwen-27b'), cloud = provider('cloud', 'OpenAI', 'gpt-6.1-sol');
const catalog: Record<string, string[]> = { local: ['kitty-qwen-27b', 'qwen3.5:0.8b'], cloud: ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.1-terra-mini'] };

const setup = (failing = false, extra: Partial<ChatCommandHost> = {}, place: Partial<ChatCommandTarget> = {}) => {
  const state: { providerId: string | null; model: string | null } = { providerId: null, model: null };
  const efforts: Record<string, ReplyEffort> = {};
  const target: ChatCommandTarget = { key: 'qq', place: 'qq', locale: 'zh-CN', sessionId: () => 'session', selection: () => ({ ...state }),
    select: async (providerId, model) => { state.providerId = providerId; state.model = model; }, ...place };
  const host: ChatCommandHost = { providers: () => [local, cloud], activeProvider: () => local,
    models: async id => { if (failing) throw new Error('offline'); return catalog[id]!; },
    effort: where => efforts[where] ?? 'auto', setEffort: async (where, effort) => { efforts[where] = effort; },
    status: async () => ['没有未解决的故障'], usage: () => '今天还没有用过模型。', startOver: vi.fn(async () => undefined), stopTasks: vi.fn(async () => 0),
    tasks: async () => ['定时：早间新闻', '还有 1 条一次性提醒'], today: async () => '今天的小结\n做完 1 件：早间新闻',
    settings: { list: async () => [{ id: 'quiet', name: '安静时间', value: '22:00-08:00', asksFirst: false }, { id: 'diary', name: '写日记', value: '关', asksFirst: false }],
      match: async name => { const id = ({ '安静时间': 'quiet', '安静': 'quiet', '写日记': 'diary', '桌面 思考强度': 'effort' } as Record<string, string>)[name]; return id ? { id, exact: name !== '安静' } : null; },
      change: vi.fn(async (name, value) => `${name}=${value}`), answer: vi.fn(async () => null), undo: vi.fn(async () => '已撤销'), recentlyChanged: () => false },
    trial: vi.fn(async () => null), quietUntil: vi.fn(async () => undefined), timezone: () => 'UTC', ...extra };
  const commands = new ChatCommands(host);
  const run = (text: string, where = target) => commands.run(parseChatCommand(text)!, where);
  return { state, target, run, host, commands, efforts };
};

describe('chat command parsing', () => {
  it('recognises only the owner commands and leaves other text alone', () => {
    expect(parseChatCommand('/model')).toEqual({ name: 'model', argument: '' });
    expect(parseChatCommand(' /Model  gpt-6.1-sol ')).toEqual({ name: 'model', argument: 'gpt-6.1-sol' });
    expect(parseChatCommand('/models')).toEqual({ name: 'models', argument: '' });
    expect(parseChatCommand('/models terra')).toEqual({ name: 'model', argument: 'terra' });
    expect(parseChatCommand('/providers')).toEqual({ name: 'provider', argument: '' });
    expect(parseChatCommand('/provider 2')).toEqual({ name: 'provider', argument: '2' });
    expect(parseChatCommand('/help')).toEqual({ name: 'help', argument: '' });
    for (const text of ['/modelx', '/help me', 'use /model', '/stop now', '/queue', '/cron list', '/model\nx', '请帮我 /model', '/Users/me/file']) expect(parseChatCommand(text)).toBeNull();
  });
});

describe('chat commands', () => {
  it('follows the desktop selection until this place chooses its own', async () => {
    const { state, run } = setup();
    expect(await run('/model')).toBe('当前：Ollama · kitty-qwen-27b');
    expect(await run('/provider')).toBe('当前：Ollama · kitty-qwen-27b\n1. Ollama · kitty-qwen-27b（当前）\n2. OpenAI · gpt-6.1-sol');
    expect(await run('/provider 2')).toBe('已切换：OpenAI · gpt-6.1-sol');
    expect(state).toEqual({ providerId: 'cloud', model: null });
    expect(await run('/model')).toBe('当前：OpenAI · gpt-6.1-sol');
  });

  it('switches model by number, exact name or a part that matches one model', async () => {
    const { state, run } = setup();
    await run('/provider openai');
    expect(await run('/models')).toBe('当前：OpenAI · gpt-6.1-sol\n1. gpt-6.1-sol（当前）\n2. gpt-6.1-terra\n3. gpt-6.1-terra-mini');
    expect(await run('/model 3')).toBe('已切换：OpenAI · gpt-6.1-terra-mini');
    expect(await run('/model gpt-6.1-terra')).toBe('已切换：OpenAI · gpt-6.1-terra');
    expect(await run('/model SOL')).toBe('已切换：OpenAI · gpt-6.1-sol');
    expect(state.model).toBe('gpt-6.1-sol');
  });

  it('changes nothing when the name is ambiguous, unknown or the list cannot be read', async () => {
    const { state, run } = setup();
    await run('/provider 2');
    expect(await run('/model terra')).toBe('有多个匹配，请写得更完整：\ngpt-6.1-terra\ngpt-6.1-terra-mini');
    expect(await run('/model claude')).toContain('没有这个模型');
    expect(await run('/model 9')).toContain('没有这个模型');
    expect(await run('/provider nobody')).toContain('没有这个模型服务');
    expect(state).toEqual({ providerId: 'cloud', model: null });
    const offline = setup(true);
    expect(await offline.run('/model qwen3.5:0.8b')).toContain('没有切换');
    expect(offline.state).toEqual({ providerId: null, model: null });
  });

  it('keeps a number from one place from choosing in another', async () => {
    const { run, target } = setup();
    const other: ChatCommandTarget = { ...target, key: 'telegram', locale: 'en' };
    await run('/provider 2');
    await run('/models');
    // The other place shares the selection here but has not listed anything itself.
    expect(await run('/model 2', other)).toBe('Switched: OpenAI · gpt-6.1-terra');
    expect(await run('/help', other)).toContain('/provider');
  });
});

describe('everyday commands', () => {
  it('reads Chinese names and full-width slashes like the short ones', () => {
    expect(parseChatCommand('/模型 sol')).toEqual({ name: 'model', argument: 'sol' });
    expect(parseChatCommand('／状态')).toEqual({ name: 'status', argument: '' });
    expect(parseChatCommand('/think high')).toEqual({ name: 'effort', argument: 'high' });
    expect(parseChatCommand('/reset')).toEqual({ name: 'new', argument: '' });
  });

  it('switches to a service when the name is not one of the current models', async () => {
    const { state, run } = setup();
    expect(await run('/model openai')).toBe('已切换：OpenAI · gpt-6.1-sol');
    expect(state).toEqual({ providerId: 'cloud', model: null });
  });

  it('changes how long she thinks only where the model can do it', async () => {
    const { run, efforts } = setup();
    expect(await run('/effort')).toBe('思考强度：自动\n可选：auto（自动）、off（不思考）');
    expect(await run('/effort high')).toBe('kitty-qwen-27b 不支持「高」，没有改。可选：自动、不思考。');
    expect(efforts).toEqual({});
    await run('/provider openai');
    expect(await run('/effort 不思考')).toContain('没有改');
    expect(await run('/effort 高')).toBe('思考强度改为高。回答会慢一些。');
    expect(efforts).toEqual({ qq: 'high' });
    expect(await run('/effort 随便')).toContain('可选');
    expect(await run('/status')).toBe('当前：OpenAI · gpt-6.1-sol\n思考强度：高\n没有未解决的故障');
    // A choice the next model cannot do is not claimed.
    await run('/provider ollama'); expect(await run('/status')).toContain('思考强度：自动');
  });

  it('starts over, stops what runs here and keeps quiet for a while', async () => {
    const { run, host } = setup(false, {}, { stop: () => true });
    expect(await run('/new')).toContain('重新聊'); expect(host.startOver).toHaveBeenCalledExactlyOnceWith('session');
    expect(await run('/stop')).toBe('已停下正在写的回答。');
    const idle = setup(); expect(await idle.run('/stop')).toBe('这里现在没有在做的事。');
    const busy = setup(false, { stopTasks: async () => 2 }); expect(await busy.run('/stop')).toBe('已停下 2 件后台的事。');
    const before = Date.now(); await run('/quiet 30m');
    expect(vi.mocked(host.quietUntil).mock.calls[0]![0]! - before).toBeGreaterThanOrEqual(30 * 60_000);
    expect(await run('/quiet off')).toContain('恢复平时'); expect(host.quietUntil).toHaveBeenLastCalledWith(null);
    expect(await run('/quiet 30 days')).toContain('最长 7 天');
  });

  it('shows and changes settings on the desktop and in WeChat, but not from QQ or Telegram', async () => {
    const desktop = setup(false, {}, { key: 'desktop', place: 'desktop' });
    expect(await desktop.run('/set')).toBe('写 /set 名称 新的值，或直接跟我说。\n安静时间：22:00-08:00\n写日记：关');
    expect(await desktop.run('/set 安静')).toBe('安静时间：22:00-08:00');
    expect(await desktop.run('/set 安静时间 23:00-07:00')).toBe('安静时间=23:00-07:00');
    expect(await desktop.run('/set 安静时间 23:00 到 07:00')).toBe('安静时间=23:00 到 07:00');
    expect(await desktop.run('/set 安静 23:00 到 07:00')).toBe('安静=23:00 到 07:00');
    expect(await desktop.run('/set 桌面 思考强度 高')).toBe('桌面 思考强度=高');
    expect(await desktop.run('/undo')).toBe('已撤销');
    const qq = setup();
    expect(await qq.run('/set 写日记 开')).toBe('改设置请在桌面或微信私聊里说。'); expect(await qq.run('/undo')).toContain('微信私聊');
    expect(qq.host.settings.change).not.toHaveBeenCalled(); expect(qq.host.settings.undo).not.toHaveBeenCalled();
  });

  it('answers WeChat in one line that fits a message', async () => {
    const { run } = setup(false, {}, { key: 'wechat', place: 'wechat', oneLine: true });
    for (const text of ['/help', '/status', '/tasks', '/today', '/set', '/models', '/effort']) {
      const reply = await run(text);
      expect(reply).not.toContain('\n'); expect([...reply].length).toBeLessThanOrEqual(500);
    }
    expect(await run('/tasks')).toBe('定时：早间新闻 ｜ 还有 1 条一次性提醒');
  });

  it('names the built-in model of a place that has chosen no service, and offers only its own services', async () => {
    const { run } = setup(false, {}, { key: 'wechat', place: 'wechat', fixedModel: '本机自带 · kitty', providers: () => [cloud] });
    expect(await run('/model')).toBe('当前：本机自带 · kitty');
    expect(await run('/model sol')).toContain('/provider');
    expect(await run('/provider')).not.toContain('Ollama');
    expect(await run('/provider 1')).toBe('已切换：OpenAI · gpt-6.1-sol');
  });
});

describe('short answers', () => {
  it('counts only a whole message', () => {
    expect(parseOwnerPhrase('改吧。')).toEqual({ name: 'confirm', argument: '' });
    expect(parseOwnerPhrase('以后直接做「早间新闻」')).toEqual({ name: 'keep', argument: '早间新闻' });
    expect(parseOwnerPhrase('停掉 周报')).toEqual({ name: 'drop', argument: '周报' });
    expect(parseOwnerPhrase('今天做了什么？')).toEqual({ name: 'today', argument: '' });
    for (const text of ['那就改吧我觉得可以', '好的', '以后直接做饭吧要不要', '你别改了我再想想', '撤销昨天的提醒']) {
      const phrase = parseOwnerPhrase(text);
      expect(phrase === null || phrase.argument !== '').toBe(true);
    }
  });

  it('leaves the words to her when nothing is waiting', async () => {
    const { commands, target, host } = setup(false, {}, { key: 'wechat', place: 'wechat' });
    for (const text of ['改吧', '撤销', '以后直接做', '停掉音乐']) expect(await commands.answer(parseOwnerPhrase(text)!, target)).toBeNull();
    expect(host.settings.undo).not.toHaveBeenCalled(); expect(host.trial).toHaveBeenLastCalledWith(false, '音乐', 'session', true);
    expect(await commands.answer(parseOwnerPhrase('今日小结')!, target)).toContain('早间新闻');
  });
});
