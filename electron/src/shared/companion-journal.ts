import { z } from 'zod';

export const companionPreferencesSchema = z.object({
  frequency: z.enum(['few', 'normal', 'more']), destination: z.enum(['desktop', 'wechat', 'both']),
  wechatVoice: z.boolean(), diaryEnabled: z.boolean(),
}).strict();
export type CompanionPreferences = z.infer<typeof companionPreferencesSchema>;
export const defaultCompanionPreferences = (): CompanionPreferences => ({ frequency: 'normal', destination: 'desktop', wechatVoice: false, diaryEnabled: false });
// World events have their own lineage. They must never masquerade as owner chat messages.
export const minecraftDiaryProvenanceSchema = z.object({
  worldId: z.uuid(), firstGameDay: z.number().int().positive(), lastGameDay: z.number().int().positive(),
  events: z.array(z.object({ id: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/u) }).strict()).min(1).max(24),
}).strict();
export const diaryEntrySchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u), text: z.string().trim().min(1).max(6000), summary: z.string().trim().max(600),
  revision: z.number().int().positive(), edited: z.boolean(), createdAt: z.iso.datetime(),
  sources: z.array(z.object({ id: z.string(), digest: z.string() }).strict()).max(120),
  memories: z.array(z.object({ id: z.string(), revision: z.number().int().positive() }).strict()).max(30),
  minecraft: minecraftDiaryProvenanceSchema.optional(),
}).strict();
export type DiaryEntry = z.infer<typeof diaryEntrySchema>;
export const diaryRetrySchema = diaryEntrySchema.pick({ date: true, revision: true });
export type DiaryRetry = z.infer<typeof diaryRetrySchema>;
export const diaryFailureSchema = diaryRetrySchema.extend({ code: z.string().min(1).max(100) });
export type DiaryFailure = z.infer<typeof diaryFailureSchema>;
export type DiaryWriteOutcome = 'written' | 'full' | 'busy' | 'unavailable' | 'stale' | 'no-material' | 'failed';
export interface CompanionJournalAPI {
  preferences(): Promise<CompanionPreferences>; configure(value: CompanionPreferences): Promise<CompanionPreferences>;
  list(): Promise<DiaryEntry[]>; edit(input: { date: string; revision: number; text: string }): Promise<void>;
  failures(): Promise<DiaryFailure[]>;
  retry(input: DiaryRetry): Promise<DiaryWriteOutcome>;
  remove(input: { date: string; revision: number }): Promise<void>;
}
