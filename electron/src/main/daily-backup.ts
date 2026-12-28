import { lstat, mkdir, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import type { HealthItem } from '../shared/attention';
import type { DailyBackupError, DailyBackupStatus } from '../shared/daily-backup';
import { EncryptedJsonStore } from './persistence/encrypted-json-store';
import type { VaultKeyProvider } from './persistence/encrypted-json-store';
import { createRecoveryCode, type ProfileBackupService } from './profile-backup';

const errorCodes = ['backup.folderMissing', 'backup.noSpace', 'backup.noPermission', 'backup.tooLarge', 'backup.verifyFailed', 'backup.failed'] as const satisfies readonly DailyBackupError[];
const schema = z.object({
  enabled: z.boolean(), folder: z.string().max(4096).nullable(), code: z.string().max(64).nullable(),
  lastSuccessAt: z.iso.datetime().nullable(), lastBytes: z.number().int().nonnegative(),
  lastFailureAt: z.iso.datetime().nullable(), errorCode: z.enum(errorCodes).nullable(), nextAttemptAt: z.iso.datetime().nullable(),
}).strict();
type State = z.infer<typeof schema>;
const initial = (): State => ({ enabled: false, folder: null, code: null, lastSuccessAt: null, lastBytes: 0, lastFailureAt: null, errorCode: null, nextAttemptAt: null });

export const BACKUP_FOLDER = '桌宠每日备份';
/** Only files with this name are ever removed; a backup the owner saved here by hand is not one of them. */
const COPY = /^DeskPet-daily-(\d{4}-\d{2}-\d{2})\.deskpet-backup$/u;
const LEFTOVER = /^\.DeskPet-daily-\d{4}-\d{2}-\d{2}\.deskpet-backup\.[0-9a-f-]{36}\.tmp$/u;
const HOUR = 3_600_000;
const HELP = `这里是桌宠每天自动存的加密备份：聊天、记忆、日记、人设、设置和形象。

换电脑或硬盘坏了时，这样恢复：
1. 在新 Mac 上装好并打开桌宠。
2. 打开「设置 → 隐私与数据」，展开「从备份恢复」。
3. 填恢复码，选这里日期最新的一份。

恢复码不在这个文件夹里。你在开启每日备份时存过它；原来的 Mac 还能用的话，也可以在同一页点「查看恢复码」。
不包含：Minecraft 世界、微信虚拟机、本机大模型和语音模型。
`;

const day = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
/** The three newest, and the newest of each of the two weeks before them. */
export const copiesToKeep = (dates: readonly string[]): Set<string> => {
  const sorted = [...new Set(dates)].sort().reverse(), keep = new Set(sorted.slice(0, 3));
  const week = (date: string): number => Math.floor((Date.parse(date + 'T00:00:00Z') / 86_400_000 + 3) / 7);
  const weeks = new Set([...keep].map(week));
  for (const date of sorted.slice(3)) {
    if (keep.size >= 5) break;
    if (!weeks.has(week(date))) { weeks.add(week(date)); keep.add(date); }
  }
  return keep;
};

export interface DailyBackupDeps {
  path: string; dataRoot: string; vault: VaultKeyProvider;
  backup: Pick<ProfileBackupService, 'create'>;
  /** Puts what is still in memory on disk first. */
  flush(): Promise<void>;
  available(): boolean;
  /** Nobody is at the Mac or waiting for an answer. */
  quiet(): boolean;
  changed(): void;
  now?: () => Date;
  freeBytes?: (folder: string) => Promise<number>;
}

/** One encrypted copy of her data a day, in a folder the owner chose, normally on another disk. */
export class DailyBackup {
  readonly #store: EncryptedJsonStore<State>;
  #state = initial();
  #running: Promise<void> | null = null;
  constructor(private readonly deps: DailyBackupDeps) {
    this.#store = new EncryptedJsonStore({ path: deps.path, vault: deps.vault, schema, defaultValue: initial });
  }
  async initialize(): Promise<void> { this.#state = await this.#store.load(); }
  #now(): Date { return this.deps.now?.() ?? new Date(); }
  async #save(patch: Partial<State>): Promise<void> {
    const next = { ...this.#state, ...patch };
    await this.#store.save(next); this.#state = next; this.deps.changed();
  }

  async status(): Promise<DailyBackupStatus> {
    const { enabled, folder, lastSuccessAt, lastFailureAt, errorCode } = this.#state;
    let copies = 0, bytes = 0, sameDisk = false;
    if (folder) try {
      for (const name of await readdir(folder)) if (COPY.test(name)) { copies += 1; bytes += (await stat(join(folder, name))).size; }
      sameDisk = (await stat(folder)).dev === (await stat(this.deps.dataRoot)).dev;
    } catch { /* The disk is not connected; the last result says so. */ }
    return { enabled, folder, sameDisk, running: this.#running !== null, lastSuccessAt, lastFailureAt, errorCode, copies, bytes };
  }

  /** The owner picked where the copies go. Everything stays in one folder of its own there. */
  async choose(parent: string): Promise<void> {
    const inside = relative(this.deps.dataRoot, parent);
    if (!inside.startsWith('..') && !isAbsolute(inside)) throw new Error('backup.error.destination');
    const folder = parent.endsWith(`/${BACKUP_FOLDER}`) ? parent : join(parent, BACKUP_FOLDER);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(join(folder, '怎么恢复.txt'), HELP, { mode: 0o600 });
    await this.#save({ enabled: true, folder, code: this.#state.code ?? createRecoveryCode(), errorCode: null, nextAttemptAt: null });
  }
  code(): string {
    if (!this.#state.code) throw new Error('backup.notConfigured');
    return this.#state.code;
  }
  async setEnabled(enabled: boolean): Promise<void> {
    if (enabled && !this.#state.folder) throw new Error('backup.notConfigured');
    await this.#save({ enabled, nextAttemptAt: null, ...(enabled ? {} : { errorCode: null }) });
  }

  /** For 运行状态 and the doctor. */
  health(): HealthItem {
    const { enabled, lastSuccessAt, lastFailureAt, errorCode } = this.#state;
    // A disk that is only unplugged for a day or two is how a laptop is used, not a fault.
    const failing = errorCode !== null && (errorCode !== 'backup.folderMissing' || !lastSuccessAt || this.#now().getTime() - Date.parse(lastSuccessAt) > 48 * HOUR);
    return { feature: 'backup', state: !enabled ? 'off' : failing ? 'failing' : lastSuccessAt ? 'ok' : 'waiting', lastSuccessAt, lastFailureAt,
      errorCode: enabled && failing ? errorCode : null, failures: enabled && failing ? 1 : 0, sinceLaunch: false };
  }

  async tick(): Promise<void> {
    const { enabled, lastSuccessAt, nextAttemptAt } = this.#state, now = this.#now();
    if (!enabled || this.#running || !this.deps.available()) return;
    if (lastSuccessAt && day(new Date(lastSuccessAt)) === day(now)) return;
    if (nextAttemptAt && Date.parse(nextAttemptAt) > now.getTime()) return;
    // A quiet moment is better, but a Mac in use all day still gets its copy.
    if (!this.deps.quiet() && lastSuccessAt && now.getTime() - Date.parse(lastSuccessAt) < 30 * HOUR) return;
    await this.run();
  }

  run(): Promise<void> {
    if (!this.#state.folder || !this.#state.code) return Promise.reject(new Error('backup.notConfigured'));
    this.#running ??= this.#copy(this.#state.folder, this.#state.code).finally(() => { this.#running = null; this.deps.changed(); });
    this.deps.changed();
    return this.#running;
  }
  async drain(): Promise<void> { await this.#running?.catch(() => undefined); }

  async #copy(folder: string, code: string): Promise<void> {
    const now = this.#now();
    try {
      // Never created here: with the disk unplugged that would quietly fill the Mac's own disk instead.
      if (!(await lstat(folder)).isDirectory()) throw Object.assign(new Error('folder'), { code: 'ENOENT' });
      for (const name of await readdir(folder)) if (LEFTOVER.test(name)) await rm(join(folder, name), { force: true });
      const free = await (this.deps.freeBytes ?? (async path => { const disk = await statfs(path); return disk.bavail * disk.bsize; }))(folder);
      if (free < Math.max(this.#state.lastBytes * 1.5, 500 * 1024 * 1024)) throw Object.assign(new Error('space'), { code: 'ENOSPC' });
      await this.deps.flush();
      const { bytes } = await this.deps.backup.create(join(folder, `DeskPet-daily-${day(now)}.deskpet-backup`), code);
      await this.#save({ lastSuccessAt: now.toISOString(), lastBytes: bytes, errorCode: null, nextAttemptAt: null });
      const dates = (await readdir(folder)).flatMap(name => COPY.exec(name)?.[1] ?? []), keep = copiesToKeep(dates);
      for (const date of dates) if (!keep.has(date)) await rm(join(folder, `DeskPet-daily-${date}.deskpet-backup`), { force: true });
    } catch (error) {
      const errorCode = reason(error);
      // Looking for a disk costs nothing; copying everything again does.
      const wait = errorCode === 'backup.folderMissing' ? HOUR / 4 : 2 * HOUR;
      await this.#save({ lastFailureAt: now.toISOString(), errorCode, nextAttemptAt: new Date(now.getTime() + wait).toISOString() });
    }
  }
}

const reason = (error: unknown): DailyBackupError => {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENXIO') return 'backup.folderMissing';
  if (code === 'ENOSPC') return 'backup.noSpace';
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return 'backup.noPermission';
  return message === 'backup.error.size' ? 'backup.tooLarge' : message === 'backup.error.verify' ? 'backup.verifyFailed' : 'backup.failed';
};
