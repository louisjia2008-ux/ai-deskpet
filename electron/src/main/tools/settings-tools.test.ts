// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { ToolRegistry } from '../runtime/tool-registry';
import { channelPermitsTool, WECHAT_AUTO_APPROVE_CAPABILITIES } from '../security/channel-policy';
import { registerSettingsTools, SETTINGS_TOOL_IDS } from './settings-tools';

const setup = () => {
  const registry = new ToolRegistry();
  const host = { assertOwner: vi.fn(), list: vi.fn(async () => []), change: vi.fn(async () => ({ status: 'applied' as const, text: 'ok' })), undo: vi.fn(async () => 'undone'), open: vi.fn() };
  registerSettingsTools(registry, host);
  return { registry, host };
};
const context = { runId: 'run', taskId: 'task', signal: new AbortController().signal, assertAuthorized: () => undefined };

it('runs only for the owner’s own message', async () => {
  const { registry, host } = setup();
  host.assertOwner.mockImplementation(() => { throw new Error('tool.channelBlocked'); });
  for (const [id, input] of [['settings.list', {}], ['settings.change', { setting: '写日记', value: '开' }], ['settings.undo', {}], ['settings.open', { page: 'permissions' }]] as const)
    await expect(registry.get(id).execute(input, context)).rejects.toThrow('tool.channelBlocked');
  expect(host.change).not.toHaveBeenCalled(); expect(host.undo).not.toHaveBeenCalled(); expect(host.open).not.toHaveBeenCalled();
});

it('never writes without a permission for this operation', async () => {
  const { registry, host } = setup();
  await expect(registry.get('settings.change').execute({ setting: '写日记', value: '开' }, { runId: 'run', taskId: 'task', signal: context.signal })).rejects.toThrow();
  expect(host.change).not.toHaveBeenCalled();
  expect(await registry.get('settings.change').execute({ setting: '写日记', value: '开' }, context)).toEqual({ status: 'applied', text: 'ok' });
});

it('is offered on the desktop and in the owner’s WeChat chat, and to nobody else', () => {
  const wechat = { origin: 'wechat', binding: 'b', sessionId: 's', memories: 'all' } as const;
  for (const id of SETTINGS_TOOL_IDS) expect(channelPermitsTool({ origin: 'desktop' } as Parameters<typeof channelPermitsTool>[0], id)).toBe(true);
  for (const id of ['settings.list', 'settings.change', 'settings.undo']) expect(channelPermitsTool(wechat, id)).toBe(true);
  expect(channelPermitsTool(wechat, 'settings.open')).toBe(false);
  for (const id of SETTINGS_TOOL_IDS) {
    expect(channelPermitsTool({ ...wechat, group: { id: 'g', web: true } } as unknown as Parameters<typeof channelPermitsTool>[0], id)).toBe(false);
    expect(channelPermitsTool({ origin: 'telegram' } as Parameters<typeof channelPermitsTool>[0], id)).toBe(false);
    expect(channelPermitsTool({ origin: 'qq' } as Parameters<typeof channelPermitsTool>[0], id)).toBe(false);
  }
  expect(WECHAT_AUTO_APPROVE_CAPABILITIES.has('settings.write')).toBe(true);
});
