// @vitest-environment node
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_FOLDER, copiesToKeep, DailyBackup } from './daily-backup';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const at = (date: string, time = '09:00') => new Date(`${date}T${time}:00`);
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), 'daily-backup-')); roots.push(root);
  const dataRoot = join(root, 'data'), disk = join(root, 'disk'); await mkdir(dataRoot); await mkdir(disk);
  const clock = { now: at('2026-12-29'), quiet: true, available: true, free: 100 * 1024 ** 3 };
  const create = vi.fn<(path: string, password: string) => Promise<{ path: string; files: number; bytes: number }>>(async path => { await writeFile(path, 'sealed'); return { path, files: 1, bytes: 6 }; }), flush = vi.fn(async () => undefined);
  const open = async () => {
    const daily = new DailyBackup({ path: join(dataRoot, 'daily-backup.enc.json'), dataRoot, vault: { getVaultKey: async () => Buffer.alloc(32, 7) }, backup: { create }, flush,
      available: () => clock.available, quiet: () => clock.quiet, changed: () => undefined, now: () => clock.now, freeBytes: async () => clock.free });
    await daily.initialize(); return daily;
  };
  const copies = async () => (await readdir(join(disk, BACKUP_FOLDER))).filter(name => name.endsWith('.deskpet-backup')).sort();
  return { root, dataRoot, disk, clock, create, flush, open, copies, daily: await open() };
};

describe('daily backup', () => {
  it('does nothing until the owner picks a place, then saves one copy a day under the same recovery code', async () => {
    const f = await fixture();
    await f.daily.tick(); expect(f.create).not.toHaveBeenCalled(); expect(() => f.daily.code()).toThrow('notConfigured');
    await f.daily.choose(f.disk); const code = f.daily.code();
    await f.daily.tick(); await f.daily.tick();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(join(f.disk, BACKUP_FOLDER, 'DeskPet-daily-2026-12-29.deskpet-backup'), code);
    expect(f.flush).toHaveBeenCalledOnce();
    f.clock.now = at('2026-12-30');
    const reopened = await f.open(); await reopened.tick();
    expect(await f.copies()).toEqual(['DeskPet-daily-2026-12-29.deskpet-backup', 'DeskPet-daily-2026-12-30.deskpet-backup']);
    expect(reopened.code()).toBe(code);
    await reopened.choose(join(f.disk, BACKUP_FOLDER)); // Picking the folder itself does not nest another one.
    expect(await reopened.status()).toMatchObject({ folder: join(f.disk, BACKUP_FOLDER), copies: 2, sameDisk: true, errorCode: null });
    await expect(reopened.choose(f.dataRoot)).rejects.toThrow('destination');
  });

  it('keeps three days and two earlier weeks, and never touches a backup saved by hand', async () => {
    expect([...copiesToKeep(Array.from({ length: 40 }, (_, n) => new Date(Date.UTC(2026, 10, 20 + n)).toISOString().slice(0, 10)))].sort())
      .toEqual(['2026-12-13', '2026-12-20', '2026-12-27', '2026-12-28', '2026-12-29']);
    const f = await fixture(); await f.daily.choose(f.disk);
    await writeFile(join(f.disk, BACKUP_FOLDER, 'DeskPet-2026-01-01.deskpet-backup'), 'by hand');
    for (let n = 0; n < 45; n++) { f.clock.now = new Date(at('2026-12-01').getTime() + n * 86_400_000); await f.daily.tick(); expect((await f.copies()).length).toBeLessThanOrEqual(6); }
    expect(await f.copies()).toContain('DeskPet-2026-01-01.deskpet-backup');
    expect(await f.copies()).toHaveLength(6);
  });

  it('waits for a quiet moment, but not for more than a day', async () => {
    const f = await fixture(); await f.daily.choose(f.disk); await f.daily.tick();
    f.clock.quiet = false; f.clock.now = at('2026-12-30', '08:00'); await f.daily.tick(); expect(f.create).toHaveBeenCalledTimes(1);
    f.clock.now = at('2026-12-30', '15:01'); await f.daily.tick(); expect(f.create).toHaveBeenCalledTimes(2);
    f.clock.now = at('2027-01-01'); f.clock.available = false; await f.daily.tick(); expect(f.create).toHaveBeenCalledTimes(2);
  });

  it('never writes to the Mac’s own disk when the external one is unplugged, and catches up once it is back', async () => {
    const f = await fixture(); await f.daily.choose(f.disk); await f.daily.tick();
    await rename(f.disk, join(f.root, 'unplugged'));
    f.clock.now = at('2026-12-30'); await f.daily.tick();
    expect(f.create).toHaveBeenCalledTimes(1); expect(await readdir(f.root)).not.toContain('disk');
    // One evening without the disk is not a fault. Three days is.
    expect(f.daily.health()).toMatchObject({ state: 'ok', errorCode: null });
    expect((await f.daily.status()).errorCode).toBe('backup.folderMissing');
    f.clock.now = at('2027-01-01'); await f.daily.tick(); expect(f.daily.health()).toMatchObject({ state: 'failing', errorCode: 'backup.folderMissing' });
    await rename(join(f.root, 'unplugged'), f.disk);
    f.clock.now = at('2027-01-01', '09:10'); await f.daily.tick(); expect(f.create).toHaveBeenCalledTimes(1);
    f.clock.now = at('2027-01-01', '09:16'); await f.daily.tick(); expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.daily.health()).toMatchObject({ state: 'ok', errorCode: null });
  });

  it('names a full disk and a failed check, keeps the earlier copies, and clears what an interrupted copy left', async () => {
    const f = await fixture(); await f.daily.choose(f.disk); await f.daily.tick();
    const leftover = join(f.disk, BACKUP_FOLDER, '.DeskPet-daily-2026-12-29.deskpet-backup.11111111-1111-4111-8111-111111111111.tmp'); await writeFile(leftover, 'half');
    f.clock.now = at('2026-12-30'); f.clock.free = 1024; await f.daily.tick(); expect(f.daily.health().errorCode).toBe('backup.noSpace');
    expect(await readdir(join(f.disk, BACKUP_FOLDER))).not.toContain(leftover.split('/').at(-1));
    f.clock.free = 100 * 1024 ** 3; f.create.mockRejectedValueOnce(new Error('backup.error.verify'));
    f.clock.now = at('2026-12-30', '11:01'); await f.daily.tick(); expect(f.daily.health()).toMatchObject({ state: 'failing', errorCode: 'backup.verifyFailed' });
    expect(await f.copies()).toEqual(['DeskPet-daily-2026-12-29.deskpet-backup']);
    await f.daily.setEnabled(false); expect(f.daily.health()).toMatchObject({ state: 'off', errorCode: null });
  });
});
