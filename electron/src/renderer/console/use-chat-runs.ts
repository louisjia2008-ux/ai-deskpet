import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatEvent } from '../../shared';

export interface ChatRun { runId: string; waiting: boolean }
export interface ChatRuns { runs: ReadonlyMap<string, ChatRun>; unread: ReadonlySet<string>; observe(event: ChatEvent): void }

/** Which conversations she is busy in, which of them need the owner, and which got an answer while the owner was elsewhere. */
export const useChatRuns = (viewed: string | null): ChatRuns => {
  const [runs, setRuns] = useState<ReadonlyMap<string, ChatRun>>(() => new Map());
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  // The same facts without waiting for a render, because events can arrive several at a time.
  const live = useRef(new Map<string, ChatRun>());
  // A late state of a finished run must not bring it back.
  const finished = useRef(new Set<string>());
  const viewing = useRef(viewed);
  useLayoutEffect(() => { viewing.current = viewed; }, [viewed]);
  useEffect(() => {
    if (viewed) setUnread(current => { if (!current.has(viewed)) return current; const next = new Set(current); next.delete(viewed); return next; });
  }, [viewed]);
  const observe = useCallback((event: ChatEvent): void => {
    const publish = (): void => setRuns(new Map(live.current));
    if (event.type === 'started' || event.type === 'interaction') {
      const { runId, sessionId } = event.type === 'started' ? event : event.state;
      if (finished.current.has(runId)) return;
      const waiting = event.type === 'interaction' && event.state.approval !== null, known = live.current.get(sessionId);
      // Progress repeats this many times a minute; only a change is worth drawing.
      if (known?.runId === runId && known.waiting === waiting) return;
      live.current.set(sessionId, { runId, waiting }); publish();
    }
    if (event.type === 'finished' || event.type === 'failed') {
      finished.current.add(event.runId);
      const running = [...live.current].find(([, run]) => run.runId === event.runId)?.[0];
      if (running !== undefined) { live.current.delete(running); publish(); }
      // A background result arrives as a finished message of a run that never showed here.
      const sessionId = event.type === 'finished' ? event.message.sessionId : running;
      if (sessionId === undefined) return;
      if (sessionId !== viewing.current && !(event.type === 'finished' && event.message.status === 'cancelled'))
        setUnread(current => new Set([...current, sessionId]));
    }
  }, []);
  return { runs, unread, observe };
};
