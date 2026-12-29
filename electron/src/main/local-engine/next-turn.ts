import { prepareChatContext } from '../domain/chat-context';
import type { PrepareChatContextInput } from '../domain/chat-context';
import type { PersistentState } from '../domain/schemas';
import type { ChatMessage } from '../../shared';
import type { ProviderChatRequest } from '../providers/types';

/**
 * What the next message of this conversation will start with, word for word: the same rules, tools and
 * persona, and the history including the exchange that just ended. Memories, the time and the new message
 * come after it and are not known yet.
 */
export const nextTurnStart = (turn: PrepareChatContextInput, request: ProviderChatRequest,
  after: () => { history: ChatMessage[]; state: PersistentState }, wire: (messages: ReturnType<typeof prepareChatContext>['messages']) => ProviderChatRequest['messages']): ProviderChatRequest | null => {
  const stable = { ...turn };
  delete stable.diary; delete stable.recent; delete stable.memoryRecall;
  const { history, state } = after();
  const { messages } = prepareChatContext({ ...stable, history, moment: null, query: '', requiredPrivacy: 'cloud-allowed',
    requiredMessages: [{ role: 'user', content: '.' }], ...(turn.consolidationState ? { consolidationState: state } : {}) });
  let end = messages.length - 1;
  while (end > 0 && messages[end - 1]!.role === 'system') end -= 1;
  return end === 0 ? null : { ...request, messages: wire(messages.slice(0, end)) };
};
