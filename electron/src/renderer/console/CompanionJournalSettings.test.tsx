import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultCompanionPreferences, type DiaryEntry, type DiaryFailure } from '../../shared/companion-journal';
import { CompanionJournalSettings } from './CompanionJournalSettings';

afterEach(cleanup);

it('opens the diary without submitting a model request and retries only the date the owner selected', async () => {
  const date = '2026-11-14';
  let failures: DiaryFailure[] = [{ date, revision: 3, code: 'diary.timeout' }];
  const retry = vi.fn(async () => { failures = []; return 'written'; });
  const journal = {
    preferences: async () => ({ ...defaultCompanionPreferences(), diaryEnabled: true }),
    list: async () => [], failures: async () => failures, retry,
  };
  Object.defineProperty(window, 'deskpet', { configurable: true, value: { journal } });
  render(<CompanionJournalSettings zh part="diary" />);
  const button = await screen.findByRole('button', { name: '补写 2026-11-14' });
  expect(within(screen.getByRole('article')).getByText(/等待模型超时/u)).toBeVisible();
  expect(screen.getByText(/补写会用当前云端模型/u)).toBeVisible();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByRole('status')).toHaveTextContent('日记已补写');
  expect(retry).toHaveBeenCalledExactlyOnceWith({ date, revision: 3 });
  expect(screen.queryByRole('button', { name: '补写 2026-11-14' })).toBeNull();
});

it('shows the newest diary, switches leap years, and keeps unsaved edits when browsing other dates', async () => {
  const fixture = (date: string, text: string): DiaryEntry => ({ date, text, summary: text, revision: 4, edited: false,
    sources: [], memories: [], createdAt: date + 'T12:00:00Z' });
  const entries = [fixture('2026-11-14', 'Newest entry'), fixture('2024-02-29', 'Leap day')];
  const edit = vi.fn(async ({ text }: { text: string }) => { entries[0]!.text = text; entries[0]!.revision++; });
  const retry = vi.fn();
  Object.defineProperty(window, 'deskpet', { configurable: true, value: { journal: {
    preferences: async () => defaultCompanionPreferences(), list: async () => entries.map(item => ({ ...item })), failures: async () => [], retry, edit,
  } } });
  render(<CompanionJournalSettings zh={false} part="diary" />);
  expect(await screen.findByText('Newest entry')).toBeVisible();
  expect(screen.getAllByRole('row')).toHaveLength(7);
  expect(screen.getAllByRole('gridcell')).toHaveLength(365);
  expect(screen.getByRole('gridcell', { name: '2026-11-14 · Diary available' })).toHaveAttribute('aria-selected', 'true');
  expect(document.querySelectorAll('button.diary-day[tabindex="0"]')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Edit diary' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Unfinished edit' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Year' }), { target: { value: '2024' } });
  expect(screen.getByText('Leap day')).toBeVisible();
  expect(screen.getAllByRole('gridcell')).toHaveLength(366);
  fireEvent.keyDown(screen.getByRole('gridcell', { name: /2024-02-29/u }), { key: 'ArrowDown' });
  expect(screen.getByText('No diary for this day.')).toBeVisible();
  expect(screen.getByRole('gridcell', { name: '2024-03-01 · No diary' })).toHaveFocus();
  fireEvent.change(screen.getByRole('combobox', { name: 'Year' }), { target: { value: '2026' } });
  expect(screen.getByRole('textbox')).toHaveValue('Unfinished edit');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' }));
  expect(screen.getByText('Newest entry')).toBeVisible();
  expect(edit).not.toHaveBeenCalled(); expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit diary' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Reviewed edit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save diary' }));
  expect(await screen.findByText('Reviewed edit', { selector: 'p' })).toBeVisible();
  expect(edit).toHaveBeenCalledExactlyOnceWith({ date: '2026-11-14', revision: 4, text: 'Reviewed edit' });
});

it('keeps check-in delivery preferences on their own tab without loading diary material', async () => {
  const journal = { preferences: async () => defaultCompanionPreferences(), list: vi.fn(), failures: vi.fn(),
    configure: vi.fn(async value => value) };
  Object.defineProperty(window, 'deskpet', { configurable: true, value: { journal } });
  render(<CompanionJournalSettings zh part="delivery" />);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'wechat' } });
  expect(await screen.findByRole('checkbox', { name: /优先用语音条/u })).toBeVisible();
  expect(journal.configure).toHaveBeenCalledOnce();
  expect(journal.list).not.toHaveBeenCalled();
  expect(journal.failures).not.toHaveBeenCalled();
});
