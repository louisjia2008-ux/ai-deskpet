export interface OwnerSettingChange { id: string; name: string; before: string; after: string; at: string; undone: boolean }
export interface OwnerControlsView {
  summary: { enabled: boolean; time: string };
  askBeforeWeb: boolean;
  /** Newest first. */
  changes: OwnerSettingChange[];
}
export const ownerSwitches = ['daily-summary', 'ask-before-web'] as const;
export interface OwnerControlsAPI {
  get(): Promise<OwnerControlsView>;
  /** `value` is what the setting itself stores: on, off or a time. */
  set(input: { setting: typeof ownerSwitches[number]; value: string }): Promise<OwnerControlsView>;
  /** Says in words what happened, since a setting changed again later is left alone. */
  undo(id: string): Promise<{ text: string; view: OwnerControlsView }>;
  keepTrial(scheduleId: string): Promise<void>;
  /** Groups and friends get no answer while this is on. */
  getGuestsPaused(): Promise<boolean>;
  setGuestsPaused(paused: boolean): Promise<boolean>;
  onSettingsRequested(listener: (page: string) => void): () => void;
}
