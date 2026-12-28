import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MicrophoneButton, pcm16 } from './MicrophoneButton';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
function fixture(mode: 'hold' | 'toggle' = 'hold', autoSend = false) {
  const stopTrack = vi.fn(), close = vi.fn(async () => undefined), processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null as null | ((event: unknown) => void) };
  const context = { sampleRate: 48_000, destination: {}, resume: async () => undefined, close,
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }), createScriptProcessor: () => processor,
    createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }) };
  vi.stubGlobal('AudioContext', function () { return context; });
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  const api = { status: vi.fn(async () => ({ mode, autoSend, state: 'idle' })), prepare: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined), transcribe: vi.fn(async (_pcm: string) => { void _pcm; return '合成识别文本'; }) };
  vi.stubGlobal('deskpet', undefined);
  Object.defineProperty(window, 'deskpet', { configurable: true, value: { speech: api } });
  const onResult = vi.fn();
  const view = render(<MicrophoneButton zh disabled={false} onResult={onResult} />);
  const start = async () => { const button = screen.getByRole('button', { name: '按住说话' }); fireEvent.keyDown(button, { key: ' ' }); await screen.findByRole('button', { name: '结束录音（最长60秒）' }); };
  const feed = (level = 0.25) => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(24_000).fill(level) } });
  return { api, onResult, getUserMedia, stopTrack, close, view, start, feed };
}

it('downsamples to bounded little-endian int16, including clamping', () => {
  const bytes = Uint8Array.from(window.atob(pcm16([new Float32Array([2, 2, 2, -2, -2, -2])], 48_000)), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer); expect(view.getInt16(0, true)).toBe(32767); expect(view.getInt16(2, true)).toBe(-32768);
});
it('prepares before opening the microphone, stops tracks on release and returns a draft by default', async () => {
  const f = fixture(); await f.start(); f.feed();
  expect(f.api.prepare.mock.invocationCallOrder[0]).toBeLessThan(f.getUserMedia.mock.invocationCallOrder[0]!);
  fireEvent.keyUp(screen.getByRole('button', { name: /结束录音/u }), { key: ' ' });
  await waitFor(() => expect(f.onResult).toHaveBeenCalledWith('合成识别文本', false));
  expect(f.stopTrack).toHaveBeenCalledOnce(); expect(f.close).toHaveBeenCalledOnce(); expect(f.api.transcribe.mock.calls[0]?.[0]).toHaveLength(21_336);
});
it('explains permission denial without transcribing and releases the host reservation', async () => {
  const f = fixture(); f.getUserMedia.mockRejectedValueOnce(new Error('denied'));
  fireEvent.keyDown(screen.getByRole('button', { name: '按住说话' }), { key: ' ' });
  expect(await screen.findByRole('alert')).toHaveTextContent('麦克风中允许'); expect(f.api.transcribe).not.toHaveBeenCalled(); expect(f.api.cancel).toHaveBeenCalled();
});
it('cancels an in-flight result when disabled and does not submit late recognised text', async () => {
  const f = fixture(); let resolve!: (text: string) => void;
  f.api.transcribe.mockImplementation(() => new Promise<string>(done => { resolve = done; }));
  await f.start(); f.feed(); fireEvent.keyUp(screen.getByRole('button', { name: /结束录音/u }), { key: ' ' });
  await screen.findByRole('button', { name: '取消识别' });
  f.view.rerender(<MicrophoneButton zh disabled onResult={f.onResult} />);
  await act(async () => resolve('late result')); expect(f.onResult).not.toHaveBeenCalled(); expect(f.api.cancel).toHaveBeenCalled();
});
it('supports toggle mode, explicit auto-send and the 60-second cap without retaining audio after unmount', async () => {
  const f = fixture('toggle', true); await waitFor(() => expect(f.api.status).toHaveBeenCalled());
  // The label follows the loaded mode, so wait until toggle mode is shown.
  await screen.findByRole('button', { name: '说话' });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '说话' })); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByRole('button', { name: /结束录音/u })).toBeTruthy(); f.feed();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); vi.useRealTimers();
  await waitFor(() => expect(f.onResult).toHaveBeenCalledWith('合成识别文本', true));
  f.view.unmount(); expect(f.api.cancel).toHaveBeenCalled(); expect(f.stopTrack).toHaveBeenCalledOnce();
});

it('releases a too-short recording and remains ready for another turn', async () => {
  const f = fixture();
  await f.start();
  fireEvent.keyUp(screen.getByRole('button', { name: /结束录音/u }), { key: ' ' });
  expect(await screen.findByRole('alert')).toHaveTextContent('录音太短');
  expect(f.api.cancel).toHaveBeenCalled();
  expect(f.api.transcribe).not.toHaveBeenCalled();
  await f.start(); f.feed();
  fireEvent.keyUp(screen.getByRole('button', { name: /结束录音/u }), { key: ' ' });
  await waitFor(() => expect(f.onResult).toHaveBeenCalledOnce());
});

it('cancels a recording without transcribing it', async () => {
  const f = fixture(); await f.start(); f.feed();
  fireEvent.click(screen.getByRole('button', { name: '取消录音' }));
  expect(f.stopTrack).toHaveBeenCalledOnce(); expect(f.api.cancel).toHaveBeenCalled();
  expect(f.api.transcribe).not.toHaveBeenCalled(); expect(f.onResult).not.toHaveBeenCalled();
});

it('uses the original press bounds when the recording label moves the button', async () => {
  const f = fixture(), button = screen.getByRole('button', { name: '按住说话' });
  const rect = (x: number, y: number): ReturnType<Element['getBoundingClientRect']> => ({ x, y, left: x, top: y, right: x+80, bottom: y+30, width: 80, height: 30, toJSON: () => ({}) });
  const bounds = vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(rect(15, 180));
  Object.assign(button, { setPointerCapture: vi.fn() });
  fireEvent.pointerDown(button, { button: 0, pointerId: 1, isPrimary: true, clientX: 40, clientY: 190 });
  await screen.findByRole('button', { name: /结束录音/u });
  f.feed(); bounds.mockReturnValue(rect(50, 360));
  fireEvent.pointerUp(button, { pointerId: 1, isPrimary: true, clientX: 40, clientY: 190 });
  await waitFor(() => expect(f.onResult).toHaveBeenCalledWith('合成识别文本', false));
});
it('names the microphone that delivered only silence instead of letting the model make words up', async () => {
  const f = fixture();
  f.getUserMedia.mockResolvedValueOnce({ getTracks: () => [{ stop: f.stopTrack }], getAudioTracks: () => [{ label: '默认 - Fixture Virtual Microphone (Virtual)' }] } as never);
  await f.start(); f.feed(0);
  fireEvent.keyUp(screen.getByRole('button', { name: /结束录音/u }), { key: ' ' });
  expect(await screen.findByRole('alert')).toHaveTextContent('没有听到声音。现在用的麦克风是“Fixture Virtual Microphone (Virtual)”');
  expect(f.api.transcribe).not.toHaveBeenCalled(); expect(f.onResult).not.toHaveBeenCalled(); expect(f.stopTrack).toHaveBeenCalledOnce();
  // A quiet voice still counts.
  await f.start(); f.feed(0.01); fireEvent.keyUp(screen.getByRole('button', { name: /结束录音/u }), { key: ' ' });
  await waitFor(() => expect(f.onResult).toHaveBeenCalledWith('合成识别文本', false));
});
