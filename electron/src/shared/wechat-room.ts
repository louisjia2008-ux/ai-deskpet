import { z } from 'zod';

/** How often she may join a group nobody called her in. The listener enforces these numbers; the model cannot raise them. */
export const ROOM_TALK_LEVELS = ['quiet', 'normal', 'lively'] as const;
export type RoomTalkLevel = (typeof ROOM_TALK_LEVELS)[number];
export const ROOM_TALK_LIMITS: Record<RoomTalkLevel, { gapMinutes: number; perDay: number }> = {
  quiet: { gapMinutes: 45, perDay: 6 },
  normal: { gapMinutes: 12, perDay: 20 },
  lively: { gapMinutes: 4, perDay: 50 },
};
export const ROOM_LINES = 24;
export const ROOM_LINE_LENGTH = 160;

/** One thing said in the group. Members have a letter, never their name or account: neither helps her answer, and a name can carry an order. */
export const roomLineSchema = z.strictObject({
  who: z.string().regex(/^(?:you|owner|[A-Z])$/u),
  text: z.string().min(1).max(ROOM_LINE_LENGTH * 2).refine(value => [...value].length <= ROOM_LINE_LENGTH && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)),
});
export type RoomLine = z.infer<typeof roomLineSchema>;
export const roomTalkSchema = z.strictObject({
  level: z.enum(ROOM_TALK_LEVELS),
  /** Someone wrote her name without an @. */
  called: z.boolean(),
  lines: z.array(roomLineSchema).min(1).max(ROOM_LINES),
}).refine(value => !['you', 'owner'].includes(value.lines.at(-1)!.who) || value.lines.at(-1)!.who === 'owner');
export type RoomTalk = z.infer<typeof roomTalkSchema>;
