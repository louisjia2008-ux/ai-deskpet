import { useCallback, useEffect, useState } from 'react';
import type { ResearchTasksApi, ResearchTaskView } from '../../shared/research-tasks';

export interface ResearchTasksState { tasks: ResearchTaskView[]; failed: boolean; loaded: boolean; reload(): void }

/** Every background task she has been given, kept current by the host. */
export const useResearchTasks = (api: Pick<ResearchTasksApi, 'list' | 'onChanged'> | undefined): ResearchTasksState => {
  const [tasks, setTasks] = useState<ResearchTaskView[]>([]), [failed, setFailed] = useState(false), [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(current => current + 1), []);
  useEffect(() => {
    if (!api) return;
    let live = true, sequence = 0;
    const read = (): void => {
      const current = ++sequence;
      void api.list().then(items => { if (live && current === sequence) { setTasks(items); setFailed(false); setLoaded(true); } })
        .catch(() => { if (live && current === sequence) setFailed(true); });
    };
    read();
    const stop = api.onChanged(read);
    return () => { live = false; stop(); };
  }, [api, revision]);
  return { tasks, failed, loaded, reload };
};
