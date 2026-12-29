import { splitTrialNote } from '../../domain/schedule-trials';
import { createHash } from 'node:crypto';
import { replyParts } from '../../../../wechat-runtime/reply_policy.cjs';
import { cleanReplyText } from '../../../shared/qq-sticker-reply';
import { privateCronText } from '../../domain/chat-cron-run';

/** The listener keeps each reply in its history, which it caps at 500 characters. */
export const WECHAT_ASSISTANT_REPLY_LIMIT = 480;
/** A group reply stays short; the prompt asks for 120. */
export const WECHAT_GROUP_REPLY_LIMIT = 160;
const suffix = { 'zh-CN': '…（完整回复在桌宠里）', en: '… (full reply in DeskPet)' } as const;

/** One WeChat bubble: no Markdown, no line breaks (the listener pastes and
 * verifies a single line), only characters the listener accepts as printable. */
function printableLines(content: string): string[] {
  return cleanReplyText(content)
    .replace(/```[^\n]*\n?/gu, '')
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^)\s]{1,500})\)/gu, '$1 $2')
    .split(/\r?\n/u)
    .map(line => line
      .replace(/^\s{0,3}#{1,6}\s+/u, '')
      .replace(/^\s*[-*+]\s+/u, '· ')
      .replace(/\*\*([^*]+)\*\*|__([^_]+)__/gu, '$1$2')
      .replace(/`([^`]+)`/gu, '$1')
      .replace(/[\p{Zs}]/gu, ' ')
      .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
      .replace(/ {2,}/gu, ' ').trim())
    .filter(Boolean);
}

function boundedReply(lines: readonly string[], locale: 'en' | 'zh-CN', limit: number): string {
  const text = lines.join(' ');
  const chars = [...text];
  if (chars.length <= limit) return text;
  const tail = suffix[locale];
  const room = chars.slice(0, limit - [...tail].length).join('');
  const sentence = Math.max(...['。', '！', '？', '. ', '! ', '? ', '；'].map(mark => room.lastIndexOf(mark)));
  return (sentence >= room.length / 2 ? room.slice(0, sentence + 1).trim() : room.trimEnd()) + tail;
}

export const wechatAssistantText = (content: string, locale: 'en' | 'zh-CN', limit = WECHAT_ASSISTANT_REPLY_LIMIT): string =>
  boundedReply(printableLines(content), locale, limit);

export function wechatAssistantPlan(content: string, locale: 'en' | 'zh-CN'): { reply: string; parts: string[] } {
  const lines = printableLines(content);
  const reply = boundedReply(lines, locale, WECHAT_ASSISTANT_REPLY_LIMIT);
  return { reply, parts: replyParts(reply, lines) };
}

export const wechatScheduledReplyText = (content: string, locale: 'en' | 'zh-CN'): string => {
  const { result, note } = splitTrialNote(privateCronText(content, true));
  return note === null ? wechatAssistantText(result, locale)
    : `${wechatAssistantText(result, locale, WECHAT_ASSISTANT_REPLY_LIMIT - [...note].length - 1)} ${note}`;
};

export const wechatAssistantDeliveryId = (runId: string): string =>
  createHash('sha256').update(`deskpet/wechat/assistant-cron/v1\0${runId}`).digest('hex');
