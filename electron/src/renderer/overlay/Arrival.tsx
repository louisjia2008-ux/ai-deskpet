import type { CSSProperties, JSX } from 'react';

import type { ModelBox } from '../live2d';

/** How long the arrival runs, from the falling star to the last twinkle. */
export const ARRIVAL_MS = 2600;

type Spark = { dx: number; dy: number; turn: number; delay: number; size: number; tone: 'sky' | 'pink' | 'gold' | 'white'; star: boolean };

// A fixed burst: the same every launch, spread evenly with a little jitter so it does not look mechanical.
const SPARKS: readonly Spark[] = Array.from({ length: 16 }, (_, index) => {
  const angle = (index / 16) * Math.PI * 2 + (index % 3) * 0.17;
  const reach = 120 + ((index * 37) % 95);
  const tones = ['sky', 'pink', 'gold', 'white'] as const;
  return {
    dx: Math.round(Math.cos(angle) * reach), dy: Math.round(Math.sin(angle) * reach * 0.8 - 18),
    turn: (index % 2 === 0 ? 1 : -1) * (90 + index * 11), delay: (index % 4) * 30,
    size: index % 5 === 0 ? 18 : index % 2 === 0 ? 12 : 8, tone: tones[index % 4]!, star: index % 3 !== 1,
  };
});

// Twinkles that stay a moment around her once she is here.
const TWINKLES: readonly { x: number; y: number; delay: number; size: number }[] = [
  { x: -96, y: -120, delay: 1150, size: 12 }, { x: 104, y: -70, delay: 1320, size: 9 },
  { x: -118, y: 40, delay: 1480, size: 8 }, { x: 92, y: 96, delay: 1600, size: 11 }, { x: 12, y: -178, delay: 1740, size: 7 },
];

const vars = (values: Record<string, string | number>): CSSProperties => values as CSSProperties;

/** The companion arriving on the desktop at launch: a falling star, a burst of light where she stands, then her. */
export const Arrival = ({ box }: { box: ModelBox | null }): JSX.Element => {
  // Centre of her figure; before the layout is known, the middle of the window.
  const centre = box ? box.top + box.height * 0.46 : null;
  return (
    <div className="arrival" aria-hidden="true" style={centre === null ? undefined : vars({ '--arrival-y': `${Math.round(centre)}px` })}>
      <div className="arrival-meteor"><i className="arrival-trail" /><svg className="arrival-star" viewBox="-12 -12 24 24"><path d="M0-11C1-3 3-1 11 0C3 1 1 3 0 11C-1 3-3 1-11 0C-3-1-1-3 0-11Z" /></svg></div>
      <i className="arrival-bloom" />
      <i className="arrival-ring" />
      <i className="arrival-ring arrival-ring-late" />
      {SPARKS.map((spark, index) => (
        <i key={index} className={`arrival-spark tone-${spark.tone}${spark.star ? ' is-star' : ''}`}
          style={vars({ '--dx': `${spark.dx}px`, '--dy': `${spark.dy}px`, '--turn': `${spark.turn}deg`, '--delay': `${spark.delay}ms`, '--size': `${spark.size}px` })} />
      ))}
      {TWINKLES.map((twinkle, index) => (
        <i key={`t${index}`} className="arrival-twinkle"
          style={vars({ '--x': `${twinkle.x}px`, '--y': `${twinkle.y}px`, '--delay': `${twinkle.delay}ms`, '--size': `${twinkle.size}px` })} />
      ))}
    </div>
  );
};
