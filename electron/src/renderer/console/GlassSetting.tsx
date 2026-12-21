import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, JSX } from 'react';
import { glassRefractionFilter } from '../glass';

export const GlassSetting = ({ percent, t }: { percent: number; t(key: string): string }): JSX.Element => {
  const range = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (draft === null && range.current) range.current.value = String(percent);
  }, [draft, percent]);

  useLayoutEffect(() => {
    const input = range.current!;
    const shell = input.closest<HTMLElement>('.app-shell')!;
    let pending: number | null = null;
    let revision = 0;
    let mounted = true;
    const clearPreview = (): void => {
      shell.style.removeProperty('--preview-transmission');
      shell.style.removeProperty('--preview-filter');
      shell.style.removeProperty('--preview-refraction');
    };
    // Native input follows the thumb; native change commits a gesture (including
    // keyboard and assistive input). Dragging never reloads the chat or writes per pixel.
    const preview = (): void => {
      pending = input.valueAsNumber;
      revision++;
      setDraft(pending); setFailed(false);
      shell.style.setProperty('--preview-transmission', `${pending}%`);
      shell.style.setProperty('--preview-filter', pending === 0 ? 'none' : 'var(--glass-frost)');
      shell.style.setProperty('--preview-refraction', glassRefractionFilter(pending));
    };
    const commit = (): void => {
      const value = pending ?? input.valueAsNumber;
      pending = null;
      const change = ++revision;
      void window.deskpet.app.setGlassTransparency(value).catch(() => {
        if (mounted && change === revision) setFailed(true);
      }).finally(() => {
        if (mounted && change === revision) { clearPreview(); setDraft(null); }
      });
    };
    input.addEventListener('input', preview);
    input.addEventListener('change', commit);
    return () => {
      mounted = false;
      if (pending !== null) commit();
      clearPreview();
      input.removeEventListener('input', preview);
      input.removeEventListener('change', commit);
    };
  }, []);

  return <div className="setting-row glass-setting">
    <div className="setting-label"><label htmlFor="glass-transparency">{t('settings.glass')}</label>
      <p id="glass-help" className="muted"><span>{t('settings.glassHelp')}</span><span className="glass-system-note">{t('settings.glassSystem')}</span></p>
      {failed && <p className="inline-error" role="alert">{t('settings.glassFailed')}</p>}
    </div>
    <div className="setting-control">
      <input id="glass-transparency" ref={range} type="range" min="0" max="100" step="1" defaultValue={percent}
        style={{ '--range-progress': `${draft ?? percent}%` } as CSSProperties}
        aria-valuetext={`${draft ?? percent}%`} aria-describedby="glass-help" />
      <span aria-hidden="true">{draft ?? percent}%</span>
    </div>
  </div>;
};
