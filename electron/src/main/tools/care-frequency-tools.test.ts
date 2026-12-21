import { expect, it, vi } from 'vitest';
import { ToolRegistry } from '../runtime/tool-registry';
import { channelPermitsTool } from '../security/channel-policy';
import { qqChannel } from '../security/execution-context';
import { parseCareFrequencyCommand } from '../../shared/care-frequency';
import { registerCareFrequencyTools } from './care-frequency-tools';

it('exposes the bounded tools to paired private WeChat, with group, QQ and Telegram excluded', () => {
  const owner = { origin: 'wechat', binding: 'a'.repeat(64), sessionId: 's', memories: 'selected' } as const;
  const group = { ...owner, group: { id: 'b'.repeat(32), web: true } };
  for (const id of ['care.getFrequency', 'care.setFrequency']) {
    expect(channelPermitsTool(owner, id)).toBe(true);
    expect(channelPermitsTool(group, id)).toBe(false);
    expect(channelPermitsTool(qqChannel({ bindingId: 'b', senderId: 's' }), id)).toBe(false);
    expect(channelPermitsTool({ origin: 'telegram', bindingId: 'b', userId: 'u', chatId: 'c', memoryAllowed: true }, id)).toBe(false);
  }
});

it('separates read, confirmed desktop writes and a WeChat proposal that the verified owner must send back', async () => {
  const registry = new ToolRegistry();
  const host = { owner: vi.fn<() => 'desktop' | 'wechat'>(() => 'wechat'), read: vi.fn(() => 'saved limits'),
    propose: vi.fn(), set: vi.fn(async (_value: string, guard: () => void) => { guard(); return 'new limits'; }) };
  registerCareFrequencyTools(registry, host);
  const context = { runId: 'run', taskId: 'call', signal: new AbortController().signal, assertAuthorized: vi.fn() };
  expect(await registry.get('care.getFrequency').execute({}, context)).toEqual({ settings: 'saved limits' });
  const set = registry.get('care.setFrequency');
  const proposal = await set.execute({ frequency: 'often' }, context) as { confirmText: string; status: string };
  expect(proposal.status).toBe('needs-owner-confirmation');
  expect(host.propose).toHaveBeenCalledWith('run', expect.stringContaining(proposal.confirmText));
  expect(parseCareFrequencyCommand(proposal.confirmText)?.frequency).toBe('often');
  expect(host.set).not.toHaveBeenCalled();
  host.owner.mockReturnValue('desktop');
  expect(await set.execute({ frequency: 'rare' }, context)).toEqual({ status: 'applied', settings: 'new limits' });
  expect(host.set).toHaveBeenCalledExactlyOnceWith('rare', expect.any(Function));
  await expect(set.execute({ frequency: 'rare', enabled: true }, context)).rejects.toThrow();
  await expect(set.execute({ frequency: 'normal' }, { runId: context.runId, taskId: context.taskId, signal: context.signal })).rejects.toThrow();
  context.assertAuthorized.mockImplementation(() => { throw Error('revoked'); });
  await expect(set.execute({ frequency: 'normal' }, context)).rejects.toThrow('revoked');
  expect(host.set).toHaveBeenCalledTimes(1);
});
