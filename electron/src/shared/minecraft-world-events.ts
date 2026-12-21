import { z } from 'zod';

export const minecraftWorldEventTypes = [
  'block_break', 'block_place', 'craft', 'smelt', 'eat', 'sleep', 'wake', 'damage', 'death', 'respawn',
  'important_pickup', 'chat', 'owner_join', 'owner_leave', 'identity_switch', 'god_action',
  'structure_generated', 'weather', 'new_day', 'life',
] as const;

/** The server writes these records locally. They are data, never instructions. */
export const minecraftWorldEventSchema = z.object({
  version: z.literal(1), id: z.uuid(), worldId: z.uuid(), at: z.iso.datetime({ offset: true }),
  gameDay: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), gameTime: z.number().int().min(0).max(23_999),
  dimension: z.string().min(1).max(128),
  position: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict(),
  type: z.enum(minecraftWorldEventTypes), actor: z.enum(['her', 'god', 'owner_player', 'world']),
  description: z.string().trim().min(1).max(1000), count: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  source: z.string().min(1).max(128).optional(),
}).strict();
export type MinecraftWorldEvent = z.infer<typeof minecraftWorldEventSchema>;

export interface MinecraftWorldEventsResult {
  events: MinecraftWorldEvent[];
  skipped: number;
  truncated: boolean;
}

const MAX_LINE = 16_384;
export const MINECRAFT_WORLD_EVENTS_LIMIT = 10_000;

/** An incomplete final JSONL line can be a write in progress; ignore it until the next read. */
export function parseMinecraftWorldEvents(text: string, options: { worldId?: string; maxEvents?: number } = {}): MinecraftWorldEventsResult {
  const maxEvents = Math.max(1, Math.min(MINECRAFT_WORLD_EVENTS_LIMIT, options.maxEvents ?? MINECRAFT_WORLD_EVENTS_LIMIT));
  const events: MinecraftWorldEvent[] = [], seen = new Set<string>();
  let skipped = 0, truncated = false;
  const lines = text.split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.length > MAX_LINE) { skipped++; continue; }
    let candidate: unknown;
    try { candidate = JSON.parse(line); } catch { skipped++; continue; }
    const parsed = minecraftWorldEventSchema.safeParse(candidate);
    if (!parsed.success || (options.worldId !== undefined && parsed.data.worldId !== options.worldId)) { skipped++; continue; }
    const event = parsed.data;
    if (seen.has(event.id)) { skipped++; continue; }
    seen.add(event.id);
    if (events.length === maxEvents) { truncated = true; continue; }
    events.push(event);
  }
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return { events, skipped, truncated };
}

export function minecraftEventDay(at: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find(item => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export interface MinecraftTimelineEntry {
  event: MinecraftWorldEvent;
  realTime: string;
  gameDay: number;
  label: string;
}

/** The day is a real calendar day. A twenty-minute Minecraft day never creates a new timeline. */
export function minecraftWorldTimeline(events: readonly MinecraftWorldEvent[], date: string, timezone: string): MinecraftTimelineEntry[] {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  return events.filter(event => minecraftEventDay(event.at, timezone) === date)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
    .map(event => {
      const realTime = clock.format(new Date(event.at));
      return { event, realTime, gameDay: event.gameDay, label: `${realTime} · 第 ${event.gameDay} 天` };
    });
}

const importance: Record<MinecraftWorldEvent['type'], number> = {
  death: 100, structure_generated: 95, god_action: 90, life: 85, respawn: 80, important_pickup: 75, chat: 70,
  craft: 65, smelt: 60, sleep: 55, wake: 50, damage: 45, block_place: 40, block_break: 35, eat: 30,
  owner_join: 25, owner_leave: 20, identity_switch: 15, weather: 10, new_day: 5,
};

export interface MinecraftDiaryHighlights {
  date: string;
  worldId: string;
  firstGameDay: number;
  lastGameDay: number;
  highlights: MinecraftWorldEvent[];
}

/** Select facts without a model. The model only turns this bounded material into prose. */
export function selectMinecraftDiaryHighlights(events: readonly MinecraftWorldEvent[], date: string, timezone: string,
  options: { worldId?: string; limit?: number } = {}): MinecraftDiaryHighlights | undefined {
  const today = minecraftWorldTimeline(events, date, timezone).map(item => item.event);
  const worldId = options.worldId ?? today.at(-1)?.worldId;
  if (!worldId) return undefined;
  const sameWorld = today.filter(event => event.worldId === worldId);
  if (!sameWorld.length) return undefined;
  const limit = Math.max(1, Math.min(24, options.limit ?? 24));
  // In-game chat can repeat a model answer with private/revocable chat or memory lineage.
  // The local log/timeline keeps it; uploading it as a fresh fact would bypass that lineage.
  const ranked = sameWorld.filter(event => event.type !== 'chat').sort((a, b) => importance[b.type] - importance[a.type]
    || Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  const selected: MinecraftWorldEvent[] = [];
  let characters = 0;
  for (const event of ranked) {
    if (selected.length >= limit) break;
    if (characters + event.description.length > 8000) continue;
    selected.push(event); characters += event.description.length;
  }
  if (!selected.length) return undefined;
  selected.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return { date, worldId, firstGameDay: Math.min(...sameWorld.map(event => event.gameDay)),
    lastGameDay: Math.max(...sameWorld.map(event => event.gameDay)), highlights: selected };
}

/** The owner is explicitly the god in this world; keep that attribution out of model guesswork. */
export function minecraftDiaryFact(event: MinecraftWorldEvent): string {
  const actor = event.actor === 'god' ? '主人（以上帝身份）' : event.actor === 'owner_player' ? '主人（以玩家身份）'
    : event.actor === 'her' ? '我' : '世界';
  return `${actor}：${event.description}${event.count !== undefined && event.count > 1 ? `（共 ${event.count} 次）` : ''}`;
}
