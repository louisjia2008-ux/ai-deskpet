import { expect, it } from 'vitest';
import { wechatLine } from './wechat-line';
it('makes one printable line that fits a message', () => {
  expect(wechatLine('今天的小结\n做完 1 件：早间新闻\r\n\n等你决定：x')).toBe('今天的小结 ｜ 做完 1 件：早间新闻 ｜ 等你决定：x');
  expect(wechatLine('a\u200b\u2028b\u3000c\td')).toBe('ab cd');
  const long = wechatLine(`开头\n${'很长👍'.repeat(400)}`);
  expect([...long]).toHaveLength(480); expect(long.endsWith('…')).toBe(true);
});
