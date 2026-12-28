import { z } from 'zod';

export const personalSourceSchema = z.enum(['calendar', 'mail']);
export type PersonalSource = z.infer<typeof personalSourceSchema>;

/** Which of the owner's Mac apps she may read. Both start off. */
export const personalSourceSettingsSchema = z.object({ calendar: z.boolean(), mail: z.boolean() }).strict();
export type PersonalSourceSettings = z.infer<typeof personalSourceSettingsSchema>;

export interface PersonalEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  location: string;
}

/** `denied` means macOS holds a refusal that only System Settings can change. */
export type PersonalSourceState = 'off' | 'on' | 'denied' | 'failed';

export interface PersonalSourcesStatus {
  supported: boolean;
  calendar: PersonalSourceState;
  mail: PersonalSourceState;
  /** Today and the coming week, as last read. Empty while the calendar is not connected. */
  events: PersonalEvent[];
  readAt: string | null;
  /** Whether her morning hello can carry the day, and where it goes. */
  morning: 'off' | 'desktop' | 'wechat';
}

export const calendarReceiptSchema = z.object({
  eventId: z.string().min(1).max(512), title: z.string().min(1).max(240),
  start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }), allDay: z.boolean(),
  calendar: z.string().max(240), timeZone: z.string().min(1).max(128), undone: z.literal(true).optional(),
}).strict();
/** An event she added from this reply. The owner can take it back from the same place. */
export type CalendarReceipt = z.infer<typeof calendarReceiptSchema>;

export interface PersonalSourcesApi {
  status(): Promise<PersonalSourcesStatus>;
  connect(source: PersonalSource): Promise<PersonalSourcesStatus>;
  disconnect(source: PersonalSource): Promise<PersonalSourcesStatus>;
  openSystemSettings(source: PersonalSource): Promise<void>;
  undoEvent(messageId: string, eventId: string): Promise<'removed' | 'missing' | 'changed'>;
  onChanged(listener: () => void): () => void;
}
