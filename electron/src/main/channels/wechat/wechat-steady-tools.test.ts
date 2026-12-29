import { expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistry } from '../../runtime/tool-registry';
import { registerChatCronTools } from '../../tools/chat-cron-tools';
import type { ChatCronService } from '../../domain/chat-cron-service';
import { WECHAT_CRON_CAPABILITIES } from '../../security/channel-policy';
import { wechatProviderTool, wechatToolRefusal } from './wechat-steady-tools';

it('keeps names, required fields, choices and hints while dropping what only the host checks', () => {
  const registry = new ToolRegistry();
  registry.register({ id: 'sample.tool', title: 'Sample', description: 'Does it.', capabilityId: 'time.read', risk: 'low', sideEffect: false,
    inputSchema: z.object({ id: z.string().uuid(), mode: z.enum(['a', 'b']).optional(), note: z.string().min(1).max(20).describe('Say why.') }).strict(), execute: async () => null });
  const tool = wechatProviderTool(registry.describe()[0]!);
  expect(tool).toEqual({ name: 'sample.tool', description: 'Sample. Does it.', parameters: { type: 'object', required: ['id', 'note'],
    properties: { id: { type: 'string', format: 'uuid' }, mode: { type: 'string', enum: ['a', 'b'] }, note: { type: 'string', maxLength: 20, description: 'Say why.' } } } });
});

it('shortens the recurring-task tools and offers only what a WeChat task may use', () => {
  const registry = new ToolRegistry();
  registerChatCronTools(registry, { service: {} as ChatCronService, context: () => null });
  const before = registry.describe(), after = before.map(wechatProviderTool);
  expect(after.map(tool => tool.name)).toEqual(before.map(tool => tool.id));
  expect(JSON.stringify(after).length).toBeLessThan(JSON.stringify(before).length * 0.6);
  const create = after.find(tool => tool.name === 'cron.create')!.parameters as { properties: { allowedCapabilities: { items: { enum: string[] } } } };
  expect(create.properties.allowedCapabilities.items.enum).toEqual(WECHAT_CRON_CAPABILITIES);
  // The registry's own schema, which checks every call, is untouched.
  expect(JSON.stringify(registry.describe())).toBe(JSON.stringify(before));
});

it('declines what this message does not allow, and nothing else', () => {
  const all = { delegation: true, noteSave: true, ownerWords: true }, none = { delegation: false, noteSave: false, ownerWords: false };
  for (const id of ['task.delegate', 'notes.save', 'reminder.create', 'calendar.add', 'calendar.undo', 'care.setFrequency']) {
    expect(wechatToolRefusal(id, all)).toBeUndefined();
    expect(wechatToolRefusal(id, none)).toMatchObject({ failure: { code: 'tool.notRequested' }, message: expect.stringMatching(/^(?:This message|Nothing|Not done)/u) });
  }
  for (const id of ['web.search', 'notes.search', 'cron.create', 'math.calculate']) expect(wechatToolRefusal(id, none)).toBeUndefined();
});
