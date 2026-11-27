import { z } from 'zod';
import { wechatModelSchema } from './wechat-channel';

export const wechatMomentCommentSchema = z.string().refine(value => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(value))
  .pipe(z.string().trim().min(1).max(120));
const selectionId = z.string().uuid();
export const wechatMomentInteractionSchema = z.discriminatedUnion('action', [
  z.strictObject({ id: selectionId, action: z.literal('like') }),
  z.strictObject({ id: selectionId, action: z.literal('comment'), comment: wechatMomentCommentSchema }),
]);
export const wechatMomentInteractionResultSchema = z.strictObject({ status: z.enum(['sent', 'already', 'unavailable', 'uncertain']) });
export type WeChatMomentInteraction = z.infer<typeof wechatMomentInteractionSchema>;
export type WeChatMomentInteractionResult = z.infer<typeof wechatMomentInteractionResultSchema>;
/** Console times are Unix milliseconds. The worker's cached post uses seconds. */
export interface WeChatSocialMoment { id: string; author: string; text: string; images: number; at: number }
export const wechatMomentAutomationSchema = z.strictObject({
  likes: z.boolean(), comments: z.boolean(), editToken: z.uuid(),
  /** Omitted by older consoles; null follows the current WeChat reply model. */
  model: wechatModelSchema.nullable().optional(),
});
export type WeChatMomentAutomationSettings = z.infer<typeof wechatMomentAutomationSchema>;
export const wechatMomentAttemptSchema = z.strictObject({
  at: z.number().int().nonnegative(),
  like: wechatMomentInteractionResultSchema.shape.status.optional(),
  comment: z.enum([...wechatMomentInteractionResultSchema.shape.status.options, 'skipped', 'model-error']).optional(),
});
export interface WeChatMomentAutomationState extends WeChatMomentAutomationSettings {
  available: boolean;
  lastAttempt?: z.infer<typeof wechatMomentAttemptSchema>;
}
export interface WeChatSocialAPI {
  getMomentAutomation(): Promise<WeChatMomentAutomationState>;
  setMomentAutomation(input: WeChatMomentAutomationSettings): Promise<void>;
  listSocialMoments(): Promise<{ posts: WeChatSocialMoment[]; truncated: boolean }>;
  interactMoment(input: WeChatMomentInteraction): Promise<WeChatMomentInteractionResult>;
}
