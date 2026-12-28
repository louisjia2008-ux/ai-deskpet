/** Why the last daily backup did not work. */
export type DailyBackupError = 'backup.folderMissing' | 'backup.noSpace' | 'backup.noPermission' | 'backup.tooLarge' | 'backup.verifyFailed' | 'backup.failed';

export interface DailyBackupStatus {
  enabled: boolean;
  /** Where the copies go, or null before the owner has chosen. */
  folder: string | null;
  /** On the same disk as her data, so one broken disk loses both. */
  sameDisk: boolean;
  running: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  errorCode: DailyBackupError | null;
  copies: number;
  bytes: number;
}
export interface DailyBackupAPI {
  status(): Promise<DailyBackupStatus>;
  /** Opens a folder picker; null when the owner closed it. */
  choose(): Promise<DailyBackupStatus | null>;
  setEnabled(enabled: boolean): Promise<DailyBackupStatus>;
  runNow(): Promise<DailyBackupStatus>;
  /** The recovery code that opens these backups on another Mac. */
  code(): Promise<string>;
}
