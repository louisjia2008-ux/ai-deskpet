import { z } from 'zod';
import type { ProviderConfig } from './contracts';
import { isLocalEngine } from './local-engine';

/** How long she thinks before a reply. `auto` leaves it to the app and the service, as before. */
export const replyEfforts = ['auto', 'off', 'low', 'medium', 'high'] as const;
export type ReplyEffort = typeof replyEfforts[number];
export type WireEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';

/** Each place keeps its own choice, like its model. */
export const replyPlaces = ['desktop', 'wechat', 'qq', 'telegram'] as const;
export type ReplyPlace = typeof replyPlaces[number];
export const replyEffortSettingsSchema = z.partialRecord(z.enum(replyPlaces), z.enum(replyEfforts).exclude(['auto']));
export type ReplyEffortSettings = z.infer<typeof replyEffortSettingsSchema>;

const labels: Record<ReplyEffort, { zh: string; en: string }> = {
  auto: { zh: '自动', en: 'auto' }, off: { zh: '不思考', en: 'off' }, low: { zh: '低', en: 'low' },
  medium: { zh: '中', en: 'medium' }, high: { zh: '高', en: 'high' },
};
export const effortLabel = (effort: ReplyEffort, zh: boolean): string => labels[effort][zh ? 'zh' : 'en'];

const words: Record<string, ReplyEffort> = {
  auto: 'auto', default: 'auto', '自动': 'auto', '默认': 'auto',
  off: 'off', none: 'off', no: 'off', '关': 'off', '关闭': 'off', '不思考': 'off', '无': 'off',
  low: 'low', '低': 'low', '少': 'low', medium: 'medium', mid: 'medium', '中': 'medium', '中等': 'medium', high: 'high', '高': 'high', '多': 'high',
};
export const parseEffort = (text: string): ReplyEffort | null => words[text.normalize('NFKC').trim().toLowerCase()] ?? null;

const isQwen4 = (model: string): boolean => /qwen-?4/iu.test(model);
const isOpenAi = (baseUrl: string): boolean => {
  try { const url = new URL(baseUrl); return url.hostname === 'api.openai.com' && url.port === ''; } catch { return false; }
};

/** The levels a service is known to accept. A level that is not listed is never sent: an unknown field can make the
 * service refuse the whole reply. */
export function effortLevels(provider: Pick<ProviderConfig, 'id' | 'kind' | 'baseUrl'>, model: string): readonly ReplyEffort[] {
  // Measured 2026-12-29: Qwen4's own template knows off, low, high (its default) and xhigh, and refuses medium.
  if (isLocalEngine(provider)) return isQwen4(model) ? ['auto', 'off', 'low', 'high'] : ['auto', 'off'];
  // Other models think by default if they can, and one that cannot refuses every reply when told to.
  if (provider.kind === 'ollama') return /(?:^|\/)gpt-oss/iu.test(model) ? ['auto', 'low', 'medium', 'high'] : ['auto', 'off'];
  // Only OpenAI itself is called over /responses. The older interface that relays offer refuses a level next to tools.
  if (provider.kind === 'openai' && isOpenAi(provider.baseUrl) && /^(?:gpt-(?:[5-9]|\d{2,})|o\d)/iu.test(model) && !/-(?:chat|pro)(?:-|$)/iu.test(model)) {
    return /^gpt-6\.1-terra(?:-|$)/iu.test(model) ? replyEfforts : ['auto', 'low', 'medium', 'high'];
  }
  return ['auto'];
}

export function wireEffort(settings: ReplyEffortSettings | undefined, place: ReplyPlace, provider: Pick<ProviderConfig, 'id' | 'kind' | 'baseUrl'>, model: string): WireEffort | undefined {
  const chosen = settings?.[place];
  if (chosen === undefined || !effortLevels(provider, model).includes(chosen)) return undefined;
  // Its high is what auto already does, so the owner's “high” asks for the level above.
  return chosen === 'off' ? 'none' : chosen === 'high' && isLocalEngine(provider) ? 'xhigh' : chosen;
}
