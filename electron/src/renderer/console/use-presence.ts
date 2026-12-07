import { useEffect, useState } from 'react';
import { motionMs } from '../motion';

/**
 * Keeps the last value rendered for one exit after it becomes null, so a closing layer can leave the way it came.
 * `leaving` is true during that exit: the caller removes interaction and focus at once. With no exit duration
 * (reduced motion, tests), it goes on the next commit.
 */
export const usePresence = <T,>(value: T | null, token = '--motion-exit'): { value: T | null; leaving: boolean } => {
  const [last, setLast] = useState<T | null>(value);
  if (value !== null && value !== last) setLast(value);
  useEffect(() => {
    if (value !== null || last === null) return;
    const exit = motionMs(token);
    if (exit <= 0) { setLast(null); return; }
    const timer = window.setTimeout(() => setLast(null), exit);
    return () => window.clearTimeout(timer);
  }, [value, last, token]);
  return { value: value ?? last, leaving: value === null && last !== null };
};
