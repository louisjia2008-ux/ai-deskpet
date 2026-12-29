import { expect, it } from 'vitest';
import { boundaryAbilities, placeAbilities, type BoundaryAbility, type BoundaryPlace } from '../../shared/chat-boundaries';
import { channelPermitsTool } from './channel-policy';
import { qqChannel, type ChannelContext } from './execution-context';

const id = '00000000-0000-4000-8000-000000000001';
const wechat = { origin: 'wechat', binding: 'a'.repeat(64), sessionId: id, memories: 'all' } as const;
const contexts = {
  desktop: { origin: 'desktop' },
  wechat,
  qq: qqChannel({ bindingId: id, senderId: 'owner', authorityId: id }),
  telegram: { origin: 'telegram', bindingId: id, chatId: '1', userId: '1', memoryAllowed: false },
  'wechat-group': { ...wechat, group: { id: 'b'.repeat(32), web: false } },
  'qq-group': qqChannel({ bindingId: id, senderId: 'group:1', authorityId: id }),
} as unknown as Record<Exclude<BoundaryPlace, 'wechat-friend'>, ChannelContext>;
/** One tool that stands for each kind of thing. What she knows about the owner is not a tool. */
const tools: Partial<Record<BoundaryAbility, readonly string[]>> = {
  web: ['web.search', 'web.read'], plans: ['cron.create'], settings: ['settings.change'], hands: ['workspace.write', 'browser.open'],
};

it('shows on the page what the program really allows in each chat', () => {
  for (const [place, context] of Object.entries(contexts)) {
    const shown = placeAbilities(place as BoundaryPlace, { web: false });
    for (const ability of boundaryAbilities) {
      const names = tools[ability];
      if (names) expect(names.some(name => channelPermitsTool(context, name)), `${place} ${ability}`).toBe(shown[ability] !== 'no');
    }
  }
  const open = { ...wechat, group: { id: 'b'.repeat(32), web: true } } as unknown as ChannelContext;
  expect(channelPermitsTool(open, 'web.search')).toBe(placeAbilities('wechat-group', { web: true }).web === 'yes');
});

it('gives a friend nothing but talk', () => {
  expect(Object.values(placeAbilities('wechat-friend')).every(level => level === 'no')).toBe(true);
});
