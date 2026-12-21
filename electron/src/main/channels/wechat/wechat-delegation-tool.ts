import { z } from 'zod';
import { isConversationOpening } from '../../domain/unfinished-topic';
import { ToolFailure } from '../../runtime/tool-failure';
import type { ToolDefinition } from '../../runtime/tool-registry';
import type { WeChatOwnerInput } from './wechat-owner-commands';

export function canOfferWeChatDelegation(text: string): boolean {
  if (isConversationOpening(text) || /(?:不要|不用|别)(?:.{0,8})(?:委派|后台|交给)|do not delegate|don.t delegate/iu.test(text)) return false;
  return /请|帮我|帮忙|麻烦|给我|能否|能不能|可不可以|整理|总结|汇总|调查|调研|研究|查查|查一下|搜一|对比|比较|分析|找出|列出|算算|计算|翻译|起草|拟一|写一|做一|后台|委派|\b(?:please|compare|research|summari[sz]e|draft|calculate|analy[sz]e|find|investigate|prepare|look up|can you|could you)\b/iu.test(text);
}

export interface WeChatDelegationTurn {
  source: WeChatOwnerInput;
  reply?: string;
}

/** Only the host can supply the live owner turn, original text and result destination. */
export function wechatDelegationTool(turnFor: (runId: string) => WeChatDelegationTurn | undefined,
  propose: (source: WeChatOwnerInput, assertCurrent: () => void) => Promise<string>): ToolDefinition {
  return {
    id: 'task.delegate', title: 'Propose a background task for this WeChat conversation',
    description: 'For substantial work the owner has just requested, offer to handle it in the background while chatting continues. The host asks the owner to confirm the current message, tools, model and destination. No work starts until confirmation. Never call for casual conversation, reminders, repeated jobs or past requests.',
    capabilityId: 'chat.cron', risk: 'medium', sideEffect: true, inputSchema: z.object({}).strict(),
    execute: async (_input, context) => {
      const turn = turnFor(context.runId);
      if (!turn) throw new ToolFailure('tool.channelBlocked');
      const assertCurrent = () => {
        context.signal.throwIfAborted();
        if (!context.assertAuthorized || turnFor(context.runId) !== turn) throw new ToolFailure('tool.channelBlocked');
        context.assertAuthorized();
      };
      assertCurrent();
      turn.reply = await propose(turn.source, assertCurrent);
      // The host puts its exact confirmation in the foreground conversation. The model never receives the code.
      return { handled: true };
    },
  };
}
