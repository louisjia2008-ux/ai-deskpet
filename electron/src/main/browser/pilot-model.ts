import type { ProviderChatRequest, ProviderStreamEvent } from '../providers/types';
import type { PilotAsk } from './page-pilot';

/** The model on this Mac did not answer, so nothing on the page can be decided. */
export class PilotModelError extends Error { constructor(cause: unknown) { super('browser.model', { cause }); } }

/** One short, exact answer from her own engine. Nothing it reads here is kept once the task is over. */
export const pilotAsk = (model: string, streamChat: (request: ProviderChatRequest, signal: AbortSignal) => AsyncGenerator<ProviderStreamEvent>): PilotAsk =>
  async (messages, { maxTokens, rule }, signal) => {
    let text = '';
    try {
      for await (const event of streamChat({ model, messages: messages.map(message => ({ ...message })), temperature: 0, reasoningEffort: 'none', passing: true, maxOutputTokens: maxTokens, ...(rule ? { rule } : {}) }, signal))
        if (event.type === 'text') text += event.text;
    } catch (error) { signal.throwIfAborted(); throw new PilotModelError(error); }
    return text;
  };
