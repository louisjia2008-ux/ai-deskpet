import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeskPetApi, ProviderConfig } from '../../shared';
import type { WeChatChannelState, WeChatCloudState } from '../../shared/wechat-channel';
import { ChatBoundaries } from './ChatBoundaries';

const previous = window.deskpet;
const groupId = 'a'.repeat(32), friendId = 'b'.repeat(32), cloudId = '11111111-1111-4111-8111-111111111111';
const provider = { id: cloudId, kind: 'openai', name: '云服务', baseUrl: 'https://example.test/v1', model: 'cloud-model', enabled: true, supportsTools: true, secretState: 'configured' } as ProviderConfig;
let state: WeChatChannelState, cloud: WeChatCloudState, only: boolean;

beforeEach(() => {
  only = false;
  const policy = { mode: 'mentions', sender: null } as const;
  state = { configured: true, groupName: null, state: 'running', stale: false, paused: false, privateStatus: 'ready', groupStatus: null, pending: 0, uncertain: 0, groupPolicy: policy,
    groups: [{ id: groupId, title: '球友群', policy, status: 'ready', pending: 0, uncertain: 0 }], groupBindingSupported: true, friendReplySupported: true, roomPolicySupported: true, guestsPaused: false,
    reply: { model: 'small-local', split: false, stickers: false } };
  cloud = { available: true, assistant: { enabled: true, memories: 'selected', moments: false }, groupRules: {}, providers: [{ id: cloudId, name: '云服务', model: 'cloud-model', local: false, tools: true }],
    settings: { private: { providerId: cloudId, model: null }, groups: {}, friends: {} } };
  window.deskpet = {
    wechat: { getState: async () => state, getCloud: async () => cloud, getReplyFriends: async () => [{ id: friendId, title: '老张' }], removeReplyFriend: vi.fn(async () => []),
      configureGroup: vi.fn(async ({ policy: next }) => { state = { ...state, groups: [{ ...state.groups[0]!, policy: next }] }; return state; }),
      configureGroupRule: vi.fn(async ({ rule }) => { cloud = { ...cloud, groupRules: { [groupId]: rule } }; return cloud; }) },
    qq: { getState: async () => ({ bound: false, groups: [{ id: 'q', groupId: '12345', openToMembers: true }], providerId: null, model: null }), setGroupOpen: vi.fn(async () => ({})) },
    telegram: { getState: async () => ({ bound: false }) },
    owner: { getGuestsPaused: async () => only, setGuestsPaused: vi.fn(async (paused: boolean) => (only = paused)) },
  } as unknown as DeskPetApi;
});
afterEach(() => { cleanup(); window.deskpet = previous; });
const show = () => render(<ChatBoundaries locale="zh-CN" providers={[provider]} activeId={cloudId} openWeChat={() => undefined} />);

it('shows each chat with what she may do there, and where the words go', async () => {
  show();
  const you = within(await screen.findByRole('table', { name: '你' }));
  const mine = within(you.getByRole('row', { name: '微信私聊' }));
  expect(mine.getByRole('cell', { name: '改她的设置：可以' })).toBeTruthy();
  expect(mine.getByRole('cell', { name: '知道你的事：只限你挑的' })).toBeTruthy();
  expect(mine.getByText('云端 · cloud-model')).toBeTruthy();
  const group = within(within(screen.getByRole('table', { name: '群' })).getByRole('row', { name: '球友群' }));
  for (const ability of ['上网查', '知道你的事', '日程提醒', '改她的设置', '替你动手']) expect(group.getByRole('cell', { name: `${ability}：不行` })).toBeTruthy();
  expect(group.getByText('本机 · small-local')).toBeTruthy();
  expect(within(screen.getByRole('table', { name: '好友' })).getAllByRole('cell', { name: /：不行$/u })).toHaveLength(5);
  expect(screen.queryByRole('row', { name: 'Telegram' })).toBeNull();
});

it('changes when and how she speaks in a group right there', async () => {
  show();
  const group = within(await screen.findByRole('row', { name: '球友群' }));
  fireEvent.change(group.getByLabelText('什么时候说话'), { target: { value: 'lively' } });
  await waitFor(() => expect(window.deskpet.wechat!.configureGroup).toHaveBeenCalledWith({ groupId, policy: { mode: 'room', sender: null, level: 'lively' } }));
  await waitFor(() => expect(group.getByText(/只用她的本机模型/u)).toBeTruthy());
  await waitFor(() => expect(group.getByLabelText<HTMLInputElement>('可以上网查').disabled).toBe(false));
  fireEvent.click(group.getByLabelText('可以上网查'));
  await waitFor(() => expect(group.getByRole('cell', { name: '上网查：可以' })).toBeTruthy());
  expect(window.deskpet.wechat!.configureGroupRule).toHaveBeenCalledWith({ groupId, rule: { level: 'standard', extra: '', web: true } });
  fireEvent.change(within(screen.getByRole('row', { name: 'QQ 群 12345' })).getByLabelText('什么时候说话'), { target: { value: 'owner' } });
  await waitFor(() => expect(window.deskpet.qq.setGroupOpen).toHaveBeenCalledWith('q', false));
});

it('keeps to the owner with one switch, and asks before letting a friend go', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('只在和我的私聊里说话'));
  await waitFor(() => expect(screen.getByText('现在群和好友都得不到她的回复。')).toBeTruthy());
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: '停止回复' }).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: '停止回复' }));
  expect(window.deskpet.wechat!.removeReplyFriend).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('group', { name: '不再回复这位好友？' })).getByRole('button', { name: '停止回复' }));
  await waitFor(() => expect(window.deskpet.wechat!.removeReplyFriend).toHaveBeenCalledWith(friendId));
});

it('says so when a chat could not be read', async () => {
  window.deskpet.qq = { getState: async () => { throw new Error('offline'); } } as unknown as DeskPetApi['qq'];
  show();
  expect(await screen.findByText(/这个列表可能不全/u)).toBeTruthy();
});
