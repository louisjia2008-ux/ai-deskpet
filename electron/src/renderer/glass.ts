import type { CSSProperties } from 'react';

export const glassStyle = (percent: number): CSSProperties => ({
  '--glass-transmission': `${percent}%`,
  '--glass-filter': percent === 0 ? 'none' : 'var(--glass-frost)',
} as CSSProperties);
