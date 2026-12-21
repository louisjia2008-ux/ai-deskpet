export interface CompanionRecentStatus {
  text: string;
  updatedAt: string | null;
  localOnly: boolean;
  containsLocal: boolean;
  /** The summary is written by the owner's model in the background (off by default). */
  modelSummary: boolean;
}

export interface CompanionRecentAPI {
  status(): Promise<CompanionRecentStatus>;
  onChanged(listener: () => void): () => void;
  clear(): Promise<CompanionRecentStatus>;
  setLocalOnly(localOnly: boolean): Promise<CompanionRecentStatus>;
  setModelSummary(enabled: boolean): Promise<CompanionRecentStatus>;
}
