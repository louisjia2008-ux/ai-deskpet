import { useEffect, useState } from 'react';

/** True once something has kept the owner waiting for a noticeable time. Quick work never flashes a message. */
export const useSlow = (waiting: boolean, after = 400): boolean => {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), after);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [waiting, after]);
  return waiting && slow;
};
