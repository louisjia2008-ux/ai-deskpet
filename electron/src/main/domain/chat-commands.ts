import { wechatLine } from '../../shared/wechat-line';
import type { ProviderConfig } from '../../shared';
import { CHAT_COMMANDS, commandHelp } from '../../shared/chat-command-list';
import type { ChatCommandName } from '../../shared/chat-command-list';
import { effortLabel, effortLevels, parseEffort } from '../../shared/reply-effort';
import type { ReplyEffort, ReplyPlace } from '../../shared/reply-effort';

export interface ChatCommand { name: ChatCommandName; argument: string }
/** Short everyday answers that mean something only while she is waiting for one. */
export interface OwnerPhrase { name: 'confirm' | 'decline' | 'undo' | 'keep' | 'drop' | 'today'; argument: string }

/** Where a command was typed. Each place keeps its own provider and model. */
export interface ChatCommandTarget {
  /** Numbered lists are remembered per place, so "/model 2" means the list shown there. */
  key: string;
  place: ReplyPlace;
  locale: 'zh-CN' | 'en';
  /** WeChat sends one line, so a list is joined instead of broken. */
  oneLine?: boolean;
  /** The services this place may use, when they are fewer than all of them. */
  providers?(): ProviderConfig[];
  /** What answers here while no service is chosen, for a place that does not follow the desktop. */
  fixedModel?: string;
  /** The conversation this place continues, once there is one. */
  sessionId(): string | null | Promise<string | null>;
  /** Ends the reply being written here. The channels stop their own queue first. */
  stop?(): Promise<boolean> | boolean;
  /** What this place adds to /status. */
  status?(): string | Promise<string>;
  /** A null provider follows the desktop provider. A null model follows that provider’s default. */
  selection(): { providerId: string | null; model: string | null };
  select(providerId: string, model: string | null): Promise<void>;
}

export interface ChatCommandHost {
  /** Enabled providers only. */
  providers(): ProviderConfig[];
  activeProvider(): ProviderConfig | undefined;
  models(providerId: string): Promise<string[]>;
  effort(place: ReplyPlace): ReplyEffort;
  setEffort(place: ReplyPlace, effort: ReplyEffort): Promise<void>;
  status(zh: boolean): Promise<string[]>;
  usage(zh: boolean): string;
  startOver(sessionId: string): Promise<void>;
  /** Cancels work started from this conversation that still runs in the background; returns how many. */
  stopTasks(sessionId: string): Promise<number>;
  tasks(zh: boolean, place: ReplyPlace): Promise<string[]>;
  today(zh: boolean, place: ReplyPlace): Promise<string>;
  settings: {
    list(zh: boolean): Promise<Array<{ id: string; name: string; value: string; asksFirst: boolean }>>;
    /** Which setting these words name, and whether they are its full name. */
    match(name: string): Promise<{ id: string; exact: boolean } | null>;
    change(name: string, value: string, target: { place: ReplyPlace; key: string; zh: boolean }): Promise<string>;
    answer(key: string, yes: boolean, place: ReplyPlace, zh: boolean): Promise<string | null>;
    undo(zh: boolean): Promise<string>;
    recentlyChanged(): boolean;
  };
  /** Keeps or ends the task whose trial result the owner saw last. Null when none is waiting. */
  trial(keep: boolean, name: string, sessionId: string | null, zh: boolean): Promise<string | null>;
  quietUntil(until: number | null): Promise<void>;
  timezone(): string;
}

const LISTED = 40;

const COMMAND = new RegExp(`^/(${CHAT_COMMANDS.flatMap(item => [item.name, ...item.aliases]).join('|')})(?:[ \\t]+(\\S.{0,239}))?$`, 'iu');
const byWord = new Map(CHAT_COMMANDS.flatMap(item => [item.name, ...item.aliases].map(word => [word, item] as const)));

/** Owner commands shared by every channel. Any other text starting with "/" stays an ordinary message. */
export const parseChatCommand = (text: string): ChatCommand | null => {
  const match = COMMAND.exec(text.normalize('NFKC').trim());
  if (!match) return null;
  const item = byWord.get(match[1]!.toLowerCase())!, argument = match[2]?.trim() ?? '';
  if (argument && !item.argument) return null;
  return { name: item.name === 'models' && argument ? 'model' : item.name, argument };
};

