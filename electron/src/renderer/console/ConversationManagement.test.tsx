import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentRef } from 'react';

import type { ChatSession, ChatSessionListOptions, DeskPetApi } from '../../shared';
import { messages } from '../../shared';
import { ConversationManager, ConversationMenu, useConversationActions } from './ConversationManagement';
import { consoleCopy } from './console-copy';

const session: ChatSession = { id: '01234567-89ab-4def-8123-456789abcdef', title: 'Memory check', kind: 'normal', createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z' };
const t = (key: string): string => consoleCopy.en[key] ?? (messages.en as Record<string, string>)[key] ?? key;
let api: DeskPetApi['chat'];
const changed = vi.fn(async () => undefined);
const originalShowModal = Object.getOwnPropertyDescriptor(window.HTMLDialogElement.prototype, 'showModal');
const originalClose = Object.getOwnPropertyDescriptor(window.HTMLDialogElement.prototype, 'close');

beforeEach(() => {
  Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: ComponentRef<'dialog'>) { this.open = true; } });
  Object.defineProperty(window.HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: ComponentRef<'dialog'>) { this.open = false; } });
  api = {
    openSession: vi.fn(), onOpenRequested: () => () => undefined,
    getInteraction: vi.fn(async () => null), followup: vi.fn(), resolveApproval: vi.fn(),
    listSessions: vi.fn(async () => [session]), createSession: vi.fn(), setModelSelection: vi.fn(), listMessages: vi.fn(), send: vi.fn(), retry: vi.fn(), forgetMemory: vi.fn(), editMemory: vi.fn(), cancel: vi.fn(),
    renameSession: vi.fn(async (id, title) => ({ ...session, id, title })),
    setPinned: vi.fn(), setArchived: vi.fn(), removeSession: vi.fn(async () => ({ ...session, deletedAt: '2026-10-23T00:00:00Z' })), restoreSession: vi.fn(),
    onEvent: () => () => undefined, onSessionsChanged: () => () => undefined,
  };
  Object.defineProperty(window, 'deskpet', { value: { chat: api }, configurable: true });
  changed.mockClear();
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  if (originalShowModal) Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', originalShowModal);
  else Reflect.deleteProperty(window.HTMLDialogElement.prototype, 'showModal');
  if (originalClose) Object.defineProperty(window.HTMLDialogElement.prototype, 'close', originalClose);
  else Reflect.deleteProperty(window.HTMLDialogElement.prototype, 'close');
});

const Harness = ({ disabled = false }: { disabled?: boolean }) => {
  const actions = useConversationActions(t, changed);
  return <><ConversationMenu session={session} t={t} disabled={disabled || actions.pending !== null} onAction={actions.act} />{actions.dialog}{actions.feedback}</>;
};
const openMenu = (): void => { fireEvent.click(screen.getByRole('button', { name: 'Conversation actions: Memory check' })); };

