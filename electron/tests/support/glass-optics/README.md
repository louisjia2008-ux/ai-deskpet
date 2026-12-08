# Browser-only optics lifecycle regression

`glass-optics.spec.ts` transpiles only `glass-optics.ts` and `glass-optics-map.ts` using the existing TypeScript dependency and loads the five production renderer stylesheets. It imports no application entry, Electron launcher, bridge, account or model, and the context is offline. Content and menus are synthetic.

It exercises real Chromium ResizeObserver, MutationObserver, image decoding and DOM rendering. Accessibility preferences and platform material markers are browser emulations. The material marker cases prove that shared optics do not depend on macOS; they do not establish Windows/Linux device acceptance. The tests assert lifecycle, foreground-filter separation, bounded texture dimensions, no history-driven work, trailing resize debounce, owned cleanup and stable fallbacks. They do not prove optical displacement from `CSS.supports` or controller self-reports; an independent screenshot-coordinate oracle is required for that.

`snapshot().retainedPixels` reports current and pending normal-map geometry only. It is not peak CPU/GPU memory: it omits caustics, decoder/backing buffers and the one-frame retiring filter. Each retained map is capped at 250,000 pixels and selection at eight visible surfaces; temporary resize transition resources are not an aggregate peak-budget claim.

Run the single spec with the existing Playwright test runner in a fresh browser profile. For protected acceptance, supply the already-reviewed launcher/environment and OS sandbox; do not replace HOME, read a personal browser profile or launch the product.
