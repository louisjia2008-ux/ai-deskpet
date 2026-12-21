import { expect, it } from 'vitest';
import { delegationInstruction } from './wechat-owner-commands';

it('carries the link the owner sent just before "整理这篇"', () => {
  const link = 'https://x.com/someone/status/2132159151375876178?s=46';
  expect(delegationInstruction('帮我总结这篇文章', [link])).toBe(`帮我总结这篇文章（参考你之前发的：${link}）`);
});

it('keeps the newest earlier messages that fit and never drops the request itself', () => {
  const old = '甲'.repeat(280), recent = 'https://example.com/a';
  expect(delegationInstruction('总结一下', [old, recent])).toBe(`总结一下（参考你之前发的：${recent}）`);
  expect([...delegationInstruction('总结一下', ['乙'.repeat(100), '丙'.repeat(100)])!].length).toBeLessThanOrEqual(290);
  expect(delegationInstruction('总结一下', [])).toBe('总结一下');
  expect(delegationInstruction('丁'.repeat(146), [recent])).toBeNull();
});
