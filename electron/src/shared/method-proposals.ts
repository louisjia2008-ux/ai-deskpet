import { z } from 'zod';

/** Why she offers to keep a way of working: a finished multi-step task, the owner's correction, or the same kind of request again. */
export const methodProposalReasons = ['multi-step', 'correction', 'repeat'] as const;
export type MethodProposalReason = typeof methodProposalReasons[number];

const id = z.string().uuid();
const timestamp = z.iso.datetime();

/** One offer, tied to the reply it follows. Only the owner's choice changes its status. */
export const methodProposalSchema = z.object({
  id, sessionId: id, assistantMessageId: id, taskId: id.nullable(),
  /** The owner's own method this offer would improve, when the owner corrected work that followed it. */
  skillId: id.nullable(),
  reason: z.enum(methodProposalReasons),
  goal: z.string().max(240),
  status: z.enum(['pending', 'saved', 'dismissed', 'expired']),
  createdAt: timestamp, decidedAt: timestamp.nullable(), savedSkillId: id.nullable(),
}).strict();
export type MethodProposal = z.infer<typeof methodProposalSchema>;

/** A draft the owner reviews before anything is saved. */
export interface MethodDraft {
  name: string; text: string;
  /** `template`: no model was asked or its answer was not usable; the owner edits the outline instead. */
  source: 'model' | 'template';
  /** False when the conversation is private: the method can then only be kept for local models. */
  cloudAllowed: boolean;
  /** The method this draft revises, with the revision the owner is looking at. */
  revises?: { id: string; name: string; digest: string; revision: number } | undefined;
}

export const methodProposalInputs = {
  'chat-work:method-proposals': z.object({ sessionId: id }).strict(),
  'chat-work:draft-method': z.object({ id }).strict(),
  'chat-work:dismiss-method': z.object({ id }).strict(),
};

export interface MethodProposalApi {
  methodProposals?(sessionId: string): Promise<MethodProposal[]>;
  draftMethod?(id: string): Promise<MethodDraft>;
  dismissMethod?(id: string): Promise<void>;
}
