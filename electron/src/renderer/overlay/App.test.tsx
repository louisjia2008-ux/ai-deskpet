import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterReaction, CharacterState, CompanionPointer, CompanionTalk, DeskPetApi } from '../../shared';

const fixture = vi.hoisted(() => ({
  hosts: [] as Array<{ touchRegion: ReturnType<typeof vi.fn>; touch: ReturnType<typeof vi.fn>; load: ReturnType<typeof vi.fn>; setScale: ReturnType<typeof vi.fn>; setSourceUrl: ReturnType<typeof vi.fn>; playSemanticAction: ReturnType<typeof vi.fn>; setExpression: ReturnType<typeof vi.fn>; fit: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; containsPoint: ReturnType<typeof vi.fn>; probe: ReturnType<typeof vi.fn>; followPointer: ReturnType<typeof vi.fn>; react: ReturnType<typeof vi.fn>; clearReaction: ReturnType<typeof vi.fn>; capturePreview: ReturnType<typeof vi.fn> }>,
  load: vi.fn(async (): Promise<void> => undefined),
}));
vi.mock('../live2d', () => ({ Live2DHost: class {
  load = fixture.load; touchRegion = vi.fn(() => 'body'); touch = vi.fn();
  setScale = vi.fn(); setSourceUrl = vi.fn(); fit = vi.fn(); destroy = vi.fn(async () => undefined);
  playSemanticAction = vi.fn(async () => true); setExpression = vi.fn(async () => true); containsPoint = vi.fn<(x: number, y: number) => boolean>(() => false);
  probe = vi.fn((point: { x: number; y: number } | null, report?: (inside: boolean) => void) => { if (point) report?.(this.containsPoint(point.x, point.y)); });
  followPointer = vi.fn(); react = vi.fn(async () => true); clearReaction = vi.fn(); setVoice = vi.fn(); setAudience = vi.fn(); capturePreview = vi.fn(() => 'data:image/png;base64,model-only');
  constructor() { fixture.hosts.push(this); }
} }));
import { OverlayApp } from './App';

