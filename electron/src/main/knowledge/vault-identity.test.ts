import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { KnowledgeDiaryCopy } from '../../shared/knowledge';
import { decryptBytes, encryptJson } from '../persistence/encryption';
import type { DiarySyncState } from './vault-diary-sync';
import type { FolderPolicy } from './vault-folders';
import type { VaultGrant } from './vault-identity';
import { VaultKnowledgeService } from './vault-index';

interface Receipt {
  root: VaultGrant;
  folders: FolderPolicy;
  diary: DiarySyncState;
  indexFailure?: { at: string; code: string; consecutive: number };
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });
const entry = (day: number): KnowledgeDiaryCopy => ({
  date: `2026-12-0${day}`, text: `Synthetic day ${day}`, createdAt: '2026-12-09T00:00:00.000Z',
});
async function fixture(legacy = true) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'deskpet-reconnect-')));
  const key = randomBytes(32);
  const directory = join(tmp, 'encrypted');
  const root = join(tmp, 'Vault');
  const shared = join(root, 'Shared');
  const diary = join(root, 'Diary');
  await mkdir(shared, { recursive: true });
  const volume = { uuid: randomUUID() };
  const deps = { directory, vault: { getVaultKey: async () => key }, volumeIdentity: async () => volume.uuid,
    embeddings: { embed: async (texts: string[]) => texts.map(() => [1, 0]) } };
  const metaFile = join(directory, 'vault.enc.json');
  const metadata = async (): Promise<Receipt> => JSON.parse(decryptBytes(JSON.parse(await readFile(metaFile, 'utf8')), key).toString());
  const persist = (meta: Receipt): Promise<void> => writeFile(metaFile, JSON.stringify(encryptJson(meta, key)));
  const first = new VaultKnowledgeService(deps);
  await first.initialize();
  await first.selectRoot(root);
  await first.setFolderSharing('Shared', 'shareable');
  await first.setWritableFolders(['Shared']);
  await first.setDiarySync({ enabled: true, folder: 'Diary' });
  await first.syncDiaryCopies(() => [entry(1), entry(2)]);
  await first.reindex();
  first.dispose();
  const receipt = await metadata();
  // Simulate a remount. Only device numbers in this temporary encrypted grant
  // change. Files, directories and content still belong to the fixture.
  const oldDev = receipt.root.dev + 1000;
  receipt.root.dev = oldDev;
  if (legacy) { delete receipt.root.birthtimeMs; delete receipt.root.volumeUUID; }
  for (const f of receipt.folders.shareable) f.dev = oldDev;
  for (const f of receipt.folders.writable ?? []) if (f.dev !== null) f.dev = oldDev;
  receipt.diary.target!.dev = oldDev;
  for (const c of receipt.diary.copies) { c.dev = oldDev; c.parent.dev = oldDev; }
  const failedAt = '2026-12-09T07:00:00.000Z';
  receipt.indexFailure = { at: failedAt, code: 'knowledge.rootChanged', consecutive: 17 };
  await persist(receipt);
  const service = new VaultKnowledgeService(deps);
  cleanup.push(async () => { service.dispose(); await rm(tmp, { recursive: true, force: true }); });
  return { tmp, root, shared, diary, service, metadata, receipt, deps, volume, failedAt };
}

it('verifies a legacy grant once, preserves its sharing and receipts, then backfills only missing diary files', async () => {
  const { root, diary, shared, service, metadata, receipt, deps, failedAt } = await fixture();
  const edited = join(diary, entry(2).date + '.md');
  const kept = join(diary, entry(1).date + '.md');
  const before = await readFile(kept);
  await writeFile(edited, 'owner edit');
  await service.initialize();
  expect(service.policyToken()).toBeNull();
  for (let i = 0; i < 2; i++) {
    expect(await service.reindex()).toMatchObject({ vaultName: 'Vault', lastError: 'knowledge.rootChanged',
      consecutiveIndexFailures: 1, lastIndexFailureAt: failedAt, diarySync: { enabled: true, folder: 'Diary' } });
    await expect(service.syncDiaryCopies(() => [])).rejects.toThrow('knowledge.rootChanged');
  }
  const verified = await service.selectRoot(root);
  expect(verified).toMatchObject({ lastError: null, consecutiveIndexFailures: 0, autoIndex: true, diarySync: { enabled: true, folder: 'Diary' } });
  const restored = await metadata();
  expect(restored.root).toMatchObject({ id: receipt.root.id, ino: receipt.root.ino, volumeUUID: await deps.volumeIdentity() });
  expect(restored.root.dev).not.toBe(receipt.root.dev);
  expect(restored.diary.copies.map(c => [c.ino, c.sha256, c.parent.ino])).toEqual(receipt.diary.copies.map(c => [c.ino, c.sha256, c.parent.ino]));
  expect(await service.folders()).toContainEqual({ name: 'Shared', sharing: 'shareable', writable: true, diaryProtected: false });
  await service.syncDiaryCopies(() => [entry(3)], true);
  expect(await readFile(kept)).toEqual(before);
  expect(await readFile(edited, 'utf8')).toBe('owner edit');
  expect(await readFile(join(diary, entry(3).date + '.md'), 'utf8')).toContain('Synthetic day 3');
  await writeFile(join(shared, 'copy.md'), before);
  await service.reindex();
  await expect(service.readNoteForTool('Shared/copy.md', 'cloud')).rejects.toThrow('knowledge.folderPrivate');
  const restarted = new VaultKnowledgeService(deps);
  await restarted.initialize();
  try { expect(restarted.status()).toMatchObject({ lastError: null, diarySync: verified.diarySync }); }
  finally { restarted.dispose(); }
});

