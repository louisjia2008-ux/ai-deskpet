import { Application, Point, Rectangle, ShaderSystem } from 'pixi.js';
import type { Renderer } from 'pixi.js';
import type { Live2DModel as Live2DModelInstance } from 'pixi-live2d-display';
import { install } from '@pixi/unsafe-eval';

import { loadCubismCore } from './core-loader';
import { rankMotionGroups } from './semantic-action';
import { modelPartNames, namedRegion, touchMeshes, type TouchRegion } from './touch-regions';
import { visiblePixelBounds } from './preview-frame';
import { expressionForMood } from '../../shared/character-reactions';
import type { CharacterMood, CompanionAudience } from '../../shared/character-reactions';

install({ ShaderSystem });

interface FacialExpression {
  doUpdateParameters(model: unknown, now: number, weight: number, entry?: unknown): void;
}

interface InternalMotionManager {
  definitions?: Record<string, unknown[]>;
  startRandomMotion(group: string, priority?: number): Promise<boolean>;
  stopAllMotions(): void;
  expressionManager?: {
    resetExpression(): void; currentExpression: unknown; defaultExpression: unknown; reserveExpressionIndex: number;
    definitions?: Array<{ Name: string }>;
    loadExpression?(index: number): Promise<FacialExpression | undefined>;
  };
}

interface InternalModel {
  settings?: { url: string; json?: { FileReferences?: { DisplayInfo?: string } } };
  motionManager?: InternalMotionManager;
  getDrawableIDs?(): string[];
  getDrawableVertices?(index: number): Float32Array;
  coreModel?: { getModel?(): Parameters<typeof touchMeshes>[0]; getDrawableOpacity(index: number): number; addParameterValueById?(id: string, value: number): void; setParameterValueById?(id: string, value: number): void };
  localTransform?: { a: number; b: number; c: number; d: number; tx: number; ty: number };
  focusController?: { x: number; y: number; focus(x: number, y: number): void };
  on?(event: 'beforeModelUpdate', listener: () => void): void;
}

// pixi-live2d-display 0.4 exposes its expression loader at runtime but marks it
// protected in TypeScript. Keep that version-specific bridge in this adapter.
const modelInternals = (model: Live2DModelInstance): InternalModel => model.internalModel as unknown as InternalModel;

const validateModelUrl = (source: string): void => {
  const url = new URL(source);
  if (url.protocol !== 'deskpet:' || url.hostname !== 'managed' || !url.pathname.startsWith('/models/')) {
    throw new Error('Live2D models must load from validated managed storage.');
  }
};

// She stays on screen all day. Her idle drift is slow enough for 30 frames a second on any display;
// anything the owner is touching or listening to gets 60. Computing her shape is nearly all of the cost,
// so while nobody uses the Mac she is drawn half as often, and behind a locked screen not at all.
const AWAY_FPS = 15;
const CALM_FPS = 30;
const LIVELY_FPS = 60;

/** Where the fitted model is drawn, in CSS pixels from the top of the view. */
export type ModelBox = { top: number; height: number; viewHeight: number };

export class Live2DHost {
  readonly #canvas: HTMLCanvasElement;
  #app: Application | null = null;
  #model: Live2DModelInstance | null = null;
  #generation = 0;
  #scale = 1;
  #bounds: Rectangle | null = null;
  #actions: Promise<boolean> = Promise.resolve(false);
  #refitAfterExpression = 0;
  #reactionRequest = 0;
  #speaking = false;
  #voice: (() => number | null) | null = null;
  #mouth = 0;
  #lifeMs = 0;
  #touchMeshes: ReturnType<typeof touchMeshes> = { head: [], mascot: [] };
  #touch: { region: 'head' | 'mascot'; start: number; direction: number } | null = null;
  // Read on every frame, so turning the system setting on stops the drift at once.
  readonly #reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  get #reducedMotion(): boolean { return this.#reducedMotionQuery?.matches === true; }
  #reaction: { name: string; expression: FacialExpression; elapsed: number; remainingMs: number | null } | null = null;
  #lastReactionAt = -Infinity;
  #livelyUntil = 0;
  #audience: CompanionAudience = 'here';
  #lastFrameAt = -Infinity;
  #frameTimer = 0;
  #frameRequest = 0;
  #probe: { x: number; y: number; report(inside: boolean): void } | null = null;
  #hovered: { x: number; y: number } | null = null;

