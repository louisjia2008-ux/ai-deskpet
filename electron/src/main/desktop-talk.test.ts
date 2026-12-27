import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatEvent, ChatInteractionState, CompanionTalk } from '../shared';
import { DesktopTalk } from './desktop-talk';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const progress = (phase: 'thinking' | 'tool', runId = 'run'): ChatEvent => ({ type: 'progress', runId, messageId: 'm', progress: phase === 'tool' ? { phase, toolId: 'web.search' } : { phase } });
const delta = (text: string, runId = 'run'): ChatEvent => ({ type: 'delta', runId, messageId: 'm', text });

it('follows only its own reply, gathers fast text into few updates and ends once', () => {
  const shown: Array<CompanionTalk | null> = [], talk = new DesktopTalk('run', 's', value => { shown.push(value); });
  expect(shown).toEqual([{ sessionId: 's', stage: 'thinking', text: '' }]);
  talk.observe(delta('别的对话', 'other')); talk.observe(progress('tool', 'other')); vi.runAllTimers();
  expect(shown).toHaveLength(1);
  talk.observe(progress('tool')); expect(shown.at(-1)).toMatchObject({ stage: 'working' });
  talk.observe(delta('你')); vi.advanceTimersByTime(0);
  expect(shown.at(-1)).toEqual({ sessionId: 's', stage: 'answering', text: '你' });
  const before = shown.length;
  for (const letter of '好呀今天') talk.observe(delta(letter));
  expect(shown).toHaveLength(before);
  vi.advanceTimersByTime(60); expect(shown).toHaveLength(before + 1); expect(shown.at(-1)).toMatchObject({ text: '你好呀今天' });
  talk.observe(delta('！')); talk.end(); talk.end(); talk.observe(delta('晚了')); vi.runAllTimers();
  expect(shown.filter(value => value === null)).toHaveLength(1); expect(shown.at(-1)).toBeNull();
});

it('shows a waiting permission until it is decided', () => {
  const shown: Array<CompanionTalk | null> = [], talk = new DesktopTalk('run', 's', value => { shown.push(value); });
  const interaction = (approval: unknown): ChatEvent => ({ type: 'interaction', state: { runId: 'run', approval } as ChatInteractionState });
  talk.observe(interaction({ id: 'a' })); expect(shown.at(-1)).toMatchObject({ stage: 'approval' });
  talk.observe(interaction(null)); expect(shown.at(-1)).toMatchObject({ stage: 'working' });
});
