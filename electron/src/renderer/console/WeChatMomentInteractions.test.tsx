import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { WeChatSocialAPI } from '../../shared/wechat-social';
import { WeChatMomentInteractions } from './WeChatMomentInteractions';

afterEach(cleanup);

const posts = [
  { id: '12345678-1234-4000-8000-123456789001', author: '甲', text: '早上的桂花', images: 1, at: 1795744800000 },
  { id: '12345678-1234-4000-8000-123456789002', author: '乙', text: '傍晚散步', images: 2, at: 1795744900000 },
];
const editToken = '12345678-1234-4000-8000-123456789003';
const setup = (settings: Omit<Awaited<ReturnType<WeChatSocialAPI['getMomentAutomation']>>, 'editToken'> = { likes: false, comments: false, available: true }) => {
  const api = {
    getModels: vi.fn(async () => ['fixture:small', 'fixture:large']),
    getMomentAutomation: vi.fn<WeChatSocialAPI['getMomentAutomation']>(async () => ({ ...settings, editToken })),
    setMomentAutomation: vi.fn<WeChatSocialAPI['setMomentAutomation']>(async () => undefined),
    listSocialMoments: vi.fn<WeChatSocialAPI['listSocialMoments']>(async () => ({ posts, truncated: false })),
    interactMoment: vi.fn<WeChatSocialAPI['interactMoment']>(async () => ({ status: 'sent' })),
  };
  render(<WeChatMomentInteractions api={api} locale="zh-CN" disabled={false} />);
  return api;
};

it('saves likes and comments independently and displays the completed and unconfirmed actions separately', async () => {
  const api = setup({ likes: false, comments: false, available: true, lastAttempt: { at: posts[0]!.at, like: 'sent', comment: 'uncertain' } });
  const likes = await screen.findByRole('checkbox', { name: '自动点赞' });
  const comments = screen.getByRole('checkbox', { name: '自动评论' });
  expect(likes).not.toBeChecked();
  expect(comments).not.toBeChecked();
  expect(comments).toHaveAccessibleDescription(/本机模型/u);
  expect(screen.getByText(/上次自动互动/u)).toHaveTextContent(/点赞 已完成.*评论 结果待确认/u);
  fireEvent.click(comments);
  expect(api.setMomentAutomation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '保存自动互动设置' }));
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenCalledExactlyOnceWith({ likes: false, comments: true, editToken }));
  expect(await screen.findByText('自动互动设置已保存。')).toBeVisible();
  expect(api.listSocialMoments).not.toHaveBeenCalled();
  expect(api.interactMoment).not.toHaveBeenCalled();
});

it('loads local models on demand and saves a Moments-only choice or follows the reply model', async () => {
  const api = setup({ likes: false, comments: true, available: true });
  const picker = await screen.findByRole('combobox', { name: '自动评论模型' });
  expect(picker).toHaveValue('');
  expect(api.getModels).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '读取本机模型' }));
  await screen.findByRole('option', { name: 'fixture:large' });
  expect(api.getModels).toHaveBeenCalledOnce();
  fireEvent.change(picker, { target: { value: 'fixture:large' } });
  const save = screen.getByRole('button', { name: '保存自动互动设置' });
  fireEvent.click(save);
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenCalledExactlyOnceWith({
    likes: false, comments: true, model: 'fixture:large', editToken,
  }));
  await waitFor(() => expect(save).toBeDisabled());
  fireEvent.change(picker, { target: { value: '' } });
  fireEvent.click(save);
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenLastCalledWith({
    likes: false, comments: true, model: null, editToken,
  }));
});

it('retains a missing model, blocks activating it, and permits switching off other interactions', async () => {
  const api = setup({ likes: true, comments: false, available: true, model: 'fixture:removed' });
  const picker = await screen.findByRole('combobox', { name: '自动评论模型' });
  expect(picker).toHaveValue('fixture:removed');
  const comments = screen.getByRole('checkbox', { name: '自动评论' });
  const save = screen.getByRole('button', { name: '保存自动互动设置' });
  fireEvent.click(comments);
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '读取本机模型' }));
  expect(await screen.findByRole('option', { name: 'fixture:removed · 当前不可用' })).toBeDisabled();
  expect(picker).toHaveValue('fixture:removed');
  expect(save).toBeDisabled();
  fireEvent.click(comments);
  fireEvent.click(screen.getByRole('checkbox', { name: '自动点赞' }));
  fireEvent.click(save);
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenCalledExactlyOnceWith({ likes: false, comments: false, editToken }));
});

it('holds an unsaved model selection if it disappears when the catalogue is refreshed', async () => {
  const api = setup({ likes: false, comments: true, available: true });
  const picker = await screen.findByRole('combobox', { name: '自动评论模型' });
  fireEvent.click(screen.getByRole('button', { name: '读取本机模型' }));
  await screen.findByRole('option', { name: 'fixture:large' });
  fireEvent.change(picker, { target: { value: 'fixture:large' } });
  api.getModels.mockResolvedValueOnce(['fixture:small']);
  fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
  expect(await screen.findByRole('option', { name: 'fixture:large · 当前不可用' })).toBeDisabled();
  expect(picker).toHaveValue('fixture:large');
  expect(screen.getByRole('button', { name: '保存自动互动设置' })).toBeDisabled();
  expect(api.setMomentAutomation).not.toHaveBeenCalled();
});

