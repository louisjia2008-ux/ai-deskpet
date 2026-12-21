import type { JSX } from 'react';

// Edge refraction and a separate sharp content layer follow the approach in
// https://github.com/rdev/liquid-glass-react. The small vector maps are local.
const axisMap = (vertical: boolean): string => {
  const channel = vertical ? '0, 128, 0' : '128, 0, 0';
  const high = vertical ? '0, 255, 0' : '255, 0, 0';
  const image = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
    <defs><linearGradient id="axis" x2="${vertical ? '0%' : '100%'}" y2="${vertical ? '100%' : '0%'}">
      <stop offset="0" stop-color="rgb(${high})"/>
      <stop offset=".12" stop-color="rgb(${channel})"/>
      <stop offset=".88" stop-color="rgb(${channel})"/>
      <stop offset="1" stop-color="rgb(0, 0, 0)"/>
    </linearGradient></defs>
    <rect width="128" height="128" fill="url(#axis)"/>
  </svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(image);
};

const horizontalMap = axisMap(false);
const verticalMap = axisMap(true);

/** Only the chrome's backdrop passes through this filter. Text and controls
 * remain on their own sharp layer, including during scrolling. */
export function LiquidGlassDefinitions(): JSX.Element {
  return <svg className="liquid-glass-definitions" width="0" height="0" aria-hidden="true" focusable="false">
    <defs>
      <filter id="deskpet-liquid-refraction" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feImage href={horizontalMap} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="horizontal" />
        <feImage href={verticalMap} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="vertical" />
        <feComposite in="horizontal" in2="vertical" operator="arithmetic" k2="1" k3="1" result="edge-map" />
        <feDisplacementMap in="SourceGraphic" in2="edge-map" scale="12" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  </svg>;
}
