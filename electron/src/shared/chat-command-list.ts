import type { ReplyPlace } from './reply-effort';

export type ChatCommandName = 'help' | 'status' | 'model' | 'models' | 'provider' | 'effort' | 'new' | 'stop' | 'tasks' | 'today' | 'set' | 'undo' | 'quiet' | 'usage';
export interface ChatCommandInfo {
  name: ChatCommandName;
  aliases: readonly string[];
  /** Shown after the name; an empty text means the command takes nothing. */
  argument: { zh: string; en: string } | null;
  zh: string;
  en: string;
}

/** One table for every place: the app, WeChat, QQ and Telegram read the same names, and the composer lists them. */
export const CHAT_COMMANDS: readonly ChatCommandInfo[] = [
  { name: 'status', aliases: ['状态'], argument: null, zh: '现在用哪个模型、有没有问题', en: 'model in use and anything wrong' },
  { name: 'model', aliases: ['模型'], argument: { zh: '名称或序号', en: 'name or number' }, zh: '查看或切换模型', en: 'show or switch the model' },
  { name: 'models', aliases: ['模型列表'], argument: { zh: '名称或序号', en: 'name or number' }, zh: '列出当前服务的模型', en: 'list this service’s models' },
  { name: 'provider', aliases: ['providers', '服务'], argument: { zh: '名称或序号', en: 'name or number' }, zh: '查看或切换模型服务', en: 'show or switch the service' },
  { name: 'effort', aliases: ['think', '思考'], argument: { zh: 'auto|off|low|medium|high', en: 'auto|off|low|medium|high' }, zh: '回答前想多久', en: 'how long to think first' },
  { name: 'new', aliases: ['reset', '新对话'], argument: null, zh: '重新聊，之前的不再带给模型', en: 'start over; earlier messages stay saved' },
  { name: 'stop', aliases: ['停'], argument: null, zh: '停下正在做的事', en: 'stop what is running here' },
  { name: 'tasks', aliases: ['任务'], argument: null, zh: '正在做的和定时的任务', en: 'running and scheduled tasks' },
  { name: 'today', aliases: ['小结'], argument: null, zh: '今天替你做了什么', en: 'what was done today' },
  { name: 'set', aliases: ['settings', '设置'], argument: { zh: '名称 新的值', en: 'name value' }, zh: '查看或修改设置', en: 'show or change settings' },
  { name: 'undo', aliases: ['撤销'], argument: null, zh: '撤销上一次设置改动', en: 'undo the last setting change' },
  { name: 'quiet', aliases: ['安静'], argument: { zh: '2h|30m|off', en: '2h|30m|off' }, zh: '一段时间内不主动找你', en: 'no check-ins for a while' },
  { name: 'usage', aliases: ['用量'], argument: null, zh: '今天用了多少', en: 'today’s usage' },
  { name: 'help', aliases: ['commands', '帮助', '指令'], argument: null, zh: '列出这些指令', en: 'list these commands' },
];

export function commandHelp(zh: boolean, place: ReplyPlace): string {
  const lines = CHAT_COMMANDS.filter(item => (item.name !== 'set' && item.name !== 'undo') || place === 'desktop' || place === 'wechat')
    .map(item => `/${item.name}${item.argument && place !== 'wechat' ? ` [${item.argument[zh ? 'zh' : 'en']}]` : ''} ${item[zh ? 'zh' : 'en']}`);
  return [...lines, zh ? '模型和思考强度只影响发指令的这个入口。也可以直接跟我说，比如“晚上十一点后别找我”。'
    : 'Model and thinking apply only where you send the command. You can also just tell me what to change.'].join('\n');
}
