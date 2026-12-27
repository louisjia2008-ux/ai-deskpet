import { useLayoutEffect, useRef } from 'react';
import type { ComponentRef, JSX } from 'react';
import type { CompanionTalk } from '../../shared';
import type { ModelBox } from '../live2d';
import { bubblePlacement } from './SpeechBubble';

/** Her answer while it is still coming. The finished one takes its place as an ordinary speech bubble. */
export const TalkBubble = ({ zh, talk, model }: { zh: boolean; talk: CompanionTalk; model: ModelBox | null }): JSX.Element => {
  const text = useRef<ComponentRef<'div'>>(null);
  // Follow the newest line unless the owner scrolled up to read.
  const following = useRef(true);
  useLayoutEffect(() => {
    const element = text.current;
    if (element !== null && following.current) element.scrollTop = element.scrollHeight;
  }, [talk.text]);
  const placement = bubblePlacement(model);
  const note = talk.stage === 'approval' ? (zh ? '这一步要你点头才能继续。' : 'This step needs your permission.')
    : talk.stage === 'working' ? (zh ? '在帮你查，等一下下…' : 'Looking into it…') : null;
  return <div className={`speech-bubble is-talking${placement?.above ? ' is-above' : ''}`} style={placement?.style} role="status">
    {talk.text && <div ref={text} className="speech-bubble-text" onScroll={event => {
      const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
      following.current = scrollHeight - scrollTop - clientHeight < 24;
    }}>{talk.text}</div>}
    {note !== null ? <small>{note}</small>
      : !talk.text && <span className="talk-dots" aria-label={zh ? '她在想' : 'She is thinking'}><i /><i /><i /></span>}
    {talk.stage === 'approval' && <button type="button" className="speech-bubble-reply" onClick={() => void window.deskpet.chat.openSession(talk.sessionId)}>{zh ? '去看看' : 'Take a look'}</button>}
  </div>;
};