it('keeps old grants dormant for a copied vault, symlink, substituted shared folder, and unverifiable edited copies', async () => {
  const { root, tmp, shared, diary, service, metadata, receipt } = await fixture();
  await service.initialize();
  const copy = join(tmp, 'clone', 'Vault');
  await cp(root, copy, { recursive: true });
  await expect(service.selectRoot(copy)).rejects.toThrow('knowledge.originalUnverified');
  const alias = join(tmp, 'alias');
  await symlink(root, alias);
  await expect(service.selectRoot(alias)).rejects.toThrow('knowledge.invalidRoot');
  await rename(shared, shared + '-original');
  await mkdir(shared);
  await expect(service.selectRoot(root)).rejects.toThrow('knowledge.originalFoldersChanged');
  await rm(shared, { recursive: true });
  await rename(shared + '-original', shared);
  for (const day of [1, 2]) await writeFile(join(diary, entry(day).date + '.md'), 'owner changed it');
  await expect(service.selectRoot(root)).rejects.toThrow('knowledge.originalUnverified');
  await rename(root, root + '-original');
  await cp(copy, root, { recursive: true });
  await expect(service.selectRoot(root)).rejects.toThrow('knowledge.originalUnverified');
  expect(service.policyToken()).toBeNull();
  expect((await metadata()).root).toEqual(receipt.root);
  expect(service.status().diarySync.enabled).toBe(true);
});

it('recovers a known volume on startup and after its temporary disappearance, rejecting a different UUID', async () => {
  const { root, service, metadata, receipt, volume } = await fixture(false);
  const original = volume.uuid;
  volume.uuid = randomUUID();
  await service.initialize();
  await expect(service.selectRoot(root)).rejects.toThrow('knowledge.originalUnverified');
  expect(service.policyToken()).toBeNull();
  volume.uuid = original;
  expect(await service.reindex()).toMatchObject({ lastError: null, indexedNotes: 2 });
  expect((await metadata()).root.id).toEqual(receipt.root.id);
  expect(service.policyToken()).not.toBeNull();
  await rename(root, root + '-offline');
  expect(await service.reindex()).toMatchObject({ lastError: 'knowledge.rootChanged', consecutiveIndexFailures: 1 });
  await rename(root + '-offline', root);
  expect(await service.reindex()).toMatchObject({ lastError: null, indexedNotes: 2 });
});

it('automatically recognizes the same saved volume after its device number changes', async () => {
  const { service, metadata, receipt } = await fixture(false);
  await service.initialize();
  expect(service.status()).toMatchObject({ lastError: null, diarySync: { enabled: true, folder: 'Diary' } });
  expect((await metadata()).root).toMatchObject({ id: receipt.root.id, ino: receipt.root.ino, volumeUUID: receipt.root.volumeUUID });
  expect((await metadata()).root.dev).not.toBe(receipt.root.dev);
});

it('preserves a diary export failure across a successful index and clears it when copy synchronization succeeds', async () => {
  const { root, diary, service } = await fixture();
  await service.initialize();
  await service.selectRoot(root);
  await rename(diary, diary + '-original');
  await mkdir(diary);
  await expect(service.syncDiaryCopies(() => [entry(3)])).rejects.toThrow('knowledge.diaryFolderInvalid');
  expect((await service.reindex()).lastError).toBe('knowledge.diaryFolderInvalid');
  await rm(diary, { recursive: true });
  await rename(diary + '-original', diary);
  expect(await service.syncDiaryCopies(() => [entry(1), entry(2), entry(3)])).toMatchObject({ lastError: null });
  await service.reindex();
});
