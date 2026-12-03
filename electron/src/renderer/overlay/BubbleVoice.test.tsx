import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SpeechBubble } from './SpeechBubble';

let automatic = false;
vi.mock('../console/MicrophoneButton', () => ({
  MicrophoneButton: ({ onResult, disabled, onBusyChange }: { onBusyChange(state: boolean): void; onResult(text: string, autoSend: boolean): void; disabled: boolean }) =>
    <button disabled={disabled} onPointerDown={() => onBusyChange(true)} onPointerUp={() => onBusyChange(false)} onClick={() => onResult('刚才那杆', automatic)}>识别模拟声音</button>,
}));
const replyToBubble = vi.fn<(revision: number, text: string) => Promise<'replied' | 'failed'>>();
const bubble = (session: string, revision = 1) => <SpeechBubble key={revision} text="说吧" revision={revision} expiresAt={null}
  closeLabel="关闭" zh replyLabel="接着聊" sessionId={session} onDismiss={vi.fn()} />;
beforeEach(() => {
  automatic = false;
  replyToBubble.mockReset();
  Object.defineProperty(window, 'deskpet', { configurable: true, value: { character: { replyToBubble, dismissBubble: vi.fn(async () => undefined) } } });
});
afterEach(cleanup);
const transcribe = () => fireEvent.click(screen.getByText('识别模拟声音'));

it('reviews and edits consecutive transcripts, keeps an existing draft when auto-send is enabled, and drops it on confirmation', async () => {
  replyToBubble.mockResolvedValue('replied');
  const view = render(bubble('manual')); transcribe();
  expect(replyToBubble).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '最后一杆' } });
  automatic = true; transcribe();
  expect(screen.getByRole('textbox')).toHaveValue('最后一杆\n刚才那杆');
  expect(replyToBubble).not.toHaveBeenCalled();
  view.rerender(bubble('manual', 2));
  expect(screen.getByRole('textbox')).toHaveValue('最后一杆\n刚才那杆');
  fireEvent.click(screen.getByText('发送'));
  await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
  expect(replyToBubble).toHaveBeenCalledExactlyOnceWith(2, '最后一杆\n刚才那杆');
});

it('auto-sends once and leaves a newly published reply free of stale drafts', async () => {
  let finish!: () => void;
  replyToBubble.mockImplementation(() => new Promise(resolve => { finish = () => resolve('replied'); }));
  automatic = true; const view = render(bubble('auto')); transcribe();
  expect(replyToBubble).toHaveBeenCalledExactlyOnceWith(1, '刚才那杆');
  expect(screen.getByText('正在等她回复…')).toBeInTheDocument();
  view.rerender(bubble('auto', 2));
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await act(async () => finish());
});

it('keeps an unconfirmed draft, isolates it by conversation and can discard it without sending', async () => {
  replyToBubble.mockRejectedValue(new Error('provider.unavailable'));
  const view = render(bubble('old')); transcribe(); fireEvent.click(screen.getByText('发送'));
  expect(await screen.findByRole('alert')).toHaveTextContent('草稿已保留');
  view.rerender(bubble('other', 2)); expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  view.rerender(bubble('old', 3)); expect(screen.getByRole('textbox')).toHaveValue('刚才那杆');
  fireEvent.click(screen.getByText('丢弃')); expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(replyToBubble).toHaveBeenCalledTimes(1);
});

it('keeps a bubble above the model during a hold and expands the draft after release', () => {
  const view = render(<SpeechBubble zh text="说吧" revision={4} expiresAt={null} closeLabel="关闭" sessionId="placement"
    model={{ top: 200, height: 408, viewHeight: 620 }} onDismiss={vi.fn()} />);
  const mic = screen.getByText('识别模拟声音');
  expect(view.container.querySelector('.speech-bubble')).toHaveClass('is-above');
  fireEvent.pointerDown(mic);
  expect(view.container.querySelector('.speech-bubble')).toHaveClass('is-above');
  fireEvent.pointerUp(mic); transcribe();
  expect(view.container.querySelector('.speech-bubble')).not.toHaveClass('is-above');
});