const phrases: ReadonlyArray<readonly [OwnerPhrase['name'], RegExp]> = [
  ['confirm', /^(?:改吧|就这么改|确认修改|go ahead|yes,? change it)$/iu],
  ['decline', /^(?:不改了|别改了?|先不改|leave it|don['’]?t change it)$/iu],
  ['undo', /^(?:撤销|撤销刚才的(?:设置|改动)|undo)$/iu],
  ['keep', /^(?:以后(?:都)?直接[做发]|do it automatically)(?:\s*[「“"]?([^「」“”"]{1,60})[」”"]?)?$/iu],
  ['drop', /^(?:停掉(?:这个任务)?|不要这个任务了|stop this task)(?:\s*[「“"]?([^「」“”"]{1,60})[」”"]?)?$/iu],
  ['today', /^(?:今日小结|今天的?小结|今天做了什么|what did you do today)$/iu],
];
/** Only a whole message counts, so an ordinary sentence with these words in it stays a chat. */
export const parseOwnerPhrase = (text: string): OwnerPhrase | null => {
  const plain = text.normalize('NFKC').trim().replace(/[。.!?~～]+$/u, '').trim();
  if (plain.length > 80) return null;
  for (const [name, pattern] of phrases) {
    const match = pattern.exec(plain);
    if (match) return { name, argument: match[1]?.trim() ?? '' };
  }
  return null;
};

/** 2h, 90m, 3小时: numbers and units only. */
const quietMinutes = (text: string): number | null => {
  const match = /^(\d{1,4})\s*(m|min|分钟?|h|hours?|小时|d|天)?$/iu.exec(text);
  if (!match) return null;
  const unit = (match[2] ?? 'h').toLowerCase(), amount = Number(match[1]);
  const minutes = /^(?:d|天)/u.test(unit) ? amount * 1_440 : /^(?:m|分)/u.test(unit) ? amount : amount * 60;
  return minutes > 0 && minutes <= 7 * 1_440 ? minutes : null;
};

type Pick = { found: string } | { several: string[] } | { none: true };

/** A number from the last list, an exact name, or a part of a name that matches only one. */
const pick = (names: readonly string[], argument: string, listed: readonly string[] | undefined): Pick => {
  if (/^\d{1,3}$/u.test(argument)) {
    const numbered = (listed ?? names)[Number(argument) - 1];
    return numbered !== undefined && names.includes(numbered) ? { found: numbered } : { none: true };
  }
  const wanted = argument.toLowerCase();
  const exact = names.find(name => name.toLowerCase() === wanted);
  if (exact !== undefined) return { found: exact };
  const partial = names.filter(name => name.toLowerCase().includes(wanted));
  return partial.length === 1 ? { found: partial[0]! } : partial.length ? { several: partial.slice(0, 8) } : { none: true };
};

export class ChatCommands {
  readonly #listed = new Map<string, { providers?: string[]; models?: string[] }>();

  constructor(private readonly host: ChatCommandHost) {}

  #current(target: ChatCommandTarget): { provider: ProviderConfig | undefined; model: string | null } {
    const selection = target.selection();
    const provider = (selection.providerId === null ? undefined : this.#providers(target).find(item => item.id === selection.providerId))
      ?? (target.fixedModel === undefined ? this.host.activeProvider() : undefined);
    // A model chosen for another provider says nothing about this one.
    return { provider, model: provider === undefined ? null : provider.id === selection.providerId && selection.model ? selection.model : provider.model };
  }

  #providers(target: ChatCommandTarget): ProviderConfig[] { return target.providers?.() ?? this.host.providers(); }

  #remember(target: ChatCommandTarget, list: { providers?: string[]; models?: string[] }): void {
    this.#listed.set(target.key, { ...this.#listed.get(target.key), ...list });
  }

  async run(command: ChatCommand, target: ChatCommandTarget): Promise<string> {
    const reply = await this.#run(command, target);
    return target.oneLine ? wechatLine(reply) : reply;
  }

  /** Null when nothing was waiting for this answer, so the text goes to her as an ordinary message. */
  async answer(phrase: OwnerPhrase, target: ChatCommandTarget): Promise<string | null> {
    const reply = await this.#answer(phrase, target);
    return reply !== null && target.oneLine ? wechatLine(reply) : reply;
  }

  async #answer(phrase: OwnerPhrase, target: ChatCommandTarget): Promise<string | null> {
    const zh = target.locale === 'zh-CN', { settings } = this.host;
    const { name } = phrase;
    if (name === 'today') return this.run({ name: 'today', argument: '' }, target);
    if (name === 'confirm' || name === 'decline') return settings.answer(target.key, name === 'confirm', target.place, zh);
    if (name === 'undo') return settings.recentlyChanged() ? settings.undo(zh) : null;
    return this.host.trial(name === 'keep', phrase.argument, await target.sessionId(), zh);
  }

  async #run(command: ChatCommand, target: ChatCommandTarget): Promise<string> {
    const zh = target.locale === 'zh-CN';
    const { provider, model } = this.#current(target);
    const now = provider === undefined && target.fixedModel !== undefined ? (zh ? '当前：' : 'Now: ') + target.fixedModel
      : provider === undefined ? (zh ? '还没有可用的模型服务。' : 'No model provider is available.')
      : (zh ? `当前：${provider.name} · ${model}` : `Now: ${provider.name} · ${model}`);
    const { argument } = command;
    const effort = this.host.effort(target.place), levels = provider && model ? effortLevels(provider, model) : ['auto' as const];
    const effortNow = levels.includes(effort) ? effortLabel(effort, zh) : zh ? '自动（这个模型不能调）' : 'auto (this model has no setting)';
    // Settings belong to the owner at this Mac or in their own WeChat chat; the other two apps only choose their own model.
    if ((command.name === 'undo' || (command.name === 'set' && argument)) && target.place !== 'desktop' && target.place !== 'wechat') {
      return zh ? '改设置请在桌面或微信私聊里说。' : 'Settings can be changed on the desktop or in your own WeChat chat.';
    }
    switch (command.name) {
      case 'help': return commandHelp(zh, target.place);
      case 'status': return [now, (zh ? '思考强度：' : 'Thinking: ') + effortNow, ...(target.status ? [await target.status()] : []), ...await this.host.status(zh)].join('\n');
      case 'usage': return this.host.usage(zh);
      case 'today': return this.host.today(zh, target.place);
      case 'tasks': return (await this.host.tasks(zh, target.place)).join('\n');
      case 'undo': return this.host.settings.undo(zh);
      case 'new': {
        const sessionId = await target.sessionId();
        if (sessionId) await this.host.startOver(sessionId);
        return zh ? '好，从现在起重新聊。之前的聊天记录还在，只是不再带给模型；长期记忆不受影响。' : 'Starting over. Earlier messages stay saved but no longer go to the model; long-term memory is unchanged.';
      }
      case 'stop': {
        const stopped = await target.stop?.() === true, sessionId = await target.sessionId();
        const tasks = sessionId ? await this.host.stopTasks(sessionId) : 0;
        if (!stopped && !tasks) return zh ? '这里现在没有在做的事。' : 'Nothing is running here.';
        return zh ? [stopped ? '已停下正在写的回答。' : '', tasks ? `已停下 ${tasks} 件后台的事。` : ''].join('') : [stopped ? 'Stopped the reply. ' : '', tasks ? `Stopped ${tasks} background task${tasks > 1 ? 's' : ''}.` : ''].join('').trim();
      }
      case 'quiet': {
        if (/^(?:off|关|取消|结束)$/iu.test(argument)) { await this.host.quietUntil(null); return zh ? '好，恢复平时的主动问候。' : 'Check-ins are back to normal.'; }
        const minutes = argument ? quietMinutes(argument) : 120;
        if (minutes === null) return zh ? '可以写 /quiet 2h、/quiet 30m 或 /quiet off，最长 7 天。' : 'Use /quiet 2h, /quiet 30m or /quiet off, up to 7 days.';
        const until = Date.now() + minutes * 60_000;
        await this.host.quietUntil(until);
        const when = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { timeZone: this.host.timezone(), month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(until);
        return zh ? `好，${when} 之前我不主动找你。提醒和定时任务照常。` : `I will not check in before ${when}. Reminders and scheduled tasks still run.`;
      }
      case 'set': {
        const { settings } = this.host, words = argument.split(/[ \t=]+/u).filter(Boolean);
        if (!argument) {
          const rows = await settings.list(zh);
          return [zh ? '写 /set 名称 新的值，或直接跟我说。' : 'Use /set <name> <value>, or just tell me.', ...rows.map(row => `${row.name}：${row.value}`)].join('\n');
        }
        const whole = await settings.match(argument);
        if (whole?.exact || words.length === 1) {
          const row = whole && (await settings.list(zh)).find(item => item.id === whole.id);
          return row ? `${row.name}：${row.value}` : settings.change(argument, '', { place: target.place, key: target.key, zh });
        }
        // Names and values may both contain spaces: a full name wins, then the shortest start that can mean only one setting.
        let cut = words.length - 1, exact = false;
        for (let at = words.length - 1; at > 0 && !exact; at--) {
          const found = await settings.match(words.slice(0, at).join(' '));
          if (found) { cut = at; exact = found.exact; }
        }
        return settings.change(words.slice(0, cut).join(' '), words.slice(cut).join(' '), { place: target.place, key: target.key, zh });
      }
      case 'effort': {
        if (!argument) return (zh ? '思考强度：' : 'Thinking: ') + effortNow + (levels.length > 1 ? (zh ? '\n可选：' : '\nChoices: ') + levels.map(level => `${level}${zh ? `（${effortLabel(level, true)}）` : ''}`).join(zh ? '、' : ', ') : '');
        const wanted = parseEffort(argument);
        if (wanted === null) return zh ? `可选：${levels.map(level => effortLabel(level, true)).join('、')}。` : `Choices: ${levels.join(', ')}.`;
        if (!levels.includes(wanted)) {
          return zh ? `${model ?? '这个模型'} 不支持「${effortLabel(wanted, true)}」，没有改。可选：${levels.map(level => effortLabel(level, true)).join('、')}。`
            : `${model ?? 'This model'} does not support ${wanted}; nothing changed. Choices: ${levels.join(', ')}.`;
        }
        await this.host.setEffort(target.place, wanted);
        return zh ? `思考强度改为${effortLabel(wanted, true)}。${wanted === 'high' || wanted === 'medium' ? '回答会慢一些。' : ''}` : `Thinking is now ${wanted}.${wanted === 'high' || wanted === 'medium' ? ' Replies will take longer.' : ''}`;
      }
      default: break;
    }
    if (command.name === 'provider') {
      const providers = this.#providers(target);
      if (!command.argument) {
        this.#remember(target, { providers: providers.map(item => item.id) });
        return [now, ...providers.map((item, index) => `${index + 1}. ${item.name} · ${item.model}${item.id === provider?.id ? (zh ? '（当前）' : ' (current)') : ''}`)].join('\n');
      }
      const byName = new Map(providers.map(item => [item.name, item.id]));
      const listed = this.#listed.get(target.key)?.providers;
      const chosen = /^\d{1,3}$/u.test(command.argument) ? pick(providers.map(item => item.id), command.argument, listed) : pick([...byName.keys()], command.argument, undefined);
      if ('several' in chosen) return (zh ? '有多个匹配，请写得更完整：\n' : 'Several match; be more specific:\n') + chosen.several.join('\n');
      if ('none' in chosen) return zh ? '没有这个模型服务。发送 /provider 查看列表。' : 'No such provider. Send /provider for the list.';
      const next = providers.find(item => item.id === (byName.get(chosen.found) ?? chosen.found))!;
      await target.select(next.id, null);
      this.#remember(target, { models: [] });
      return zh ? `已切换：${next.name} · ${next.model}` : `Switched: ${next.name} · ${next.model}`;
    }
    if (provider === undefined) return target.fixedModel === undefined || (command.name === 'model' && !argument) ? now : now + (zh ? '。先用 /provider 选一个服务。' : '. Choose a service with /provider first.');
    if (command.name === 'model' && !command.argument) return now;
    let models: string[];
    try { models = await this.host.models(provider.id); }
    catch { return zh ? `读取 ${provider.name} 的模型列表失败，没有切换。` : `Could not read the model list from ${provider.name}; nothing was switched.`; }
    if (command.name === 'models') {
      const shown = target.oneLine ? 10 : LISTED;
      this.#remember(target, { models: models.slice(0, shown) });
      const more = models.length > shown ? [zh ? `共 ${models.length} 个，只列出前 ${shown} 个；其余可用 /model 加名称切换。` : `${models.length} in all, first ${shown} shown; switch to the rest with /model and a name.`] : [];
      return [now, ...models.slice(0, shown).map((id, index) => `${index + 1}. ${id}${id === model ? (zh ? '（当前）' : ' (current)') : ''}`), ...more].join('\n');
    }
    const listed = this.#listed.get(target.key)?.models;
    const chosen = pick(models, command.argument, listed?.length ? listed : undefined);
    if ('several' in chosen) return (zh ? '有多个匹配，请写得更完整：\n' : 'Several match; be more specific:\n') + chosen.several.join('\n');
    if ('none' in chosen) {
      // "/model Ollama" plainly means that service, so it need not be asked for with another command.
      const services = this.#providers(target).filter(item => item.id !== provider.id);
      const service = /^\d{1,3}$/u.test(argument) ? { none: true as const } : pick(services.flatMap(item => [item.name, item.model]), argument, undefined);
      const next = 'found' in service ? services.find(item => item.name === service.found || item.model === service.found) : undefined;
      if (next) {
        await target.select(next.id, null);
        this.#remember(target, { models: [] });
        return zh ? `已切换：${next.name} · ${next.model}` : `Switched: ${next.name} · ${next.model}`;
      }
    }
    if ('none' in chosen) return zh ? `${provider.name} 没有这个模型。发送 /models 查看列表。` : `${provider.name} has no such model. Send /models for the list.`;
    await target.select(provider.id, chosen.found);
    return zh ? `已切换：${provider.name} · ${chosen.found}` : `Switched: ${provider.name} · ${chosen.found}`;
  }
}
