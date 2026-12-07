import { useLayoutEffect, useRef } from 'react';
import type { ComponentRef, JSX, ReactNode } from 'react';
import { motionMs } from '../motion';

/** CSS anchors follow resize and wrapping directly. Only a change of selection
 * travels: start at the pill's current on-screen position, even mid-transition. */
export const TabStrip = ({ selection, children, className = 'memory-tabs', label }: {
  selection: string; children: ReactNode; className?: string; label?: string;
}): JSX.Element => {
  const strip = useRef<ComponentRef<'div'>>(null);
  const marker = useRef<ComponentRef<'span'>>(null);
  useLayoutEffect(() => {
    const root = strip.current!, pill = marker.current!;
    const tab = root.querySelector<HTMLButtonElement>('[aria-selected=true]');
    const previous = root.querySelector('[data-tab-anchor]');
    if (previous === tab) return;
    const start = previous && pill.getBoundingClientRect();
    pill.getAnimations?.().forEach(animation => animation.cancel());
    previous?.removeAttribute('data-tab-anchor');
    tab?.setAttribute('data-tab-anchor', '');
    if (!start?.width || !tab) return;
    const end = pill.getBoundingClientRect();
    const duration = motionMs('--motion-change', root);
    if (!duration || !end.width || !end.height) return;
    // Across wrapped rows a fade is clearer than crossing unrelated controls.
    const from = Math.abs(start.y - end.y) > end.height / 2 ? { opacity: 0 } : {
      transform: `translateX(${start.x - end.x}px) scaleX(${start.width / end.width})`,
    };
    pill.animate([from, { opacity: 1, transform: 'none' }], {
      duration, easing: window.getComputedStyle(root).getPropertyValue('--motion-ease-out').trim(),
    });
  }, [selection]);
  return <div ref={strip} className={`tab-strip ${className}`} role="tablist" aria-label={label}>
    <span className="tab-highlight" ref={marker} aria-hidden="true" />{children}
  </div>;
};
