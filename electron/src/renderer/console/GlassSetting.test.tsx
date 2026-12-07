import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlassSetting } from './GlassSetting';
import { glassStyle } from '../glass';

const originalDeskpet = Object.getOwnPropertyDescriptor(window, 'deskpet');
const t = (key: string): string => key;
const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const install = () => {
  const save = vi.fn<(percent: number) => Promise<void>>().mockResolvedValue();
  Object.defineProperty(window, 'deskpet', { configurable: true, value: { app: { setGlassTransparency: save } } });
  return save;
};
const fixture = (percent = 55, shown = true) => <div className="app-shell" style={glassStyle(percent)}>
  {shown ? <GlassSetting percent={percent} t={t} /> : <p>Another route</p>}
</div>;
const slider = (): HTMLInputElement => screen.getByRole('slider', { name: 'settings.glass' });
const shell = (): HTMLElement => document.querySelector<HTMLElement>('.app-shell')!;
const input = (value: number): void => { fireEvent.input(slider(), { target: { value: String(value) } }); };
const change = (): void => { fireEvent.change(slider()); };

afterEach(() => {
  cleanup();
  if (originalDeskpet) Object.defineProperty(window, 'deskpet', originalDeskpet);
  else Reflect.deleteProperty(window, 'deskpet');
});

describe('glass setting gestures and lifetime', () => {
  it('keeps the native range labelled, described and synchronized with committed settings', () => {
    install();
    const view = render(fixture());
    expect(slider()).toHaveAttribute('type', 'range');
    expect(slider()).toHaveAttribute('min', '0');
    expect(slider()).toHaveAttribute('max', '100');
    expect(slider()).toHaveAttribute('step', '1');
    expect(slider()).toHaveAttribute('aria-valuetext', '55%');
    expect(slider()).toHaveAccessibleDescription(/settings\.glassHelp\s*settings\.glassSystem/);
    view.rerender(fixture(100));
    expect(slider()).toHaveValue('100');
    expect(slider()).toHaveAttribute('aria-valuetext', '100%');
  });

  it('previews the whole drag locally and writes once when the native gesture ends', async () => {
    const save = install(), pending = deferred();
    save.mockReturnValue(pending.promise);
    render(fixture());
    const element = slider();
    input(31); input(10); input(0);
    expect(save).not.toHaveBeenCalled();
    expect(slider()).toBe(element);
    expect(slider()).toHaveAttribute('aria-valuetext', '0%');
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('0%');
    expect(shell().style.getPropertyValue('--preview-filter')).toBe('none');
    change();
    expect(save).toHaveBeenCalledExactlyOnceWith(0);
    await act(async () => pending.resolve());
  });

  it('preserves a newer gesture when an older save and committed snapshot arrive', async () => {
    const save = install(), first = deferred(), last = deferred();
    save.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
    const view = render(fixture());
    input(0); change(); input(100); change();
    await act(async () => { view.rerender(fixture(0)); first.resolve(); });
    expect(slider()).toHaveValue('100');
    expect(slider()).toHaveAttribute('aria-valuetext', '100%');
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('100%');
    await act(async () => { view.rerender(fixture(100)); last.resolve(); });
    expect(slider()).toHaveValue('100');
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('');
    expect(shell().style.getPropertyValue('--preview-filter')).toBe('');
  });

  it('ignores an older failure while a newer save is pending', async () => {
    const save = install(), first = deferred(), last = deferred();
    save.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
    render(fixture());
    input(5); change(); input(80); change();
    await act(async () => first.reject(new Error('older synthetic write failure')));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(slider()).toHaveValue('80');
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('80%');
    await act(async () => last.resolve());
  });

  it('restores the committed value after the latest failure and clears feedback on retry', async () => {
    const save = install(), pending = deferred();
    save.mockReturnValueOnce(pending.promise);
    const view = render(fixture(100));
    input(0); change();
    await act(async () => pending.reject(new Error('synthetic write failure')));
    expect(slider()).toHaveValue('100');
    expect(slider()).toHaveAttribute('aria-valuetext', '100%');
    expect(screen.getByRole('alert')).toHaveTextContent('settings.glassFailed');
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('');
    expect(shell().style.getPropertyValue('--preview-filter')).toBe('');
    input(31);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    change();
    view.rerender(fixture(31));
    await act(async () => undefined);
    expect(save.mock.calls.map(([value]) => value)).toEqual([0, 31]);
  });

  it('accepts a native change without a preceding pointer preview', async () => {
    const save = install();
    render(fixture());
    fireEvent.change(slider(), { target: { value: '77' } });
    await act(async () => undefined);
    expect(save).toHaveBeenCalledExactlyOnceWith(77);
  });

  it('commits one unfinished gesture on route removal and clears the host preview', async () => {
    const save = install(), pending = deferred();
    save.mockReturnValue(pending.promise);
    const view = render(fixture(100));
    input(31);
    view.rerender(fixture(100, false));
    expect(save).toHaveBeenCalledExactlyOnceWith(31);
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('');
    expect(shell().style.getPropertyValue('--preview-filter')).toBe('');
    await act(async () => pending.reject(new Error('synthetic failure after removal')));
    view.rerender(fixture(100));
    expect(slider()).toHaveValue('100');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    view.unmount();
    expect(save).toHaveBeenCalledOnce();
  });

  it('does not repeat an already committed save when unmounted', async () => {
    const save = install(), pending = deferred();
    save.mockReturnValue(pending.promise);
    const view = render(fixture());
    input(20); change();
    view.rerender(fixture(55, false));
    await act(async () => pending.resolve());
    expect(save).toHaveBeenCalledExactlyOnceWith(20);
    expect(shell().style.getPropertyValue('--preview-transmission')).toBe('');
  });
});
