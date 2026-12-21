import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttentionAPI, HealthItem, HealthSnapshot } from '../../shared/attention';
import { HealthPanel } from './HealthPanel';

const entry = (feature: HealthItem['feature'], state: HealthItem['state'], patch: Partial<HealthItem> = {}): HealthItem =>
  ({ feature, state, lastSuccessAt: null, lastFailureAt: null, errorCode: null, failures: 0, sinceLaunch: false, ...patch });
const fixture = (items: HealthItem[]) => {
  const snapshot: HealthSnapshot = { checkedAt: '2026-11-14T13:00:00.000Z', items, issues: items.filter((item) => item.state === 'failing').length };
  const api = { snapshot: vi.fn(), acknowledge: vi.fn(), health: vi.fn(async () => structuredClone(snapshot)) } as unknown as AttentionAPI;
  return { api, onOpen: vi.fn() };
};
afterEach(cleanup);

describe('background status page', () => {
  it('puts the broken feature first with its reason in plain words and a way to fix it', async () => {
    const f = fixture([entry('wechat', 'ok'), entry('telegram', 'off'),
      entry('auto-memory', 'failing', { errorCode: 'provider.unsupportedParameter', failures: 2, lastFailureAt: '2026-11-14T12:36:33.000Z', sinceLaunch: true })]);
    render(<HealthPanel api={f.api} locale="zh-CN" onOpen={f.onOpen} />);
    expect(await screen.findByText('1 项没有正常工作')).toBeVisible();
    const cards = screen.getAllByRole('article');
    expect(within(cards[0]!).getByRole('heading')).toHaveTextContent('自动记忆');
    expect(within(cards[0]!).getByText(/模型不接受这次请求的参数设置/)).toBeVisible();
    expect(within(cards[0]!).getByText('连续失败 2 次')).toBeVisible();
    expect(within(cards[0]!).getByText(/本次启动以来/)).toBeVisible();
    expect(within(cards[2]!).getByRole('heading')).toHaveTextContent('Telegram');
    expect(within(cards[1]!).queryByRole('button')).toBeNull();
    fireEvent.click(within(cards[0]!).getByRole('button', { name: '去设置' }));
    expect(f.onOpen).toHaveBeenCalledWith('auto-memory');
  });

  it('tells the owner what to do about a skipped WeChat message and lets them mark it as seen', async () => {
    const failing = entry('wechat', 'failing', { errorCode: 'wechat.dropped', failures: 1, lastFailureAt: '2026-11-16T04:20:00.000Z', fingerprint: 'a'.repeat(64) });
    const f = fixture([failing]);
    const seen: HealthSnapshot = { checkedAt: '2026-11-16T13:00:00.000Z', items: [{ ...failing, acknowledged: true }], issues: 0 };
    const acknowledgeHealth = vi.fn(async () => seen);
    const onIssues = vi.fn();
    render(<HealthPanel api={{ ...f.api, acknowledgeHealth }} locale="zh-CN" onOpen={f.onOpen} onIssues={onIssues} />);
    const card = await screen.findByRole('article');
    expect(within(card).getByText('1 条消息没回')).toBeVisible();
    expect(within(card).getByText(/不用修。这是最近 24 小时的记录/)).toBeVisible();
    expect(within(card).queryByText(/上次成功/)).toBeNull();
    expect(within(card).getByText(/上次失败/)).toBeVisible();
    expect(onIssues).toHaveBeenLastCalledWith(1);
    fireEvent.click(within(card).getByRole('button', { name: '知道了' }));
    expect(await screen.findByText('没有新问题。有 1 项你已经知道了。')).toBeVisible();
    expect(acknowledgeHealth).toHaveBeenCalledWith({ key: 'wechat:0', fingerprint: 'a'.repeat(64) });
    expect(onIssues).toHaveBeenLastCalledWith(0);
    // Seen, but still failing: the badge keeps saying so.
    expect(within(screen.getByRole('article')).getByText('异常 · 已知道')).toBeVisible();
    expect(within(screen.getByRole('article')).queryByRole('button', { name: '知道了' })).toBeNull();
    expect(within(screen.getByRole('article')).getByRole('button', { name: '去设置' })).toBeVisible();
  });

  it('shows only the count of retained invalid diary copies on the knowledge card', async () => {
    const f = fixture([entry('knowledge', 'ok', { retainedInvalidDiaries: 2 })]);
    render(<HealthPanel api={f.api} locale="zh-CN" onOpen={f.onOpen} />);
    const card = await screen.findByRole('article');
    expect(within(card).getByRole('heading')).toHaveTextContent('知识库');
    expect(within(card).getByText('有 2 篇已失效但被你改过的日记副本。')).toBeVisible();
    expect(within(card).queryByRole('button', { name: '知道了' })).toBeNull();
  });

  it.each(['zh-CN', 'en'] as const)('explains where to retry only a retained pre-publish visibility failure in %s', async locale => {
    const f = fixture([entry('wechat-moments', 'failing', { errorCode: 'wechat.momentWindowError', momentStage: 'visibility' })]);
    render(<HealthPanel api={f.api} locale={locale} onOpen={f.onOpen} />);
    const card = within(await screen.findByRole('article'));
    const instruction = card.getByText(/重试这条朋友圈/u);
    expect(instruction).toHaveTextContent(locale === 'zh-CN' ? '还没点「发表」' : 'before pressing Post');
    expect(instruction).toHaveTextContent(locale === 'zh-CN' ? '如果这条草稿还在' : 'If the draft is still available');
    expect(instruction).toHaveTextContent(locale === 'zh-CN' ? '绑定的微信私聊' : 'linked private WeChat chat');
  });

  it.each(['wechat.momentUncertain', 'wechat.momentPublishUnconfirmed'])('asks the owner to verify %s on the phone even with a visibility stage', async errorCode => {
    const f = fixture([entry('wechat-moments', 'failing', { errorCode, momentStage: 'visibility' })]);
    render(<HealthPanel api={f.api} locale="zh-CN" onOpen={f.onOpen} />);
    const card = within(await screen.findByRole('article'));
    expect(card.getByRole('status')).toHaveTextContent('请在手机核对');
    expect(card.queryByText(/重试这条朋友圈/u)).toBeNull();
  });

  it('shows WeChat recovery and opens WeChat settings when proactive delivery fails its preflight', async () => {
    const f = fixture([entry('proactive', 'failing', { errorCode: 'wechat.drawer_state_unknown' })]);
    render(<HealthPanel api={f.api} locale="zh-CN" onOpen={f.onOpen} />);
    const card = await screen.findByRole('article');
    expect(within(card).getByRole('heading')).toHaveTextContent('主动消息');
    expect(within(card).getByRole('status')).toHaveTextContent('无法确认聊天详情面板的状态。');
    expect(within(card).getByText(/检查已绑定主人私聊的聊天详情面板/)).toBeVisible();
    fireEvent.click(within(card).getByRole('button', { name: '去设置' }));
    expect(f.onOpen).toHaveBeenCalledWith('wechat');
  });

  it('explains how to preserve an occupied WeChat draft and shows the digest failure window', async () => {
    const f = fixture([entry('wechat-group-digest', 'failing', { errorCode: 'wechat.send_draft_occupied', failures: 6, deliveryProgress: { sent: 0, total: 2 } })]);
    render(<HealthPanel api={f.api} locale="zh-CN" onOpen={f.onOpen} />);
    const card = within(await screen.findByRole('article'));
    expect(card.getByRole('status')).toHaveTextContent('微信输入框已有草稿。');
    expect(card.getByText(/先另存或写完发送/)).toBeVisible();
    expect(card.getByText('近 7 天失败 6 次')).toBeVisible();
    expect(card.getByText('已发 0/2 条')).toBeVisible();
  });

  it('says so when everything that is on works, and shows an unknown code as is', async () => {
    const f = fixture([entry('schedules', 'ok', { lastSuccessAt: '2026-11-14T07:00:00.000Z' })]);
    const { unmount } = render(<HealthPanel api={f.api} locale="en" onOpen={f.onOpen} />);
    expect(await screen.findByText('Everything that is turned on is working.')).toBeVisible();
    unmount();
    const g = fixture([entry('qq', 'failing', { errorCode: 'qq.gatewayClosed' })]);
    render(<HealthPanel api={g.api} locale="en" onOpen={g.onOpen} />);
    expect(await screen.findByText(/qq\.gatewayClosed/, { selector: 'p' })).toBeVisible();
  });
});