  constructor(canvas: HTMLCanvasElement, private readonly onLayout?: (box: ModelBox) => void) {
    this.#canvas = canvas;
  }

  async load(coreUrl: string, modelUrl: string): Promise<void> {
    validateModelUrl(modelUrl);
    const generation = ++this.#generation;
    this.#release();
    await loadCubismCore(coreUrl);
    if (generation !== this.#generation) return;
    const { Live2DModel } = await import('pixi-live2d-display/cubism4');
    if (generation !== this.#generation) return;
    // Frames are paced below; the built-in ticker would redraw on every display refresh.
    const app = new Application({ view: this.#canvas, autoStart: false, resizeTo: this.#canvas.parentElement ?? window, backgroundAlpha: 0, antialias: true, autoDensity: true, resolution: window.devicePixelRatio });
    this.#app = app;
    try {
      // Own the update loop so it stops with this host, including cancelled loads.
      const model = await Live2DModel.from(modelUrl, { autoInteract: false, autoUpdate: false });
      if (generation !== this.#generation) {
        model.destroy({ children: true });
        return;
      }
      app.stage.addChild(model);
      this.#model = model;
      this.#bounds = this.#measureBounds(model);
      const internal = modelInternals(model);
      const tree = internal.coreModel?.getModel?.();
      if (tree) {
        // A newly imported model moves out of staging as soon as load() resolves.
        const names = await modelPartNames(modelUrl, internal.settings?.json?.FileReferences?.DisplayInfo).catch(() => null);
        if (generation !== this.#generation) return;
        this.#touchMeshes = touchMeshes(tree, names);
      }
      // In Snow Neko's neutral pose the crown companion is drawn in the back-hair
      // part. These three meshes follow its actual position throughout a head turn.
      if (/\/snow(?:%20| )neko\.model3\.json$/iu.test(modelUrl)) {
        internal.getDrawableIDs?.().forEach((id, index) => {
          if (['ArtMesh276', 'ArtMesh277', 'ArtMesh278'].includes(id)) this.#touchMeshes.mascot.push(index);
        });
      }
      internal.on?.('beforeModelUpdate', () => {
        // The SDK has applied the persistent expression. Layer only the
        // temporary face before drawing, then its normal parameter restore
        // removes this layer each frame. The expression queue stays untouched.
        const reaction = this.#reaction;
        if (reaction !== null) {
          const weight = Math.max(0, Math.min(1, reaction.elapsed / 350, (reaction.remainingMs ?? 800) / 800));
          reaction.expression.doUpdateParameters(internal.coreModel, 0, weight);
        }
        this.#animateLife(internal);
        this.#animateTouch(internal);
        const focus = internal.focusController;
        const gaze = focus === undefined ? undefined : `${focus.x.toFixed(3)},${focus.y.toFixed(3)}`;
        if (gaze !== undefined && this.#canvas.dataset.gaze !== gaze) this.#canvas.dataset.gaze = gaze;
      });
      app.ticker.add(() => {
        this.#lifeMs += app.ticker.deltaMS;
        if (this.#reaction !== null) {
          this.#reaction.elapsed += app.ticker.deltaMS;
          if (this.#reaction.remainingMs !== null) this.#reaction.remainingMs -= app.ticker.deltaMS;
          if (this.#reaction.remainingMs !== null && this.#reaction.remainingMs <= 0) {
            this.#reaction = null;
            delete this.#canvas.dataset.reaction;
          }
        }
        model.update(app.ticker.deltaMS);
        if (this.#refitAfterExpression > 0) {
          this.#refitAfterExpression -= app.ticker.deltaMS;
          if (this.#refitAfterExpression <= 0) {
            this.#bounds = this.#measureBounds(model);
            this.fit();
          }
        }
      });
      this.fit();
      this.#nextFrame();
    } catch (error) {
      if (generation === this.#generation) this.#release();
      throw error;
    }
  }

  /** Draw smoothly for a while: something the owner did or hears is moving her. */
  #stir(ms: number): void { this.#livelyUntil = Math.max(this.#livelyUntil, window.performance.now() + ms); }

  get #frameInterval(): number {
    const lively = window.performance.now() < this.#livelyUntil || this.#touch !== null || (this.#voice?.() ?? null) !== null;
    return 1_000 / (lively ? LIVELY_FPS : this.#audience === 'here' ? CALM_FPS : AWAY_FPS);
  }

  setAudience(audience: CompanionAudience): void {
    if (audience === this.#audience) return;
    this.#audience = audience;
    // Coming back must not wait for a slow frame that is already scheduled.
    if (this.#app !== null && this.#model !== null) this.#nextFrame();
  }

  #nextFrame(): void {
    window.clearTimeout(this.#frameTimer);
    window.cancelAnimationFrame(this.#frameRequest);
    if (this.#audience === 'gone') return;
    // Sleep through the refreshes in between, then line up with the display again.
    this.#frameTimer = window.setTimeout(() => { this.#frameRequest = window.requestAnimationFrame(this.#frame); }, Math.max(0, this.#frameInterval - 14));
  }

  readonly #frame = (now: number): void => {
    const app = this.#app;
    if (app === null || this.#model === null) return;
    if (now - this.#lastFrameAt < this.#frameInterval - 4) { this.#frameRequest = window.requestAnimationFrame(this.#frame); return; }
    this.#lastFrameAt = now;
    app.ticker.update(now);
    const probe = this.#probe;
    this.#probe = null;
    // The frame just drawn is still in the buffer here, so a hover test costs no second drawing.
    if (probe !== null) {
      const inside = this.#opaqueAt(probe.x, probe.y);
      if (inside && (probe.x !== this.#hovered?.x || probe.y !== this.#hovered.y)) this.#stir(400);
      this.#hovered = inside ? { x: probe.x, y: probe.y } : null;
      probe.report(inside);
    }
    this.#nextFrame();
  };

  #measureBounds(model: Live2DModelInstance): Rectangle {
    const internal = modelInternals(model);
    const ids = internal.getDrawableIDs?.();
    const transform = internal.localTransform;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    if (ids !== undefined && transform !== undefined && internal.getDrawableVertices !== undefined) {
      ids.forEach((_id, index) => {
        if ((internal.coreModel?.getDrawableOpacity(index) ?? 1) <= 0) return;
        const vertices = internal.getDrawableVertices?.(index) ?? [];
        for (let offset = 0; offset + 1 < vertices.length; offset += 2) {
          const x = vertices[offset] ?? 0;
          const y = vertices[offset + 1] ?? 0;
          const localX = transform.a * x + transform.c * y + transform.tx;
          const localY = transform.b * x + transform.d * y + transform.ty;
          left = Math.min(left, localX); right = Math.max(right, localX);
          top = Math.min(top, localY); bottom = Math.max(bottom, localY);
        }
      });
    }
    // Some models draw beyond their nominal canvas (for example an author mark).
    return Number.isFinite(left) && right > left && bottom > top
      ? new Rectangle(left, top, right - left, bottom - top)
      : model.getLocalBounds().clone();
  }

  fit(): void {
    if (this.#app === null || this.#model === null) return;
    this.#app.resize();
    const width = this.#app.renderer.width / this.#app.renderer.resolution;
    const height = this.#app.renderer.height / this.#app.renderer.resolution;
    const bounds = this.#bounds ?? this.#model.getLocalBounds();
    const scale = Math.min(Math.max(1, width - 24) / Math.max(1, bounds.width), Math.max(1, height - 42) / Math.max(1, bounds.height)) * this.#scale;
    this.#model.scale.set(scale);
    this.#model.position.set((width - bounds.width * scale) / 2 - bounds.x * scale, height - 12 - (bounds.height + bounds.y) * scale);
    this.onLayout?.({ top: height - 12 - bounds.height * scale, height: bounds.height * scale, viewHeight: height });
  }

  /** Export this existing WebGL scene only, without speech bubbles or desktop UI. */
  capturePreview(): string | null {
    if (this.#app === null || this.#model === null) return null;
    const renderer = this.#app.renderer;
    renderer.render(this.#app.stage);
    const source = renderer.plugins.extract.canvas();
    const context = source.getContext('2d');
    if (context === null) return null;
    const bounds = visiblePixelBounds(context.getImageData(0, 0, source.width, source.height).data, source.width, source.height);
    if (bounds === null) return null;
    const result = document.createElement('canvas');
    const ratio = Math.min(1, 560 / bounds.width, 840 / bounds.height);
    result.width = Math.max(1, Math.round(bounds.width * ratio));
    result.height = Math.max(1, Math.round(bounds.height * ratio));
    result.getContext('2d')?.drawImage(source, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, result.width, result.height);
    return result.toDataURL('image/png');
  }

  async playSemanticAction(action: string): Promise<boolean> {
    if (this.#model === null) return false;
    const internal = modelInternals(this.#model);
    const manager = internal.motionManager;
    if (manager?.definitions === undefined) return false;
    const candidate = rankMotionGroups(action, Object.keys(manager.definitions))[0];
    if (candidate === undefined) return false;
    const model = this.#model;
    const generation = this.#generation;
    // Explicit commands restart a motion, even if the same single motion is active.
    // Serializing the starts also prevents two async reservations eating one another.
    const start = this.#actions.then(async () => {
      if (this.#model !== model || generation !== this.#generation) return false;
      manager.stopAllMotions();
      this.#stir(4_000);
      return manager.startRandomMotion(candidate.group, 3);
    });
    this.#actions = start.catch(() => false);
    return start;
  }

  async setExpression(expression: string | null): Promise<boolean> {
    if (this.#model === null) return Promise.resolve(false);
    this.#reactionRequest += 1;
    this.#reaction = null;
    delete this.#canvas.dataset.reaction;
    this.#refitAfterExpression = 1_500;
    if (expression === null) {
      const manager = modelInternals(this.#model).motionManager?.expressionManager;
      if (manager === undefined) return false;
      manager.reserveExpressionIndex = -1;
      manager.currentExpression = manager.defaultExpression;
      manager.resetExpression();
      return true;
    }
    return this.#model.expression(expression);
  }

  followPointer(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const rect = this.#canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    // Feed the SDK's smoothed controller directly. Normalized, proportional
    // targets avoid snapping to a full head turn near the centre of the face.
    const clamp = (value: number): number => Math.max(-1, Math.min(1, value));
    (this.#model === null ? undefined : modelInternals(this.#model))?.focusController?.focus(
      clamp((x - rect.left - rect.width / 2) / (rect.width * 0.75)),
      clamp((rect.top + rect.height * 0.35 - y) / (rect.height * 0.75)),
    );
  }

  /** Called only for a tap or a completed stroke on opaque pixels. */
  touchRegion(clientX: number, clientY: number): TouchRegion {
    const model = this.#model, app = this.#app;
    if (!model || !app) return 'body';
    const rect = this.#canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return 'body';
    const x = (clientX - rect.left) * app.renderer.width / (rect.width * app.renderer.resolution);
    const y = (clientY - rect.top) * app.renderer.height / (rect.height * app.renderer.resolution);
    const authored = model.hitTest(x, y).map(namedRegion);
    if (authored.includes('mascot')) return 'mascot';
    const point = model.toModelPosition(new Point(x, y));
    const internal = model.internalModel;
    const hitsMesh = (index: number): boolean => {
      if ((modelInternals(model).coreModel?.getDrawableOpacity(index) ?? 1) <= 0.05) return false;
      const box = internal.getDrawableBounds(index);
      return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
    };
    if (this.#touchMeshes.mascot.some(hitsMesh)) return 'mascot';
    if (authored.includes('head') || this.#touchMeshes.head.some(hitsMesh)) return 'head';
    // Models without named parts can still respond to a touch on their upper silhouette.
    if (!this.#touchMeshes.head.length && this.#bounds) {
      const height = this.#bounds.height * model.scale.y;
      const top = app.renderer.height / app.renderer.resolution - 12 - height;
      if (y >= top && y <= top + height * 0.30) return 'head';
    }
    return 'body';
  }

  touch(region: 'head' | 'mascot', clientX: number): void {
    // Holding the cursor here does not continually restart the reaction.
    if (this.#touch?.region === region && this.#lifeMs - this.#touch.start < 750) return;
    const rect = this.#canvas.getBoundingClientRect();
    this.#touch = { region, start: this.#lifeMs, direction: clientX < rect.left + rect.width / 2 ? -1 : 1 };
    this.#lastReactionAt = window.performance.now();
    this.#stir(1_400);
    this.#canvas.dataset.touch = region;
  }

  #animateTouch(internal: InternalModel): void {
    const touch = this.#touch;
    if (!touch) return;
    const elapsed = this.#lifeMs - touch.start;
    if (elapsed >= 1400) {
      this.#touch = null;
      delete this.#canvas.dataset.touch;
      return;
    }
    const weight = Math.max(0, Math.min(1, elapsed / 180, (1400 - elapsed) / 450));
    const core = internal.coreModel;
    if (touch.region === 'head') {
      core?.addParameterValueById?.('ParamEyeLOpen', -0.9 * weight);
      core?.addParameterValueById?.('ParamEyeROpen', -0.9 * weight);
      if (!this.#reducedMotion) core?.addParameterValueById?.('ParamAngleZ', -touch.direction * 8 * weight);
    } else {
      core?.addParameterValueById?.('ParamEyeBallY', 0.9 * weight);
      if (!this.#reducedMotion) core?.addParameterValueById?.('ParamAngleY', 12 * weight);
    }
  }

  clearReaction(): void {
    this.#speaking = false;
    this.#reactionRequest += 1;
    this.#reaction = null;
    delete this.#canvas.dataset.reaction;
  }

  /** A slow drift so a model with few motions never stands frozen, plus a talking mouth. */
  #animateLife(internal: InternalModel): void {
    const core = internal.coreModel, seconds = this.#lifeMs / 1_000;
    if (!this.#reducedMotion) {
      core?.addParameterValueById?.('ParamAngleX', Math.sin(seconds * 0.61) * 2.4 + Math.sin(seconds * 0.23) * 1.2);
      core?.addParameterValueById?.('ParamAngleY', Math.sin(seconds * 0.43) * 1.6);
      core?.addParameterValueById?.('ParamAngleZ', Math.sin(seconds * 0.31) * 1.8);
      core?.addParameterValueById?.('ParamBodyAngleX', Math.sin(seconds * 0.37) * 1.4);
      core?.addParameterValueById?.('ParamBodyAngleZ', Math.sin(seconds * 0.27) * 1);
    }
    const voice = this.#voice?.() ?? null;
    if (voice !== null) {
      // Ease toward the voice so the mouth moves like speech, not a flicker.
      this.#mouth += (voice - this.#mouth) * 0.5;
      core?.setParameterValueById?.('ParamMouthOpenY', this.#mouth);
    } else if (this.#speaking) core?.setParameterValueById?.('ParamMouthOpenY', 0.2 + 0.5 * Math.abs(Math.sin(seconds * 9)) * (0.6 + 0.4 * Math.sin(seconds * 2.3)));
  }

  /** While her voice plays, its loudness opens the mouth instead of the talking loop. */
  setVoice(level: (() => number | null) | null): void { this.#voice = level; this.#mouth = 0; }

  async react(mood: CharacterMood, idle = false, speaking = false): Promise<boolean> {
    if (!idle) this.#speaking = speaking;
    const model = this.#model;
    const internal = model === null ? undefined : modelInternals(model);
    const manager = internal?.motionManager?.expressionManager;
    if (model === null || manager?.loadExpression === undefined || internal?.on === undefined) return false;
    if (idle && (this.#reaction !== null || window.performance.now() - this.#lastReactionAt < 20_000)) return false;
    const names = (manager.definitions ?? []).map((definition) => definition.Name);
    const name = expressionForMood(mood, names);
    if (name === null) return false;
    const request = ++this.#reactionRequest;
    if (this.#reaction?.name === name) {
      this.#reaction.remainingMs = speaking ? null : 6_000;
      this.#lastReactionAt = window.performance.now();
      return true;
    }
    const generation = this.#generation;
    const expression = await manager.loadExpression(names.indexOf(name));
    if (expression === undefined || model !== this.#model || generation !== this.#generation || request !== this.#reactionRequest) return false;
    this.#reaction = { name, expression, elapsed: 0, remainingMs: speaking ? null : 6_000 };
    if (!idle) this.#stir(1_000);
    this.#lastReactionAt = window.performance.now();
    this.#canvas.dataset.reaction = name;
    return true;
  }

  setScale(scale: number): void {
    if (!Number.isFinite(scale) || scale < 0.2 || scale > 3) return;
    this.#scale = scale;
    this.fit();
  }

  setSourceUrl(source: string): void {
    validateModelUrl(source);
    const internal = this.#model === null ? undefined : modelInternals(this.#model);
    if (internal?.settings !== undefined) internal.settings.url = source;
  }

  /** The canvas pixel under a CSS point, or null outside the view. */
  #pixelAt(x: number, y: number): { x: number; y: number } | null {
    if (this.#model === null || this.#app === null) return null;
    const rect = this.#canvas.getBoundingClientRect();
    const { width, height } = this.#app.renderer;
    const pixelX = Math.floor((x - rect.left) * width / rect.width);
    const pixelY = Math.floor((y - rect.top) * height / rect.height);
    return pixelX < 0 || pixelY < 0 || pixelX >= width || pixelY >= height ? null : { x: pixelX, y: pixelY };
  }

  /** Reads the rendered alpha, including texture transparency and Cubism masks. Valid only right after drawing. */
  #opaqueAt(x: number, y: number): boolean {
    const pixel = this.#pixelAt(x, y);
    if (pixel === null || this.#app === null) return false;
    const renderer = this.#app.renderer as Renderer, resolution = renderer.resolution;
    const colour = renderer.plugins.extract.pixels(undefined, new Rectangle(pixel.x / resolution, (renderer.height - pixel.y - 1) / resolution, 1 / resolution, 1 / resolution));
    return (colour[3] ?? 0) >= 16;
  }

  /** An answer now, for a press. It draws her once more, because WebGL may discard the last frame after showing it. */
  containsPoint(x: number, y: number): boolean {
    if (this.#pixelAt(x, y) === null || this.#app === null) return false;
    // Nobody can press her behind a locked screen, so the notice that it was unlocked got lost.
    if (this.#audience === 'gone') this.setAudience('here');
    (this.#app.renderer as Renderer).render(this.#app.stage);
    return this.#opaqueAt(x, y);
  }

  /** Is she under the pointer? Answered with the next frame; only the latest question counts, and null withdraws it. */
  probe(point: { x: number; y: number } | null, report: (inside: boolean) => void = () => undefined): void {
    this.#probe = null;
    if (point === null) return;
    if (this.#pixelAt(point.x, point.y) === null) report(false);
    else this.#probe = { ...point, report };
  }

  async destroy(): Promise<void> {
    this.#generation += 1;
    this.#release();
  }

  #release(): void {
    window.clearTimeout(this.#frameTimer);
    window.cancelAnimationFrame(this.#frameRequest);
    this.#lastFrameAt = -Infinity;
    this.#livelyUntil = 0;
    this.#probe = null;
    this.#hovered = null;
    this.#reactionRequest += 1;
    this.#reaction = null;
    this.#lastReactionAt = -Infinity;
    delete this.#canvas.dataset.reaction;
    delete this.#canvas.dataset.gaze;
    this.#bounds = null;
    this.#touchMeshes = { head: [], mascot: [] };
    this.#touch = null;
    delete this.#canvas.dataset.touch;
    this.#refitAfterExpression = 0;
    if (this.#model !== null) {
      this.#model.destroy({ children: true, texture: true, baseTexture: true });
      this.#model = null;
    }
    if (this.#app !== null) {
      this.#app.destroy(false, { children: true, texture: true, baseTexture: true });
      this.#app = null;
    }
  }
}
