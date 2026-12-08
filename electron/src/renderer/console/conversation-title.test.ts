import { describe, expect, it } from 'vitest';
import { conversationTitle } from './App';

describe('conversationTitle', () => {
  it('drops an opening greeting so similar chats get distinct titles', () => {
    expect(conversationTitle('你好呀，陪我聊聊天')).toBe('陪我聊聊天');
    expect(conversationTitle('在吗？ 帮我看看明天的日程')).toBe('帮我看看明天的日程');
    expect(conversationTitle('Hi, can you plan my weekend?')).toBe('can you plan my weekend?');
  });
  it('keeps a message that is only a greeting, and limits length', () => {
    expect(conversationTitle('你好呀')).toBe('你好呀');
    expect(conversationTitle('  hello  ')).toBe('hello');
    expect([...conversationTitle('这周末想把那本书读完，'.repeat(10))].length).toBeLessThanOrEqual(40);
  });
});