it('turns off active comments offline and keeps the saved model without querying the local service', async () => {
  const api = setup({ likes: false, comments: true, model: 'fixture:saved', available: false });
  const comments = await screen.findByRole('checkbox', { name: '自动评论' });
  expect(screen.getByRole('checkbox', { name: '自动点赞' })).toBeDisabled();
  const model = screen.getByRole('combobox', { name: '自动评论模型' });
  expect(model).toHaveValue('fixture:saved');
  expect(model).toBeDisabled();
  expect(screen.getByRole('button', { name: '读取本机模型' })).toBeDisabled();
  fireEvent.click(comments);
  fireEvent.click(screen.getByRole('button', { name: '保存自动互动设置' }));
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenCalledExactlyOnceWith({ likes: false, comments: false, editToken }));
  await waitFor(() => expect(comments).toBeDisabled());
  expect(api.getModels).not.toHaveBeenCalled();
});

it('can switch off automatic comments while a manual like is waiting for WeChat', async () => {
  const api = setup({ likes: false, comments: true, available: true });
  const comments = await screen.findByRole('checkbox', { name: '自动评论' });
  let finishLike!: (value: { status: 'sent' }) => void;
  api.interactMoment.mockImplementationOnce(() => new Promise(resolve => { finishLike = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: '读取好友动态' }));
  fireEvent.click(await screen.findByRole('radio', { name: /甲.*早上的桂花/u }));
  fireEvent.click(screen.getByRole('button', { name: '点赞' }));
  expect(screen.getByRole('button', { name: '刷新动态' })).toBeDisabled();

  expect(comments).toBeEnabled();
  fireEvent.click(comments);
  fireEvent.click(screen.getByRole('button', { name: '保存自动互动设置' }));
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenCalledExactlyOnceWith({ likes: false, comments: false, editToken }));
  expect(await screen.findByText('自动互动设置已保存。')).toBeVisible();
  expect(api.interactMoment).toHaveBeenCalledExactlyOnceWith({ id: posts[0]!.id, action: 'like' });

  await act(async () => finishLike({ status: 'sent' }));
  expect(await screen.findByText('已为这条动态点赞。')).toBeVisible();
});

it('reloads stale settings before saving changes for a new account', async () => {
  const api = setup();
  fireEvent.click(await screen.findByRole('checkbox', { name: '自动评论' }));
  api.setMomentAutomation.mockRejectedValueOnce(new Error('stale fixture'));
  fireEvent.click(screen.getByRole('button', { name: '保存自动互动设置' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('未能保存');
  const newToken = '12345678-1234-4000-8000-123456789004';
  api.getMomentAutomation.mockResolvedValueOnce({ likes: false, comments: false, available: true, editToken: newToken });
  fireEvent.click(screen.getByRole('button', { name: '刷新自动互动状态' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: '自动评论' })).not.toBeChecked());
  fireEvent.click(screen.getByRole('checkbox', { name: '自动点赞' }));
  fireEvent.click(screen.getByRole('button', { name: '保存自动互动设置' }));
  await waitFor(() => expect(api.setMomentAutomation).toHaveBeenLastCalledWith({ likes: true, comments: false, editToken: newToken }));
});

it('keeps drafts with their chosen post and sends only the selected post ID', async () => {
  const api = setup();
  fireEvent.click(screen.getByRole('button', { name: '读取好友动态' }));
  expect(await screen.findByRole('radio', { name: /乙.*傍晚散步/u })).not.toBeChecked();
  expect(screen.queryByRole('button', { name: '发表评论' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /甲.*早上的桂花/u }));
  fireEvent.change(screen.getByRole('textbox', { name: '评论内容' }), { target: { value: '好香' } });
  fireEvent.click(screen.getByRole('radio', { name: /乙.*傍晚散步/u }));
  expect(screen.getByRole('textbox', { name: '评论内容' })).toHaveValue('');
  expect(screen.getByRole('button', { name: '发表评论' })).toBeDisabled();
  api.interactMoment.mockResolvedValueOnce({ status: 'already' });
  fireEvent.click(screen.getByRole('button', { name: '点赞' }));
  expect(await screen.findByText('这条动态已经点过赞。')).toBeVisible();
  expect(screen.getByRole('button', { name: '已点赞' })).toBeDisabled();
  expect(api.interactMoment).toHaveBeenCalledExactlyOnceWith({ id: posts[1]!.id, action: 'like' });
  fireEvent.click(screen.getByRole('radio', { name: /甲.*早上的桂花/u }));
  expect(screen.getByRole('textbox', { name: '评论内容' })).toHaveValue('好香');
  fireEvent.click(screen.getByRole('button', { name: '发表评论' }));
  expect(await screen.findByText('评论已发表。')).toBeVisible();
  expect(api.interactMoment).toHaveBeenLastCalledWith({ id: posts[0]!.id, action: 'comment', comment: '好香' });
});

it('keeps an uncertain action blocked and clears stale selections on refresh', async () => {
  const api = setup();
  api.interactMoment.mockRejectedValueOnce(new Error('fixture'));
  fireEvent.click(screen.getByRole('button', { name: '读取好友动态' }));
  fireEvent.click(await screen.findByRole('radio', { name: /乙.*傍晚散步/u }));
  fireEvent.click(screen.getByRole('button', { name: '点赞' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/结果待确认/u);
  expect(screen.getByRole('button', { name: '点赞' })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: '评论内容' })).toBeDisabled();
  api.listSocialMoments.mockResolvedValueOnce({ posts: [], truncated: false });
  fireEvent.click(screen.getByRole('button', { name: '刷新动态' }));
  expect(await screen.findByText('近 24 小时没有可互动的文字动态。')).toBeVisible();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(api.interactMoment).toHaveBeenCalledTimes(1);
});
