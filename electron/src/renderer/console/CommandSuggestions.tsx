import { useEffect, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import { CHAT_COMMANDS } from '../../shared/chat-command-list';
import type { ChatCommandInfo } from '../../shared/chat-command-list';
import './command-suggestions.css';

/** Commands whose name or alias starts with what is typed. Nothing once a space or a second line follows. */
export const matchingCommands = (draft: string): readonly ChatCommandInfo[] => {
  const typed = /^[/／](\S*)$/u.exec(draft)?.[1]?.toLowerCase();
  return typed === undefined ? [] : CHAT_COMMANDS.filter(item => [item.name, ...item.aliases].some(word => word.startsWith(typed)));
};

/** The list that opens above the composer when a message starts with "/". Enter sends a complete command as usual. */
export function useCommandSuggestions(draft: string, setDraft: (text: string) => void): { list: readonly ChatCommandInfo[]; index: number; choose(item: ChatCommandInfo): void; onKeyDown(event: KeyboardEvent): boolean } {
  const [index, setIndex] = useState(0), [closed, setClosed] = useState(false);
  useEffect(() => { setIndex(0); setClosed(false); }, [draft]);
  const matches = closed ? [] : matchingCommands(draft);
  const complete = matches.some(item => [item.name, ...item.aliases].includes(draft.slice(1).toLowerCase()));
  const choose = (item: ChatCommandInfo): void => { setDraft(`/${item.name}${item.argument ? ' ' : ''}`); };
  return { list: matches, index: Math.min(index, Math.max(0, matches.length - 1)), choose, onKeyDown: event => {
    if (!matches.length || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setIndex(current => (current + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
    else if (event.key === 'Escape') setClosed(true);
    else if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !complete)) choose(matches[Math.min(index, matches.length - 1)]!);
    else return false;
    event.preventDefault();
    return true;
  } };
}

export const CommandSuggestions = ({ list, index, locale, onChoose }: { list: readonly ChatCommandInfo[]; index: number; locale: 'en' | 'zh-CN'; onChoose(item: ChatCommandInfo): void }): JSX.Element | null => {
  const zh = locale === 'zh-CN';
  return list.length === 0 ? null : <ul className="command-suggestions" id="command-suggestions" role="listbox" aria-label={zh ? '指令' : 'Commands'}>
    {list.map((item, at) => <li key={item.name} id={`command-${item.name}`} role="option" aria-selected={at === index}
      // Keeps the caret in the message box.
      onMouseDown={event => { event.preventDefault(); onChoose(item); }} ref={node => { if (at === index) node?.scrollIntoView?.({ block: 'nearest' }); }}>
      <code>/{item.name}</code>{item.argument && <small>{item.argument[zh ? 'zh' : 'en']}</small>}<span>{item[zh ? 'zh' : 'en']}</span></li>)}
  </ul>;
};
