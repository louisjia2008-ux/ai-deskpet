declare module '*reply_policy.cjs' {
  export const maximumOwnerTurnLength: number;
  export function validOwnerTurn(text: unknown): boolean;
  export function companionName(value?: string): string;
  export function escapeRegExp(value: string): string;
  export function stripCompanionMention(text: string, name?: string, bare?: boolean): string;
  export const ownerTurnGuidance: string;
  export const ownerBubbleGuidance: string;
  export function segmentedOwnerReply(input: { target: string; split: boolean; text: string; quote?: string | undefined }): boolean;
  export function replyParts(reply: string, lines?: readonly string[]): string[];
  export function plainReplyPlan(text: string, incoming: string, name?: string, options?: {stripMention?: boolean; chinese?: boolean; split?: boolean}): {reply: string; parts?: string[]} | null;
  export function plainReply(text: string, incoming: string, name?: string, options?: {stripMention?: boolean; chinese?: boolean}): string | null;
}
