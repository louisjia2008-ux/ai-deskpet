import type { WeChatAssistant } from './wechat-channel';

/** What someone in a chat can get her to do. The page shows exactly this, and a test holds it against the program's own limits. */
export const boundaryAbilities = ['web', 'about', 'plans', 'settings', 'hands'] as const;
export type BoundaryAbility = (typeof boundaryAbilities)[number];
/** some: only what the owner picked. ask: every time with the owner's yes. */
export type BoundaryLevel = 'yes' | 'some' | 'ask' | 'no';
export type BoundaryPlace = 'desktop' | 'wechat' | 'qq' | 'telegram' | 'wechat-group' | 'qq-group' | 'wechat-friend';
type Abilities = Record<BoundaryAbility, BoundaryLevel>;

const NOTHING: Abilities = { web: 'no', about: 'no', plans: 'no', settings: 'no', hands: 'no' };

export function placeAbilities(place: BoundaryPlace, options: { web?: boolean; memories?: WeChatAssistant['memories']; memoryAllowed?: boolean } = {}): Abilities {
  switch (place) {
    case 'desktop': return { web: 'yes', about: 'yes', plans: 'yes', settings: 'yes', hands: 'ask' };
    case 'wechat': return { web: 'yes', about: options.memories === 'selected' ? 'some' : 'yes', plans: 'yes', settings: 'yes', hands: 'ask' };
    case 'qq': return { ...NOTHING, web: 'yes', about: 'some', plans: 'ask' };
    case 'telegram': return { ...NOTHING, web: 'yes', about: options.memoryAllowed ? 'some' : 'no', hands: 'ask' };
    case 'wechat-group': return { ...NOTHING, web: options.web ? 'yes' : 'no' };
    case 'qq-group': return { ...NOTHING, web: 'yes' };
    case 'wechat-friend': return NOTHING;
  }
}
