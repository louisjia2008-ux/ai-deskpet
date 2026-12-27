import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentRef, CSSProperties, JSX } from 'react';
import type { ModelBox } from '../live2d';
import { MicrophoneButton } from '../console/MicrophoneButton';
import { motionMs } from '../motion';

const FADE_MS = 600;
const HOLD_GRACE_MS = 8_000;
// Space above her head the bubble needs before it sits there rather than under her face.
const ABOVE_ROOM = 120;

/** Over her head when the window has room there, else just under the face; never on it. */
export const bubblePlacement = (box: ModelBox | null | undefined): { above: boolean; style: CSSProperties } | null => {
  if (!box) return null;
  if (box.top >= ABOVE_ROOM) return { above: true, style: { top: 'auto', bottom: box.viewHeight - box.top + 10, '--bubble-room': `${Math.round(box.top - 80)}px` } as CSSProperties };
  // A full-body model has its face in the top third of its height.
  return { above: false, style: { top: Math.max(36, box.top + box.height * 0.32) } };
};

// Drafts survive a replaced or closed bubble in this overlay. Never write a transcript to disk until sent.
const voiceDrafts = new Map<string, string>();

export const SpeechBubble = ({ zh = false, text, revision, expiresAt, closeLabel, sessionId, replyLabel, model, settled = false, typing = false, onDismiss }: {
  /** The box at her feet is open and has its own microphone. */
  typing?: boolean;
  /** The words were already on screen while she was saying them, so the bubble does not enter again. */
  settled?: boolean; zh?: boolean; text: string; revision: number; expiresAt: string | null | undefined; closeLabel: string; sessionId?: string | null | undefined; replyLabel?: string; model?: ModelBox | null; onDismiss(): void;
}): JSX.Element | null => {
  // Reading it (pointer over it, or keyboard focus inside) holds the bubble; leaving gives a few more seconds.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const draftKey = sessionId ?? 'desktop-voice';
  const [draft, setDraft] = useState(() => voiceDrafts.get(draftKey) ?? '');
  const [recording, setRecording] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const setTranscript = (value: string): void => {
    if (value) voiceDrafts.set(draftKey, value); else voiceDrafts.delete(draftKey);
    setDraft(value);
  };
  const send = async (content: string): Promise<void> => {
    if (!content.trim() || inFlight.current) return;
    inFlight.current = true;
    // The host publishes a new bubble before resolving the send. Its composer must start empty.
    voiceDrafts.delete(draftKey);
    setSending(true);
    setError('');
    try {
      const result = await window.deskpet.character.replyToBubble(revision, content.trim());
      setDraft('');
      if (result === 'failed') setError(zh ? '消息已发送，但回复未完成。' : 'Message sent, but the reply did not finish.');
    } catch {
      if (!voiceDrafts.has(draftKey)) voiceDrafts.set(draftKey, content);
      setError(zh ? '发送未确认，草稿已保留。' : 'Sending was not confirmed. Your draft is saved.');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  const held = hovered || focused || recording || sending || !!draft || !!error;
  const [deadline, setDeadline] = useState(() => {
    const parsed = expiresAt === undefined || expiresAt === null ? NaN : Date.parse(expiresAt);
    return Number.isFinite(parsed) ? parsed : Date.now() + 60_000;
  });
  const [fading, setFading] = useState(Date.now() >= deadline);
  const [hidden, setHidden] = useState(Date.now() >= deadline + FADE_MS);
  const dismissed = useRef(false);
  const [opening, setOpening] = useState(false);
  // Closing hands back the pointer and focus at once, then the line goes back into her before it is removed.
  const [leaving, setLeaving] = useState(false);
  const pendingClose = useRef<number | null>(null);
  const close = useCallback((): void => {
    pendingClose.current = null;
    setHidden(true);
    void window.deskpet.character.dismissBubble(revision).catch(() => undefined);
  }, [revision]);
  const dismiss = useCallback((animate = true): void => {
    if (dismissed.current) return;
    dismissed.current = true;
    onDismiss();
    const exit = animate ? motionMs('--motion-exit') : 0;
    if (exit <= 0) { close(); return; }
    setLeaving(true);
    pendingClose.current = window.setTimeout(close, exit);
  }, [onDismiss, close]);
  // Replaced by a newer line mid-exit: the close still reaches the host.
  useEffect(() => () => {
    if (pendingClose.current === null) return;
    window.clearTimeout(pendingClose.current);
    void window.deskpet.character.dismissBubble(revision).catch(() => undefined);
  }, [revision]);

  const element = useRef<ComponentRef<'div'>>(null);
  useEffect(() => {
    if (held || opening) { setFading(false); return; }
    // The fade lasts as long as the page shows it when it starts (shorter with reduced motion), and the line is gone
    // when it ends.
    let expire: number | undefined;
    const fade = window.setTimeout(() => {
      setFading(true);
      const fadeMs = motionMs('--bubble-fade', element.current ?? document.documentElement) || FADE_MS;
      expire = window.setTimeout(() => dismiss(false), Math.max(0, deadline + fadeMs - Date.now()));
    }, Math.max(0, deadline - Date.now()));
    return () => { window.clearTimeout(fade); if (expire !== undefined) window.clearTimeout(expire); };
  }, [deadline, dismiss, held, opening]);
  const extend = (): void => setDeadline(current => Math.max(current, Date.now() + HOLD_GRACE_MS));

  if (hidden) return null;
  const placement = bubblePlacement(model);
  // Expand only after release. Moving a short bubble under her face while the mouse is held
  // makes the native window relinquish the pointer before the recording can finish.
  const expanded = !!draft || sending || !!error;
  const above = placement?.above && (!expanded || (model?.top ?? 0) >= 280);
  const position = above ? placement.style : placement?.above && model ? { top: Math.max(36, model.top + model.height * .32) } : placement?.style;
  return <div ref={element} className={`speech-bubble${above ? ' is-above' : ''}${settled ? ' is-settled' : ''}${leaving ? ' is-leaving' : fading ? ' is-fading' : ''}`} style={position}
    role={leaving ? undefined : 'status'} aria-hidden={leaving || undefined} inert={leaving}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => { setHovered(false); extend(); }}
    onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(false); extend(); } }}>
    <div className="speech-bubble-text">{text}</div>
    <div className="bubble-voice-actions">
      {typing && !recording && !draft ? null : <MicrophoneButton zh={zh} disabled={sending || leaving} onBusyChange={setRecording} onResult={(text, autoSend) => {
        if (!text.trim()) return;
        setError('');
        const previous = voiceDrafts.get(draftKey) ?? '';
        const next = previous.trim() ? `${previous}\n${text}` : text;
        setTranscript(next);
        if (!previous.trim() && autoSend) void send(next);
      }} />}
    {sessionId && <button type="button" className="speech-bubble-reply" disabled={opening} onClick={() => {
      setOpening(true);
      void window.deskpet.chat.openSession(sessionId).then(() => dismiss()).catch(() => setOpening(false));
    }}>{replyLabel}</button>}
    </div>
    {draft && !sending && <div className="bubble-voice-draft">
      <textarea rows={2} aria-label={zh ? '语音草稿' : 'Voice draft'} value={draft} onChange={event => setTranscript(event.target.value)} />
      <div><button type="button" disabled={recording || !draft.trim()} onClick={() => void send(draft)}>{zh ? '发送' : 'Send'}</button>
      <button type="button" disabled={recording} onClick={() => { setTranscript(''); setError(''); }}>{zh ? '丢弃' : 'Discard'}</button></div>
    </div>}
    {sending && <small>{zh ? '正在等她回复…' : 'Waiting for her reply…'}</small>}
    {error && <small role="alert">{error}</small>}
    <button type="button" className="speech-bubble-close" aria-label={closeLabel} title={closeLabel} onClick={() => dismiss()}>×</button>
  </div>;
};
