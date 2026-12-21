import { describe, expect, it } from 'vitest';
import { minecraftDiaryFact, minecraftEventDay, minecraftWorldTimeline, parseMinecraftWorldEvents, selectMinecraftDiaryHighlights } from './minecraft-world-events';
import type { MinecraftWorldEvent } from './minecraft-world-events';

const worldId = '11111111-1111-4111-8111-111111111111';
function event(index: number, patch: Partial<MinecraftWorldEvent> = {}): MinecraftWorldEvent {
  return { version: 1, id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, worldId,
    at: '2026-12-08T15:20:00+08:00', gameDay: 31, gameTime: 500, dimension: 'minecraft:overworld',
    position: { x: 12, y: 64, z: -4 }, type: 'block_break', actor: 'her', description: '采集了原木', count: 5, ...patch };
}

describe('local Minecraft event format', () => {
  it('reads local offsets, aggregates, and keeps bad or partial lines out of the timeline', () => {
    const e = event(1);
    const parsed = parseMinecraftWorldEvents(`${JSON.stringify(e)}\n{bad}\n${JSON.stringify({ ...e, id: 'invalid' })}\n{"version":1`);
    expect(parsed).toEqual({ events: [e], skipped: 3, truncated: false });
    expect(parsed.events[0]!.count).toBe(5);
  });

  it('deduplicates IDs and enforces the world and bounded event count', () => {
    const lines = [event(1), event(1), event(2), event(3, { worldId: '22222222-2222-4222-8222-222222222222' })].map(e => JSON.stringify(e)).join('\n');
    expect(parseMinecraftWorldEvents(lines, { worldId, maxEvents: 1 })).toEqual({ events: [event(1)], skipped: 2, truncated: true });
  });

  it('rejects malformed positions, timestamps, unknown event types, and unbounded lines', () => {
    const bad = [event(1, { gameTime: 24_000 }), event(2, { at: '2026-12-08' }), { ...event(3), position: { x: null, y: 1, z: 2 } },
      { ...event(4), type: 'run_shell' }, { ...event(5), description: 'x'.repeat(20_000) }];
    expect(parseMinecraftWorldEvents(bad.map(e => JSON.stringify(e)).join('\n')).skipped).toBe(5);
  });
});

describe('calendar-day timeline and diary highlights', () => {
  it('labels real time and game day, sorts chronologically, and uses the configured real timezone', () => {
    const events = [event(2, { at: '2026-12-08T15:20:00+08:00', gameDay: 31 }), event(1, { at: '2026-12-08T00:05:00+08:00', gameDay: 1 }),
      event(3, { at: '2026-12-09T00:00:00+08:00', gameDay: 57 })];
    expect(minecraftWorldTimeline(events, '2026-12-08', 'Asia/Shanghai').map(e => e.label)).toEqual(['00:05 · 第 1 天', '15:20 · 第 31 天']);
    expect(minecraftEventDay(events[1]!.at, 'UTC')).toBe('2026-12-07');
    expect(events[0]!.id).toBe(event(2).id); // Never mutate the supplied event array.
  });

  it('prioritizes death and the owner actions while retaining the full day span', () => {
    const events = [event(1, { gameDay: 2 }), event(2, { type: 'death', gameDay: 25 }),
      event(3, { type: 'structure_generated', actor: 'god', gameDay: 40, description: '在家旁边放了一座村庄' }),
      event(4, { type: 'new_day', gameDay: 58 })];
    const selected = selectMinecraftDiaryHighlights(events, '2026-12-08', 'Asia/Shanghai', { limit: 2 });
    expect(selected).toMatchObject({ firstGameDay: 2, lastGameDay: 58, worldId });
    expect(selected!.highlights.map(e => e.type)).toEqual(['death', 'structure_generated']);
    expect(minecraftDiaryFact(selected!.highlights[1]!)).toContain('主人（以上帝身份）：在家旁边放了一座村庄');
  });

  it('does not mix worlds, other dates, or fabricate an empty day', () => {
    const other = '22222222-2222-4222-8222-222222222222';
    const selected = selectMinecraftDiaryHighlights([event(1), event(2, { worldId: other, gameDay: 1000 })], '2026-12-08', 'Asia/Shanghai', { worldId });
    expect(selected!.lastGameDay).toBe(31);
    expect(selected!.highlights).toHaveLength(1);
    expect(selectMinecraftDiaryHighlights([], '2026-12-08', 'Asia/Shanghai')).toBeUndefined();
    expect(selectMinecraftDiaryHighlights([event(1)], '2026-12-07', 'Asia/Shanghai')).toBeUndefined();
  });

  it('caps highlights at 24 without using a model', () => {
    const selected = selectMinecraftDiaryHighlights(Array.from({ length: 100 }, (_, index) => event(index)), '2026-12-08', 'Asia/Shanghai');
    expect(selected!.highlights).toHaveLength(24);
  });

  it('keeps chat in the local timeline but never launders a model answer into a new cloud diary source', () => {
    const chat = event(1, { type: 'chat', description: 'PRIVATE_OR_REVOKED_MODEL_REPLY' });
    const eat = event(2, { type: 'eat', description: '吃了一块面包' });
    expect(minecraftWorldTimeline([chat], '2026-12-08', 'Asia/Shanghai')[0]!.event).toEqual(chat);
    expect(selectMinecraftDiaryHighlights([chat], '2026-12-08', 'Asia/Shanghai')).toBeUndefined();
    expect(selectMinecraftDiaryHighlights([chat, eat], '2026-12-08', 'Asia/Shanghai')!.highlights).toEqual([eat]);
  });
});