describe('conversation actions', () => {
  it('supports keyboard navigation and validates and trims a renamed title', async () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('button'), { key: 'ArrowDown' });
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Rename conversation' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename conversation' }));
    const dialog = screen.getByRole('dialog');
    const title = within(dialog).getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: '  ' } });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(title, { target: { value: '  记忆与会话验收  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.renameSession).toHaveBeenCalledWith(session.id, '记忆与会话验收'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ title: '记忆与会话验收' }));
  });

  it('reopens the same dialog while the previous one is still leaving, with a fresh title', async () => {
    document.documentElement.style.setProperty('--motion-exit', '140ms');
    try {
      render(<Harness />);
      openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Rename conversation' }));
      fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Title' }), { target: { value: 'draft' } });
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
      openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Rename conversation' }));
      const open = [...document.querySelectorAll('dialog')].filter((item) => item.open);
      expect(open).toHaveLength(1);
      expect(within(open[0]!).getByRole('textbox', { name: 'Title' })).toHaveValue(session.title);
      await waitFor(() => expect(document.querySelectorAll('dialog')).toHaveLength(1));
    } finally { document.documentElement.style.removeProperty('--motion-exit'); }
  });

  it('requires the delete confirmation, preserves it on failure, and only reports a completed save', async () => {
    render(<Harness />);
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Recently deleted');
    expect(screen.getByRole('dialog')).toHaveTextContent('Saved memories');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.removeSession).not.toHaveBeenCalled();
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    vi.mocked(api.removeSession).mockRejectedValueOnce(new Error('Fixture disk failure'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update');
    expect(changed).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.removeSession).toHaveBeenLastCalledWith(session.id);
    expect(changed).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('Moved to Recently deleted');
  });

  it('takes its good news away by itself and keeps a problem on screen', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.setPinned).mockResolvedValueOnce({ ...session, pinnedAt: '2026-10-23T00:00:00Z' }).mockRejectedValueOnce(new Error('disk'));
      render(<Harness />);
      const pin = async (): Promise<void> => { openMenu(); await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' })); }); };
      await pin(); expect(screen.getByRole('status')).toHaveTextContent('Conversation updated.');
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(screen.queryByText('Conversation updated.')).toBeNull();
      await pin(); expect(screen.getByRole('alert')).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.getByRole('alert')).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it('blocks duplicate pending changes and disables actions during a reply', async () => {
    let resolve!: (value: ChatSession) => void;
    vi.mocked(api.setPinned).mockImplementation(() => new Promise((done) => { resolve = done; }));
    const view = render(<Harness />);
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }));
    expect(screen.getByRole('button', { name: 'Conversation actions: Memory check' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Conversation actions: Memory check' }));
    expect(api.setPinned).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    await act(async () => resolve({ ...session, pinnedAt: '2026-10-23T00:00:00Z' }));
    view.rerender(<Harness disabled />);
    expect(screen.getByRole('button', { name: 'Conversation actions: Memory check' })).toBeDisabled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('ignores stale search responses when switching to deleted conversations and offers restoration', async () => {
    let finishOldSearch!: (value: ChatSession[]) => void;
    vi.mocked(api.listSessions).mockImplementation(async (options: ChatSessionListOptions = {}) => {
      if (options.scope === 'deleted') return [{ ...session, title: 'Deleted test chat', deletedAt: '2026-10-23T00:00:00Z' }];
      if (options.query === 'older search') return new Promise((resolve) => { finishOldSearch = resolve; });
      return [session];
    });
    const onAction = vi.fn(); const onSelect = vi.fn();
    render(<ConversationManager t={t} locale="en" busy={false} onAction={onAction} onSelect={onSelect} />);
    await screen.findByRole('button', { name: 'Memory check' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'older search' } });
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledWith({ scope: 'active', query: 'older search' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Recently deleted' }));
    await screen.findByText('Deleted test chat');
    await act(async () => finishOldSearch([{ ...session, title: 'Stale result' }]));
    expect(screen.queryByText('Stale result')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deleted test chat' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore conversation' }));
    expect(onAction).toHaveBeenCalledWith('restore', expect.objectContaining({ id: session.id }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('tidies several at once, leaves out a busy one and a task’s notes, and keeps what failed selected', async () => {
    const named = (id: string, title: string): ChatSession => ({ ...session, id, title });
    vi.mocked(api.listSessions).mockResolvedValue([named('a', 'Old one'), named('b', 'Old two'), named('c', 'Busy one'), named('d', 'Task notes')]);
    vi.mocked(api.setArchived).mockImplementation(async (id) => { if (id === 'b') throw new Error('chat.sessionBusy'); return named(id, 'x'); });
    const onTidied = vi.fn();
    render(<ConversationManager t={t} locale="en" busy={false} running={new Map([['c', {}]])} hidden={new Set(['d'])} onAction={vi.fn()} onSelect={vi.fn()} onTidied={onTidied} />);
    await screen.findByRole('button', { name: 'Old one' });
    expect(screen.queryByText('Task notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select several' }));
    expect(screen.getByRole('checkbox', { name: 'Select: Busy one' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText('2 selected')).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Archive conversation' })); });
    expect(vi.mocked(api.setArchived).mock.calls).toEqual([['a', true], ['b', true]]);
    expect(onTidied).toHaveBeenCalledExactlyOnceWith(['a']);
    expect(screen.getByRole('alert')).toHaveTextContent('1 could not be changed');
    expect(screen.getByRole('checkbox', { name: 'Select: Old two' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select: Old one' })).not.toBeChecked();
  });
});
