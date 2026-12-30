import { memo, useLayoutEffect } from 'react';
import type { JSX } from 'react';

import type { ChatMessage, ChatProgress, MessageKey } from '../../shared';
import { ChatMarkdown } from './ChatMarkdown';
import { ReplyBubbles } from './ReplyBubbles';
import { usePacedText } from './use-paced-text';

const toolLabels: Record<string, MessageKey> = {
  'memory.save': 'chat.progress.savingMemory',
  'memory.forget': 'chat.progress.forgettingMemory',
  'memory.edit': 'chat.progress.editingMemory',
  'web.search': 'chat.progress.searching',
  'web.read': 'chat.progress.readingWeb',
  'web.videos': 'chat.progress.readingWeb',
  'math.calculate': 'chat.progress.calculating',
  'workspace.list': 'chat.progress.browsingFiles',
  'workspace.search': 'chat.progress.searchingFiles',
  'workspace.read': 'chat.progress.readingFiles',
  'workspace.write': 'chat.progress.writingFiles',
  'timer.create': 'chat.progress.creatingTimer',
  'time.current': 'chat.progress.checkingTime',
  'calendar.list': 'chat.progress.readingCalendar',
  'calendar.add': 'chat.progress.addingEvent',
  'mail.list': 'chat.progress.readingInbox',
  'mail.read': 'chat.progress.readingMail',
  'browser.open': 'chat.progress.openingPage',
  'browser.look': 'chat.progress.lookingAtPage',
  'browser.click': 'chat.progress.usingPage',
  'browser.type': 'chat.progress.fillingPage',
  'browser.work': 'chat.progress.usingPage',
};

interface ReplyProps {
  message: ChatMessage; progress: ChatProgress | undefined; animate: boolean;
  t(key: string): string; onReveal(): void;
}
export const ChatReply = memo(function ChatReply(props: ReplyProps): JSX.Element {
  if (!props.animate && props.message.status === 'complete' && !props.message.wechatDelivery) return <ReplyBubbles message={props.message} />;
  return <ActiveReply {...props} />;
});

const ActiveReply = ({ message, progress, animate, t, onReveal }: ReplyProps): JSX.Element => {
  const revealed = usePacedText(message.content, animate && message.status === 'streaming');
  const current = message.status === 'streaming'
    ? progress ?? { phase: 'thinking' as const }
    : revealed.pending ? { phase: 'responding' as const } : undefined;
  const key: string | undefined = current === undefined ? undefined : current.phase === 'tool'
    ? toolLabels[current.toolId] ?? 'chat.progress.tool'
    : current.phase === 'preparing' ? 'chat.progress.preparing'
      : current.phase === 'queued' ? 'chat.progress.queued'
        : current.phase === 'awaiting-approval' ? 'chat.progress.awaitingApproval'
          : current.phase === 'recovering' ? 'chat.progress.recovering'
            : current.phase === 'composing' ? 'chat.progress.composing'
      : current.phase === 'responding' ? 'chat.progress.responding' : 'chat.progress.thinking';
  // The list follows a history load once. Only a live reply needs to follow
  // its paced paints; mounting old messages must not scroll once per message.
  useLayoutEffect(() => { if (animate) onReveal(); }, [animate, revealed.text, key, onReveal]);
  return <>
    {message.status === 'complete' && message.wechatDelivery && message.wechatDelivery.status !== 'complete' &&
      <p className="muted">{t(message.wechatDelivery.status === 'partial' ? 'chat.wechatDeliveryPartial' : 'chat.wechatDeliveryPending')}</p>}
    {key === undefined ? null : <p role="status" className="chat-waiting" data-phase={current?.phase === 'tool' ? current.toolId : current?.phase}><span className="typing-dots" aria-hidden="true"><i /><i /><i /></span><span key={key} className="phase-label">{t(key)}</span></p>}
    {message.wechatDelivery?.generated && <details><summary>{t('chat.wechatGeneratedText')}</summary><ChatMarkdown text={message.wechatDelivery.generated} /></details>}
    {message.status === 'complete' && !revealed.pending ? <ReplyBubbles message={message} /> : revealed.text.length === 0 ? null : <ChatMarkdown text={revealed.text} revealing={revealed.pending} />}
  </>;
};
