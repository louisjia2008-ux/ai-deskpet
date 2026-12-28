// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ownerStep } from './browser-rules';
import { publicWebUrl } from './web-address';
import type { ElementFacts } from './page-script';

const facts = (extra: Partial<ElementFacts>): ElementFacts => ({ kind: 'button', name: extra.words ?? '', words: '', x: 1, y: 1, reachable: true, disabled: false, link: '', linkAction: false,
  submit: false, search: false, toggle: false, text: false, select: false, secret: false, ...extra });

describe('steps that stay with the owner', () => {
  it.each(['立即付款', '发送', '提交申请', '确认预订', '登录', '删除', '同意并继续', '保存', 'Pay now', 'Place order', 'Send message', 'Sign in', 'I agree', 'Delete', 'Check out', 'OK', 'Log out', '$15', '💝 $25', '¥ 99', '30元'])(
    'leaves the button “%s”', words => { expect(ownerStep(facts({ words }))).toBe('commit'); });
  it('leaves any form submission, unnamed control and secret field, whatever they are called', () => {
    expect(ownerStep(facts({ words: '下一步', submit: true }))).toBe('commit');
    expect(ownerStep(facts({}))).toBe('unnamed');
    expect(ownerStep(facts({ words: '继续', secret: true, text: true }))).toBe('secret');
  });
  it('leaves links that act on something, by their text or their address', () => {
    for (const words of ['提交订单', '发送', 'Place your order', 'Send']) expect(ownerStep(facts({ kind: 'link', words, link: 'https://a.test/next' }))).toBe('commit');
    expect(ownerStep(facts({ kind: 'link', words: '退订', link: 'https://a.test/x' }))).toBe('commit');
    expect(ownerStep(facts({ kind: 'link', words: '点这里', link: 'https://a.test/account/delete?id=1' }))).toBe('commit');
    expect(ownerStep(facts({ kind: 'link', words: '发送', link: 'https://a.test/#', linkAction: true }))).toBe('commit');
  });
});

describe('steps she may take', () => {
  it('opens ordinary links, fills fields, uses search, tabs and options', () => {
    expect(ownerStep(facts({ kind: 'link', words: '历史订单', link: 'https://a.test/orders' }))).toBeNull();
    expect(ownerStep(facts({ kind: 'link', words: 'Sign in', link: 'https://a.test/login' }))).toBeNull();
    expect(ownerStep(facts({ kind: 'text box', words: '留言', text: true }))).toBeNull();
    expect(ownerStep(facts({ words: '搜索', submit: true, search: true }))).toBeNull();
    expect(ownerStep(facts({ words: 'Submit', submit: true, search: true }))).toBeNull();
    expect(ownerStep(facts({ kind: 'tab', words: '周三', toggle: true }))).toBeNull();
    expect(ownerStep(facts({ words: '展开更多' }))).toBeNull();
  });
});

it('keeps her browser on the public web', () => {
  for (const good of ['https://example.com/a?b=1', 'wss://example.com/live', 'https://93.184.216.34/']) expect(publicWebUrl(good)).toBe(true);
  for (const bad of ['http://example.com', 'https://localhost/', 'https://127.0.0.1/', 'https://192.168.1.1/', 'https://[::1]/', 'https://printer.local/', 'https://router/', 'file:///etc/passwd', 'chrome://version', 'x'])
    expect(publicWebUrl(bad)).toBe(false);
});
