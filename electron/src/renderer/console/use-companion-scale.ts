import { useSyncExternalStore } from 'react';

interface ScaleIntent { value: number; revision: number }
interface ScaleSnapshot { draft: number | null; failed: boolean }

// Look can unmount while Chat stays mounted but hidden. Both sliders therefore
// share the queue and newest intent, independently of either component's life.
const listeners = new Set<() => void>();
let snapshot: ScaleSnapshot = { draft: null, failed: false };
let revision = 0;
let pending: ScaleIntent | null = null;
let writing = false;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = (): ScaleSnapshot => snapshot;
const publish = (next: ScaleSnapshot): void => {
  snapshot = next;
  for (const listener of listeners) listener();
};

const change = async (value: number): Promise<void> => {
  pending = { value, revision: ++revision };
  publish({ draft: value, failed: false });
  if (writing) return;
  writing = true;
  try {
    while (pending !== null) {
      const next = pending;
      pending = null;
      let failed = false;
      try { await window.deskpet.character.setScale(next.value); }
      catch { failed = true; }
      // An older response must neither clear a newer draft nor report its error
      // against a newer operation. The loop will save the newest pending value.
      if (next.revision === revision) publish({ draft: null, failed });
    }
  } finally { writing = false; }
};

export const useCompanionScale = (saved: number) => {
  const current = useSyncExternalStore(subscribe, getSnapshot);
  return { scale: current.draft ?? saved, change, failed: current.failed };
};