const character: CharacterState = {
  coreState: 'ready', modelState: 'ready', coreUrl: 'deskpet://managed/core/live2dcubismcore.min.js',
  modelUrl: 'deskpet://managed/models/model/avatar.model3.json', pendingImportId: null, modelName: 'Real model',
  scale: 1, position: null, expression: null, expressions: [], action: null, actionRevision: 0, bubble: null,
};
let emit: (state: CharacterState) => void;
let pointer: (point: CompanionPointer) => void;
let reaction: (value: CharacterReaction) => void;
let composer: (open: boolean) => void;
let talk: (value: CompanionTalk | null) => void;
const install = (initial = character) => {
  const api = {
    app: { getState: vi.fn(async () => ({ resolvedLocale: 'en' })), onChanged: () => () => undefined, showConsole: vi.fn() },
    character: {
      getState: vi.fn(async () => initial), tap: vi.fn(async () => undefined),
      onChanged: (listener: typeof emit) => { emit = listener; return () => undefined; },
      onPointer: (listener: typeof pointer) => { pointer = listener; return vi.fn(); }, onAudience: () => vi.fn(),
      onReaction: (listener: typeof reaction) => { reaction = listener; return vi.fn(); },
      onVoice: () => vi.fn(),
      onComposer: (listener: typeof composer) => { composer = listener; return vi.fn(); },
      onTalk: (listener: typeof talk) => { talk = listener; return vi.fn(); },
      setComposer: vi.fn(async () => undefined), stopTalking: vi.fn(async () => undefined),
      say: vi.fn<(content: string) => Promise<'replied' | 'stopped' | 'failed'>>(async () => 'replied'),
      acknowledgeModelLoaded: vi.fn(async () => character), setInteractive: vi.fn(async () => undefined),
      modelLoadFailed: vi.fn(async () => { emit(character); return character; }),
      setPosition: vi.fn(async () => character), dismissBubble: vi.fn(async () => character),
    },
  };
  Object.defineProperty(window, 'deskpet', { value: api as unknown as DeskPetApi, configurable: true });
  return api;
};
beforeEach(() => {
  fixture.hosts.length = 0; fixture.load.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal('PointerEvent', class extends window.MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: ConstructorParameters<typeof window.MouseEvent>[1] & { pointerId?: number } = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
  });
  Object.defineProperty(document, 'elementFromPoint', { value: vi.fn(() => null), configurable: true });
  Object.defineProperties(window, { screenX: { value: 0, configurable: true }, screenY: { value: 0, configurable: true } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const ready = async () => waitFor(() => expect(screen.getByRole('main')).toHaveAttribute('data-load-state', 'ready'));

const capture = (element: HTMLElement) => {
  const ids = new Set<number>();
  const methods = {
    setPointerCapture: vi.fn((id: number) => { ids.add(id); }),
    hasPointerCapture: vi.fn((id: number) => ids.has(id)),
    releasePointerCapture: vi.fn((id: number) => { ids.delete(id); }),
  };
  Object.assign(element, methods);
  return methods;
};

describe('Live2D overlay lifecycle', () => {
  it('exports only the loaded model and removes the fixed preview listener on unmount', async () => {
    install(); const view = render(<OverlayApp />); await ready();
    const request = new window.CustomEvent('deskpet:model-preview', { detail: { frame: null as string | null } });
    window.dispatchEvent(request);
    expect(request.detail.frame).toBe('data:image/png;base64,model-only');
    expect(fixture.hosts[0]?.capturePreview).toHaveBeenCalledOnce();
    view.unmount();
    const late = new window.CustomEvent('deskpet:model-preview', { detail: { frame: null as string | null } });
    window.dispatchEvent(late); expect(late.detail.frame).toBeNull();
  });

  it('keeps the latest reaction during loading, applies it after the persistent face, and clears on cancellation', async () => {
    let finish: (() => void) | undefined;
    fixture.load.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    install({ ...character, expression: 'Watermark' }); render(<OverlayApp />);
    await waitFor(() => expect(fixture.load).toHaveBeenCalledOnce());
    await act(async () => {
      reaction({ id: 'reply:1', mood: 'sad', phase: 'speaking' });
      reaction({ id: 'reply:2', mood: 'affection', phase: 'speaking' });
    });
    expect(fixture.hosts[0]?.react).not.toHaveBeenCalled();
    await act(async () => { finish?.(); }); await ready();
    expect(fixture.hosts[0]?.setExpression).toHaveBeenCalledWith('Watermark');
    expect(fixture.hosts[0]?.react).toHaveBeenCalledExactlyOnceWith('affection', false, true);
    await act(async () => { reaction({ id: 'reply:3', mood: 'affection', phase: 'clear' }); });
    expect(fixture.hosts[0]?.clearReaction).toHaveBeenCalledOnce();
  });

  it('reports failed staging loads and reloads the restored model on a fresh canvas', async () => {
    fixture.load.mockRejectedValueOnce(new Error('invalid moc'));
    const api = install({ ...character, modelState: 'loading', pendingImportId: 'failed', modelUrl: 'deskpet://managed/models/.staging/failed/avatar.model3.json' });
    render(<OverlayApp />); await ready();
    expect(api.character.modelLoadFailed).toHaveBeenCalledWith('failed');
    expect(api.character.acknowledgeModelLoaded).not.toHaveBeenCalled();
    expect(fixture.hosts).toHaveLength(2);
    expect(fixture.hosts[0]?.destroy).toHaveBeenCalledOnce();
  });

  it('bounds a stalled load and never acknowledges it if it resolves after timeout', async () => {
    vi.useFakeTimers();
    let finish: (() => void) | undefined;
    fixture.load.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const api = install({ ...character, modelState: 'loading', pendingImportId: 'stalled', modelUrl: 'deskpet://managed/models/.staging/stalled/avatar.model3.json' });
    render(<OverlayApp />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    expect(api.character.modelLoadFailed).toHaveBeenCalledWith('stalled');
    await act(async () => { finish?.(); });
    expect(api.character.acknowledgeModelLoaded).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('follows a cursor outside the window without enabling native interaction and deduplicates chat reactions', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    await act(async () => {
      pointer({ x: -500, y: 200 });
      reaction({ id: 'reply-1', mood: 'affection' }); reaction({ id: 'reply-1', mood: 'affection' });
      emit({ ...character, scale: 0.8 });
    });
    expect(fixture.hosts[0]?.followPointer).toHaveBeenLastCalledWith(-500, 200);
    expect(api.character.setInteractive).not.toHaveBeenCalled();
    expect(fixture.hosts[0]?.react.mock.calls).toEqual([['affection', false, false]]);
    expect(fixture.hosts).toHaveLength(1);
  });

  it('responds silently to touching the head or mascot and preserves ordinary body taps', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model'); capture(canvas);
    const host = fixture.hosts[0]!; host.containsPoint.mockReturnValue(true);
    for (const region of ['head', 'mascot', 'body']) {
      host.touchRegion.mockReturnValueOnce(region);
      const point = { pointerId: 2, button: 0, screenX: 100, screenY: 200, clientX: 82, clientY: 40 };
      fireEvent.pointerDown(canvas, point); fireEvent.pointerUp(canvas, point);
    }
    expect(host.touch.mock.calls).toEqual([['head', 82], ['mascot', 82]]);
    expect(api.character.tap).toHaveBeenCalledOnce();
  });

  it('recognizes an unpressed back-and-forth stroke on the head and keeps the window still', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    Object.defineProperty(document, 'elementFromPoint', { value: () => canvas, configurable: true });
    const host = fixture.hosts[0]!; host.containsPoint.mockReturnValue(true); host.touchRegion.mockReturnValue('head');
    for (const x of [110, 130, 120]) fireEvent.mouseMove(canvas, { clientX: x, clientY: 90, buttons: 0 });
    expect(host.touch.mock.calls).toEqual([['head', 120]]);
    expect(api.character.setPosition).not.toHaveBeenCalled();
    expect(api.character.tap).not.toHaveBeenCalled();
  });

  it('shows the drag bar only while the pointer is on her, not over the empty window', async () => {
    install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model'), main = screen.getByRole('main');
    Object.defineProperty(document, 'elementFromPoint', { value: () => canvas, configurable: true });
    const host = fixture.hosts[0]!;
    host.containsPoint.mockReturnValue(false);
    fireEvent.mouseMove(canvas, { clientX: 20, clientY: 20, buttons: 0 });
    expect(main.className).not.toContain('is-near');
    host.containsPoint.mockReturnValue(true);
    fireEvent.mouseMove(canvas, { clientX: 120, clientY: 200, buttons: 0 });
    expect(main.className).toContain('is-near');
    fireEvent.mouseLeave(main);
    expect(main.className).not.toContain('is-near');
  });

  it('captures a drag, coalesces native moves, and keeps interaction until release', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    const handle = screen.getByRole('button', { name: 'Drag companion (arrow keys to move)' });
    Object.assign(handle, { setPointerCapture: vi.fn(), hasPointerCapture: vi.fn(() => true), releasePointerCapture: vi.fn() });
    fireEvent.pointerDown(handle, { button: 0, screenX: 100, screenY: 100 });
    fireEvent.pointerMove(screen.getByRole('main'), { screenX: 150, screenY: 130 });
    fireEvent.mouseLeave(screen.getByRole('main'));
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(true);
    fireEvent.pointerUp(screen.getByRole('main'), { screenX: 155, screenY: 135 });
    await waitFor(() => expect(api.character.setPosition).toHaveBeenLastCalledWith({ displayId: 'current', x: 55, y: 35 }));
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
    expect(handle.releasePointerCapture).toHaveBeenCalledOnce();
  });

  it('drags opaque model pixels from the current window position and coalesces the final native move', async () => {
    const api = install({ ...character, position: { displayId: 'display-2', x: 300, y: 400 } });
    let finishMove: ((value: CharacterState) => void) | undefined;
    api.character.setPosition.mockImplementationOnce(() => new Promise<CharacterState>((resolve) => { finishMove = resolve; }));
    Object.defineProperties(window, { screenX: { value: 300, configurable: true }, screenY: { value: 400, configurable: true } });
    render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    const captured = capture(canvas);
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(canvas, { pointerId: 7, button: 0, screenX: 360, screenY: 520, clientX: 60, clientY: 120 });
    expect(captured.setPointerCapture).toHaveBeenCalledWith(7);
    expect(screen.getByRole('main')).toHaveClass('is-dragging');
    fireEvent.pointerMove(canvas, { pointerId: 8, screenX: 900, screenY: 900 });
    fireEvent.pointerUp(canvas, { pointerId: 8, screenX: 900, screenY: 900 });
    expect(api.character.setPosition).not.toHaveBeenCalled();
    fireEvent.pointerMove(canvas, { pointerId: 7, screenX: 380, screenY: 540 });
    fireEvent.pointerMove(canvas, { pointerId: 7, screenX: 390, screenY: 550 });
    await act(async () => { pointer({ x: -200, y: -200 }); });
    fireEvent.mouseLeave(screen.getByRole('main'));
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(true);
    fireEvent.pointerUp(canvas, { pointerId: 7, screenX: 400, screenY: 560 });
    expect(captured.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7);
    expect(screen.getByRole('main')).not.toHaveClass('is-dragging');
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
    expect(api.character.setPosition).toHaveBeenCalledExactlyOnceWith({ displayId: 'display-2', x: 320, y: 420 });
    await act(async () => { finishMove?.(character); });
    expect(api.character.setPosition.mock.calls).toEqual([
      [{ displayId: 'display-2', x: 320, y: 420 }],
      [{ displayId: 'display-2', x: 340, y: 440 }],
    ]);
  });

  it('keeps transparent pixels and non-primary buttons from starting a model drag', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    const captured = capture(canvas);
    fireEvent.pointerDown(canvas, { pointerId: 2, button: 0, clientX: 5, clientY: 5 });
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(canvas, { pointerId: 3, button: 2, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(canvas, { pointerId: 2, screenX: 200, screenY: 300 });
    fireEvent.pointerUp(canvas, { pointerId: 2, screenX: 200, screenY: 300 });
    expect(captured.setPointerCapture).not.toHaveBeenCalled();
    expect(api.character.setPosition).not.toHaveBeenCalled();
    expect(api.character.setInteractive).not.toHaveBeenCalled();
  });

  it.each(['pointercancel', 'lostpointercapture'])('releases a body drag after %s and accepts the next drag', async (type) => {
    const api = install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    const captured = capture(canvas);
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(canvas, { pointerId: 4, button: 0, screenX: 100, screenY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 4, screenX: 120, screenY: 130 });
    fireEvent(canvas, new window.PointerEvent(type, { pointerId: 4, bubbles: true, screenX: 900, screenY: 900 }));
    fireEvent.pointerMove(canvas, { pointerId: 4, screenX: 500, screenY: 500 });
    expect(api.character.setPosition).toHaveBeenCalledExactlyOnceWith({ displayId: 'current', x: 20, y: 30 });
    expect(captured.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(4);
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('main')).not.toHaveClass('is-dragging');
    fireEvent.pointerDown(canvas, { pointerId: 5, button: 0, screenX: 100, screenY: 100 });
    expect(captured.setPointerCapture).toHaveBeenLastCalledWith(5);
    fireEvent.pointerUp(canvas, { pointerId: 5, screenX: 105, screenY: 110 });
    await waitFor(() => expect(api.character.setPosition).toHaveBeenLastCalledWith({ displayId: 'current', x: 5, y: 10 }));
  });

  it('releases pointer capture and native interaction when the overlay unmounts during a drag', async () => {
    const api = install(); const view = render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    const captured = capture(canvas);
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(canvas, { pointerId: 6, button: 0 });
    view.unmount();
    expect(captured.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(6);
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
    expect(api.character.setPosition).not.toHaveBeenCalled();
  });

  it('ends an old canvas drag when a different model is selected', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    const captured = capture(canvas);
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(canvas, { pointerId: 9, button: 0 });
    await act(async () => { emit({ ...character, modelUrl: 'deskpet://managed/models/other/avatar.model3.json', modelName: 'Other' }); });
    await ready();
    expect(captured.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(9);
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('main')).not.toHaveClass('is-dragging');
    fireEvent.pointerMove(screen.getByLabelText('Other'), { pointerId: 9, screenX: 500, screenY: 500 });
    expect(api.character.setPosition).not.toHaveBeenCalled();
  });

  it('does not let speech dismissal interrupt an active model drag', async () => {
    const api = install({ ...character, bubble: 'Hello', bubbleRevision: 4 }); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model'); capture(canvas);
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(canvas, { pointerId: 12, button: 0, screenX: 100, screenY: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Close speech bubble' }));
    expect(api.character.dismissBubble).toHaveBeenCalledWith(4);
    expect(api.character.setInteractive.mock.calls).toEqual([[true]]);
    fireEvent.pointerUp(canvas, { pointerId: 12, screenX: 120, screenY: 130 });
    await waitFor(() => expect(api.character.setPosition).toHaveBeenLastCalledWith({ displayId: 'current', x: 20, y: 30 }));
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
  });

  it('arms a stationary cursor over the model after loading and restores transparent click-through', async () => {
    let finish: (() => void) | undefined;
    fixture.load.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const api = install(); render(<OverlayApp />);
    await waitFor(() => expect(fixture.load).toHaveBeenCalledOnce());
    fixture.hosts[0]?.containsPoint.mockImplementation((x) => x === 100);
    await act(async () => { pointer({ x: 100, y: 200 }); });
    expect(api.character.setInteractive).not.toHaveBeenCalled();
    await act(async () => { finish?.(); }); await ready();
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(true);
    await act(async () => { pointer({ x: 5, y: 5 }); });
    expect(api.character.setInteractive).toHaveBeenLastCalledWith(false);
  });

  it('leaves speech controls clickable and arrow key movement available', async () => {
    const api = install({ ...character, bubble: 'Hello', bubbleRevision: 3 }); render(<OverlayApp />); await ready();
    const close = screen.getByRole('button', { name: 'Close speech bubble' });
    fixture.hosts[0]?.containsPoint.mockReturnValue(true);
    fireEvent.pointerDown(close, { pointerId: 10, button: 0 });
    fireEvent.pointerMove(close, { pointerId: 10, screenX: 200, screenY: 300 });
    expect(api.character.setPosition).not.toHaveBeenCalled();
    fireEvent.click(close);
    expect(api.character.dismissBubble).toHaveBeenCalledWith(3);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Drag companion (arrow keys to move)' }), { key: 'ArrowRight' });
    await waitFor(() => expect(api.character.setPosition).toHaveBeenLastCalledWith({ displayId: 'current', x: 10, y: 0 }));
  });

  it('leaves the setup card clickable while no model is available', async () => {
    const api = install({ ...character, coreState: 'missing', coreUrl: null, modelState: 'missing', modelUrl: null }); render(<OverlayApp />);
    const setup = await screen.findByRole('button', { name: /no look yet/i });
    fireEvent.pointerDown(setup, { pointerId: 11, button: 0 });
    fireEvent.pointerMove(setup, { pointerId: 11, screenX: 200, screenY: 300 });
    fireEvent.click(setup);
    expect(api.app.showConsole).toHaveBeenCalledOnce();
    expect(api.character.setPosition).not.toHaveBeenCalled();
  });

  it('changes scale without a reload and handles same-name actions even in a React batch', async () => {
    install(); render(<OverlayApp />); await ready();
    await act(async () => {
      emit({ ...character, action: 'greet', actionRevision: 1 });
      emit({ ...character, action: 'greet', actionRevision: 2, scale: 0.7 });
    });
    expect(fixture.hosts).toHaveLength(1);
    expect(fixture.load).toHaveBeenCalledOnce();
    expect(fixture.hosts[0]?.setScale).toHaveBeenLastCalledWith(0.7);
    expect(fixture.hosts[0]?.playSemanticAction.mock.calls).toEqual([['greet'], ['greet']]);
    expect(screen.getByRole('main')).toHaveAttribute('data-actions-played', '2');
    await act(async () => { emit({ ...character, action: 'greet', actionRevision: 2, scale: 0.8 }); });
    expect(fixture.hosts[0]?.playSemanticAction).toHaveBeenCalledTimes(2);
    expect(fixture.load).toHaveBeenCalledOnce();
  });

  it('keeps one loaded model at commit and rebases lazy assets to the active location', async () => {
    const api = install({ ...character, modelState: 'loading', pendingImportId: 'model', modelUrl: 'deskpet://managed/models/.staging/model/avatar.model3.json' });
    api.character.acknowledgeModelLoaded.mockImplementation(async () => { emit(character); return character; });
    render(<OverlayApp />); await ready();
    expect(api.character.acknowledgeModelLoaded).toHaveBeenCalledWith('model');
    expect(fixture.hosts).toHaveLength(1);
    expect(fixture.hosts[0]?.setSourceUrl).toHaveBeenCalledWith(character.modelUrl);
  });

  it('replaces the canvas when switching models so a destroyed WebGL context is never reused', async () => {
    install(); render(<OverlayApp />); await ready();
    const firstCanvas = screen.getByLabelText('Real model');
    await act(async () => { emit({ ...character, modelUrl: 'deskpet://managed/models/kitty/kitty.model3.json', modelName: 'Kitty' }); });
    await ready();
    expect(screen.getByLabelText('Kitty')).not.toBe(firstCanvas);
    expect(fixture.hosts[0]?.destroy).toHaveBeenCalledOnce();
    expect(fixture.hosts).toHaveLength(2);
  });

  it('queues actions and uses the latest scale while a model is loading', async () => {
    let finish: (() => void) | undefined;
    fixture.load.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    install(); render(<OverlayApp />);
    await waitFor(() => expect(fixture.load).toHaveBeenCalledOnce());
    await act(async () => {
      emit({ ...character, action: 'greet', actionRevision: 1, scale: 0.6 });
      emit({ ...character, action: 'greet', actionRevision: 2, scale: 0.5 });
    });
    expect(fixture.hosts[0]?.playSemanticAction).not.toHaveBeenCalled();
    await act(async () => { finish?.(); }); await ready();
    expect(fixture.hosts[0]?.playSemanticAction).toHaveBeenCalledTimes(2);
    expect(fixture.hosts[0]?.setScale).toHaveBeenLastCalledWith(0.5);
  });

  it('never acknowledges or changes UI after an obsolete load completes or fails', async () => {
    let finish: (() => void) | undefined;
    fixture.load.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const api = install({ ...character, modelState: 'loading', pendingImportId: 'model' });
    const rendered = render(<OverlayApp />);
    await waitFor(() => expect(fixture.load).toHaveBeenCalledOnce());
    rendered.unmount(); await act(async () => { finish?.(); });
    expect(api.character.acknowledgeModelLoaded).not.toHaveBeenCalled();
    expect(fixture.hosts[0]?.destroy).toHaveBeenCalledOnce();
  });

  it('keeps native input active until a captured bubble control releases the pointer', async () => {
    const api = install({ ...character, bubble: 'Ready', bubbleRevision: 1 });
    render(<OverlayApp />); await ready();
    const button = screen.getByRole('button', { name: /close speech bubble/i });
    const active = capture(button);
    active.setPointerCapture(5);
    fireEvent(button, new window.PointerEvent('gotpointercapture', { bubbles: true, pointerId: 5 }));
    act(() => pointer({ x: -20, y: -20 }));
    expect(api.character.setInteractive.mock.calls).toEqual([[true]]);
    active.releasePointerCapture(5);
    fireEvent(button, new window.PointerEvent('lostpointercapture', { bubbles: true, pointerId: 5 }));
    expect(api.character.setInteractive.mock.calls).toEqual([[true], [false]]);
  });

  it('switches native interaction only for opaque model pixels or actual controls', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    const canvas = screen.getByLabelText('Real model');
    fixture.hosts[0]?.containsPoint.mockReturnValueOnce(true).mockReturnValue(false);
    Object.defineProperty(document, 'elementFromPoint', { value: vi.fn(() => canvas), configurable: true });
    fireEvent.mouseMove(canvas, { clientX: 100, clientY: 200 });
    fireEvent.mouseMove(canvas, { clientX: 5, clientY: 5 });
    expect(api.character.setInteractive.mock.calls).toEqual([[true], [false]]);
  });

  it('opens a box to type in, sends it to her and shows the answer in place while it is coming', async () => {
    const api = install();
    Object.assign(api, { speech: { status: vi.fn(async () => ({ enabled: true, mode: 'hold', autoSend: false })), cancel: vi.fn(async () => undefined), transcribe: vi.fn(), onChanged: () => vi.fn() } });
    render(<OverlayApp />); await ready();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Talk to her' }));
    expect(api.character.setComposer).toHaveBeenCalledWith(true);
    act(() => composer(true));
    const box = screen.getByRole('textbox');
    expect(box).toHaveFocus();
    let answered: ((value: 'replied') => void) | undefined;
    api.character.say.mockReturnValueOnce(new Promise(resolve => { answered = resolve; }));
    fireEvent.change(box, { target: { value: '  今天怎么样  ' } });
    // The Enter that picks characters in an input method is not a send.
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(api.character.say).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(api.character.say).toHaveBeenCalledExactlyOnceWith('今天怎么样');
    expect(box).toHaveValue('');
    act(() => talk({ sessionId: 's', stage: 'thinking', text: '' }));
    expect(screen.getByLabelText('She is thinking')).toBeInTheDocument();
    // The next line can be written while she answers, but not sent over her.
    fireEvent.change(box, { target: { value: '下一句' } }); fireEvent.keyDown(box, { key: 'Enter' });
    expect(api.character.say).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(api.character.stopTalking).toHaveBeenCalledOnce();
    act(() => talk({ sessionId: 's', stage: 'answering', text: '很好' }));
    expect(screen.getByRole('status')).toHaveTextContent('很好');
    act(() => { emit({ ...character, bubble: '很好呀', bubbleRevision: 4, bubbleSessionId: 's' }); talk(null); });
    await act(async () => { answered?.('replied'); });
    expect(screen.getByRole('status')).toHaveTextContent('很好呀');
    expect(screen.getByRole('status')).toHaveClass('is-settled');
    // One microphone is enough: the box has it while it is open.
    expect(document.querySelectorAll('.microphone-button')).toHaveLength(1);
    act(() => composer(false));
    expect(screen.getByRole('status').querySelectorAll('.microphone-button')).toHaveLength(1);
    act(() => composer(true));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
  });

  it('gives the words back when an answer fails, and puts away only an empty box', async () => {
    const api = install(); render(<OverlayApp />); await ready();
    act(() => composer(true));
    const box = screen.getByRole('textbox');
    api.character.say.mockResolvedValueOnce('failed');
    fireEvent.change(box, { target: { value: '在吗' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(box).toHaveValue('在吗');
    expect(screen.getByRole('alert')).toHaveTextContent('Your words are still here');
    fireEvent.blur(window);
    expect(api.character.setComposer).not.toHaveBeenCalled();
    // What was typed is still there the next time it opens.
    act(() => composer(false)); act(() => composer(true));
    expect(screen.getByRole('textbox')).toHaveValue('在吗');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.blur(window);
    expect(api.character.setComposer).toHaveBeenCalledExactlyOnceWith(false);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(api.character.setComposer).toHaveBeenCalledTimes(2);
  });

  it('says when a step is waiting for permission and leads to it', async () => {
    const api = install(); const openSession = vi.fn(async () => undefined);
    Object.assign(api, { chat: { openSession } });
    render(<OverlayApp />); await ready();
    act(() => talk({ sessionId: 'here', stage: 'approval', text: '' }));
    expect(screen.getByRole('status')).toHaveTextContent('needs your permission');
    fireEvent.click(screen.getByRole('button', { name: 'Take a look' }));
    expect(openSession).toHaveBeenCalledWith('here');
  });
});
