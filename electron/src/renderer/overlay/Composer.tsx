import { useEffect, useRef, useState } from 'react';
import type { ComponentRef, JSX, KeyboardEvent } from 'react';
import { ArrowUp, Stop } from '@phosphor-icons/react';
import { MicrophoneButton } from '../console/MicrophoneButton';

// Closing the box keeps what was typed for the next time it opens. It is never written to disk before it is sent.
let kept = '';

/** Where the owner types to her on the desktop, at her feet. */
export const Composer = ({ zh, busy, onClose }: { zh: boolean; busy: boolean; onClose(): void }): JSX.Element => {
  const [draft, setDraft] = useState(kept);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const field = useRef<ComponentRef<'textarea'>>(null);
  const working = busy || sending;
  const change = (value: string): void => { kept = value; setDraft(value); setError(''); };

  useEffect(() => {
    const focus = (): void => field.current?.focus();
    focus();
    // The window may get the keyboard a moment after the box is drawn.
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, []);
  useEffect(() => {
    // Clicking back into other work puts an empty box away. Words not sent yet stay in view.
    const leave = (): void => { if (!kept.trim() && !recording) onClose(); };
    window.addEventListener('blur', leave);
    return () => window.removeEventListener('blur', leave);
  }, [onClose, recording]);

  const send = async (text: string): Promise<void> => {
    const content = text.trim();
    if (!content || working) return;
    change('');
    setSending(true);
    try {
      if (await window.deskpet.character.say(content) === 'failed') throw new Error('chat.runFailed');
    } catch (cause) {
      // Give the words back, unless something new is already being typed.
      if (!kept.trim()) change(content);
      setError(String(cause).includes('chat.turnBusy')
        ? (zh ? '她还在回上一句，等她说完再发。' : 'She is still answering. Send this when she finishes.')
        : (zh ? '这次没说成，你写的还在。' : 'That did not go through. Your words are still here.'));
    } finally { setSending(false); }
  };
  const key = (event: KeyboardEvent<ComponentRef<'textarea'>>): void => {
    // Enter and Escape belong to the input method while it is choosing characters.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(draft); }
  };
  const label = zh ? '跟她说句话' : 'Say something to her';
  return <div className="desk-composer">
    <textarea ref={field} rows={1} value={draft} aria-label={label} placeholder={`${label}…`} maxLength={32_000} spellCheck={false}
      onChange={event => change(event.target.value)} onKeyDown={key} />
    <div className="desk-composer-actions">
      <MicrophoneButton zh={zh} compact disabled={working} onBusyChange={setRecording} onResult={(text, autoSend) => {
        if (!text.trim()) return;
        const next = kept.trim() ? `${kept}\n${text}` : text;
        change(next);
        if (next === text && autoSend) void send(next);
      }} />
      {working
        ? <button type="button" className="desk-composer-send" aria-label={zh ? '停下' : 'Stop'} title={zh ? '停下' : 'Stop'} onClick={() => void window.deskpet.character.stopTalking()}><Stop size={14} weight="fill" /></button>
        : <button type="button" className="desk-composer-send" aria-label={zh ? '发送' : 'Send'} title={zh ? '发送' : 'Send'} disabled={!draft.trim() || recording} onClick={() => void send(draft)}><ArrowUp size={16} weight="bold" /></button>}
    </div>
    {error && <p role="alert">{error} <button type="button" onClick={() => void window.deskpet.app.showConsole()}>{zh ? '打开控制台看看' : 'Open the console'}</button></p>}
  </div>;
};
