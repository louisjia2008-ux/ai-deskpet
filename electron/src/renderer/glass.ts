import type { CSSProperties } from 'react';

export const glassRefractionFilter = (percent: number): string =>
  percent === 0 ? 'none' : 'url(#deskpet-liquid-refraction) var(--glass-frost)';

export const glassStyle = (percent: number): CSSProperties => ({
  '--glass-transmission': `${percent}%`,
  '--glass-filter': percent === 0 ? 'none' : 'var(--glass-frost)',
  '--glass-refraction': glassRefractionFilter(percent),
} as CSSProperties);
