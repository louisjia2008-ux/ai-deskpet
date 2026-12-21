import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { folderIdentity, type FolderIdentity, type FolderPolicy } from './vault-folders';
import { matchesManagedDiaryAt, type DiarySyncState } from './vault-diary-sync';

const execute = promisify(execFile);
export const vaultGrantSchema = z.strictObject({ id: z.uuid(), path: z.string(), dev: z.number(), ino: z.number(),
  birthtimeMs: z.number().positive().optional(), volumeUUID: z.uuid().optional() });
export type VaultGrant = z.infer<typeof vaultGrantSchema>;
type Root = Omit<VaultGrant, 'id'>;
export type VolumeIdentifier = (path: string) => Promise<string | undefined>;

/** Read the mounted filesystem's persistent identity. A missing UUID is never
 * evidence that a different device belongs to an existing grant. */
export const macVolumeUUID: VolumeIdentifier = async path => {
  if (process.platform !== 'darwin') return undefined;
  const options = { timeout: 3_000, maxBuffer: 128_000, encoding: 'utf8' as const };
  try {
    const df = await execute('/bin/df', ['-P', path], options);
    const device = /^\/dev\/(disk\d+(?:s\d+)*)\s/mu.exec(df.stdout)?.[1];
    if (!device) return undefined;
    const info = await execute('/usr/sbin/diskutil', ['info', '-plist', device], options);
    const value = /<key>VolumeUUID<\/key>\s*<string>([a-fA-F0-9-]+)<\/string>/u.exec(info.stdout)?.[1]?.toLowerCase();
    return z.uuid().safeParse(value).success ? value : undefined;
  } catch { return undefined; }
};

export async function inspectVaultRoot(path: string, volume: VolumeIdentifier, canonicalOnly = false): Promise<Root> {
  const before = await lstat(path).catch(() => null);
  const canonical = await realpath(path).catch(() => null);
  if (!before?.isDirectory() || !canonical) throw Error(canonicalOnly ? 'knowledge.rootChanged' : 'knowledge.invalidRoot');
  if (canonicalOnly && canonical !== path) throw Error('knowledge.rootChanged');
  const volumeUUID = await volume(canonical);
  const after = await lstat(canonical).catch(() => null);
  if (!after?.isDirectory() || after.dev !== before.dev || after.ino !== before.ino || after.birthtimeMs !== before.birthtimeMs
    || await realpath(path).catch(() => null) !== canonical) throw Error('knowledge.rootChanged');
  return { path: canonical, dev: after.dev, ino: after.ino,
    ...(after.birthtimeMs > 0 ? { birthtimeMs: after.birthtimeMs } : {}), ...(volumeUUID ? { volumeUUID } : {}) };
}

const matchesFolder = (root: Root, name: string | null, saved: FolderIdentity, oldDevice: number): boolean => {
  const actual = folderIdentity(root.path, name);
  return actual?.ino === saved.ino && actual.dev === (saved.dev === oldDevice ? root.dev : saved.dev);
};

/** Reissue only the volatile device number. Folder names and previous file
 * numbers never assign access to a different directory. Old metadata without a
 * stable volume ID additionally needs an owner selection and an exact managed
 * file, including its original parent & file numbers and the original bytes. */
export function recoverVaultIdentity(previous: VaultGrant, root: Root, folders: FolderPolicy, diary: DiarySyncState | undefined,
  ownerSelected: boolean): { root: VaultGrant; folders: FolderPolicy; diary: DiarySyncState | undefined } {
  const changedDevice = previous.dev !== root.dev;
  if (previous.ino !== root.ino || previous.birthtimeMs !== undefined && previous.birthtimeMs !== root.birthtimeMs
    || previous.volumeUUID && previous.volumeUUID !== root.volumeUUID
    || !ownerSelected && previous.path !== root.path) throw Error('knowledge.originalUnverified');
  if (changedDevice && !previous.volumeUUID && (!ownerSelected || root.path !== previous.path ||
    !diary?.copies.some(copy => !copy.removed && !copy.temporary && copy.dev === previous.dev && copy.parent.dev === previous.dev
      && matchesManagedDiaryAt(root.path, root.dev, copy)))) throw Error('knowledge.originalUnverified');
  if (!folders.shareable.every(f => matchesFolder(root, f.name, f, previous.dev))
    || folders.writable?.some(f => f.dev !== null && !matchesFolder(root, f.name, f, previous.dev))
    || diary?.target && !matchesFolder(root, diary.folder, diary.target, previous.dev)) throw Error('knowledge.originalFoldersChanged');
  const device = (dev: number): number => dev === previous.dev ? root.dev : dev;
  return {
    root: { ...root, id: previous.id },
    folders: { ...folders, revision: folders.revision + 1,
      shareable: folders.shareable.map(f => ({ ...f, dev: device(f.dev) })),
      ...(folders.writable ? { writable: folders.writable.map(f => f.dev === null ? f : { ...f, dev: device(f.dev) }) } : {}) },
    // Keep the original file number, parent number and content digest. Existing
    // write and revocation fences still protect edits, moved notes and replacements.
    diary: diary && { ...diary, ...(diary.target ? { target: { ...diary.target, dev: device(diary.target.dev) } } : {}),
      copies: diary.copies.map(c => ({ ...c, dev: device(c.dev), parent: { ...c.parent, dev: device(c.parent.dev) } })) },
  };
}
