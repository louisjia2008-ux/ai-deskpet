import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { JSX } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CommandSuggestions, matchingCommands, useCommandSuggestions } from './CommandSuggestions';

afterEach(cleanup);
const Composer = ({ send }: { send(text: string): void }): JSX.Element => {
  const [draft, setDraft] = useState(''), commands = useCommandSuggestions(draft, setDraft);
  return <><CommandSuggestions list={commands.list} index={commands.index} locale="zh-CN" onChoose={commands.choose} />
    <input aria-label="box" value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (commands.onKeyDown(event)) return; if (event.key === 'Enter') send(draft); }} /></>;
};
const type = (text: string): HTMLInputElement => { const box = screen.getByLabelText<HTMLInputElement>('box'); fireEvent.change(box, { target: { value: text } }); return box; };

it('matches names, aliases and full-width slashes, and nothing in ordinary text', () => {
  expect(matchingCommands('/mo').map(item => item.name)).toEqual(['model', 'models']);
  expect(matchingCommands('／状').map(item => item.name)).toEqual(['status']);
  expect(matchingCommands('/').length).toBeGreaterThan(10);
  for (const text of ['', '你好', '/model sol', '看 /model', '/zzz', '/Users/me']) expect(matchingCommands(text)).toEqual([]);
});

it('completes with the keyboard and sends a finished command as usual', () => {
  const send = vi.fn(); render(<Composer send={send} />);
  let box = type('/st'); expect(screen.getAllByRole('option').map(item => item.textContent)).toHaveLength(2);
  fireEvent.keyDown(box, { key: 'ArrowDown' }); expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(box, { key: 'Enter' }); expect(box.value).toBe('/stop'); expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(box, { key: 'Enter' }); expect(send).toHaveBeenCalledExactlyOnceWith('/stop');
  box = type('/ef'); fireEvent.keyDown(box, { key: 'Tab' }); expect(box.value).toBe('/effort '); expect(screen.queryByRole('listbox')).toBeNull();
});

it('closes with Escape, stays out of the way of an input method, and takes a click', () => {
  const send = vi.fn(); render(<Composer send={send} />);
  const box = type('/un'); fireEvent.keyDown(box, { key: 'Enter', isComposing: true, keyCode: 229 }); expect(box.value).toBe('/un');
  fireEvent.keyDown(box, { key: 'Escape' }); expect(screen.queryByRole('listbox')).toBeNull();
  type('/qui'); fireEvent.mouseDown(screen.getByRole('option')); expect(box.value).toBe('/quiet ');
});
