import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { minecraftEventDay, parseMinecraftWorldEvents, selectMinecraftDiaryHighlights } from '../../shared/minecraft-world-events';
import type { MinecraftDiaryHighlights, MinecraftWorldEventsResult } from '../../shared/minecraft-world-events';
import { minecraftWorldStateSchema } from '../../shared/minecraft-world';
import type { MinecraftWorldState } from '../../shared/minecraft-world';

const MAX_BYTES = 8 * 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const empty = (): MinecraftWorldEventsResult => ({ events: [], skipped: 0, truncated: false });
function assertDate(date: string): void {
  const instant = Date.parse(`${date}T12:00:00Z`);
  if (!DATE.test(date) || Number.isNaN(instant) || new Date(instant).toISOString().slice(0, 10) !== date) throw new Error('minecraft.events.invalidDate');
}

/** A bounded local identity hint. This saved file is never proof that a player is currently online. */
export async function readMinecraftWorldState(worldPath: string): Promise<MinecraftWorldState | undefined> {
  const path = join(worldPath, 'deskpet', 'world-state.json');
  let handle;
  try {
    const [root, target] = await Promise.all([realpath(worldPath), realpath(path)]);
    const child = relative(root, target);
    if (child === '..' || child.startsWith(`..${sep}`) || child.startsWith(sep)) throw new Error('minecraft.events.outsideWorld');
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('minecraft.events.invalidWorldState');
    if (stat.size > 64 * 1024) throw new Error('minecraft.events.worldStateTooLarge');
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    try { return minecraftWorldStateSchema.parse(JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))); }
    catch { throw new Error('minecraft.events.invalidWorldState'); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  } finally { await handle?.close(); }
}

/** A read-only, bounded view of one world's locally appended daily file. Never opens another path supplied by a log. */
export async function readMinecraftWorldEvents(worldPath: string, date: string,
  options: { worldId?: string } = {}): Promise<MinecraftWorldEventsResult> {
  assertDate(date);
  const path = join(worldPath, 'deskpet', 'events', `${date}.jsonl`);
  let handle;
  try {
    const [root, target] = await Promise.all([realpath(worldPath), realpath(path)]);
    const child = relative(root, target);
    if (child === '..' || child.startsWith(`..${sep}`) || child.startsWith(sep)) throw new Error('minecraft.events.outsideWorld');
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('minecraft.events.invalidFile');
    // A fixed snapshot size avoids reading into an append while the server is writing.
    const size = Math.min(stat.size, MAX_BYTES), buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (stat.size > MAX_BYTES) text = text.slice(0, text.lastIndexOf('\n') + 1);
    const parsed = parseMinecraftWorldEvents(text, options);
    return { ...parsed, truncated: parsed.truncated || stat.size > MAX_BYTES };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
    throw error;
  } finally { await handle?.close(); }
}

/** The JVM files use the machine timezone; diary settings can use a different one.
 * Five neighboring files cover even the largest IANA timezone difference across a date boundary. */
export async function readMinecraftDiaryEvents(worldPath: string, date: string, timezone: string,
  options: { worldId?: string } = {}): Promise<MinecraftWorldEventsResult & { highlights: MinecraftDiaryHighlights | undefined }> {
  assertDate(date);
  const instant = Date.parse(`${date}T12:00:00Z`);
  const dates = [-2, -1, 0, 1, 2].map(offset => new Date(instant + offset * 86_400_000).toISOString().slice(0, 10));
  const reads = await Promise.all(dates.map(day => readMinecraftWorldEvents(worldPath, day, options)));
  const seen = new Set<string>();
  const events = reads.flatMap(result => result.events).filter(event => {
    if (seen.has(event.id) || minecraftEventDay(event.at, timezone) !== date) return false;
    seen.add(event.id); return true;
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return { events, skipped: reads.reduce((total, result) => total + result.skipped, 0), truncated: reads.some(result => result.truncated),
    highlights: selectMinecraftDiaryHighlights(events, date, timezone, options) };
}
