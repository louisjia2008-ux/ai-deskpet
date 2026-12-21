import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { distance, type Observation, type Pos } from './protocol';
import { renderIncident } from './blackbox-render';

/**
 * Her flight recorder. It keeps only the last few game minutes of what she saw and chose, in memory.
 * When something goes wrong (she dies, is badly hurt, cannot get out, waits indoors for a long time,
 * or keeps choosing the same thing without moving) it saves that window, plus the half minute after,
 * with a top-down picture of the ground around her. Saved incidents are capped, so storage stays bounded.
 */
export type IncidentKind = 'death' | 'hurt' | 'trapped' | 'stalled' | 'pinned' | 'spin';
export interface Frame {
  tick: number; day: number; tod: number; at: Pos | null; dimension: string;
  health: number; food: number; key: string; label: string; why: string;
  threats: Array<{ type: string; at: Pos | null; distance: number; hidden: boolean; targeting: boolean }>;
}
export interface BoxEvent { tick: number; type: string; skill?: string; ok?: boolean; reason?: string; cause?: string; health?: number }
export interface Surface { tiles: string; centre: Pos }
export interface Incident {
  kind: IncidentKind; detail: string; tick: number; day: number; tod: number;
  home: { door: Pos | null; inside: Pos | null; bed: Pos | null };
  frames: Frame[]; events: BoxEvent[]; surface: Surface | null;
}

/** Three game minutes before, half a game minute after. */
export const WINDOW_TICKS = 3600;
export const AFTER_TICKS = 600;
const MAX_FRAMES = 600;
const MAX_EVENTS = 400;
/** Saved incidents kept on disk; the oldest go first. */
export const KEEP = 30;
/** The same kind of incident at most once in this many ticks. */
const QUIET_TICKS = 2400;
/** Waiting indoors in daylight this long, without a break, is being pinned. */
const PINNED_TICKS = 6000;
const SPIN_REPEATS = 20;

interface Pending { kind: IncidentKind; detail: string; tick: number; day: number; tod: number; surface: Promise<Surface | null> }

export class BlackBox {
  readonly #dir: string | null;
  readonly #snapshot: () => Promise<Surface | null>;
  #frames: Frame[] = [];
  #events: BoxEvent[] = [];
  #last = new Map<IncidentKind, number>();
  #pending: Pending[] = [];
  #pinnedSince: number | null = null;
  #home: Incident['home'] = { door: null, inside: null, bed: null };
  #tick = 0;
  constructor(dir: string | null, snapshot: () => Promise<Surface | null> = async () => null) {
    this.#dir = dir;
    this.#snapshot = snapshot;
  }

  /** One decision: what she saw and what she chose. */
  frame(obs: Observation, choice: { key: string; label: string; why: string }, home: Incident['home']): void {
    const { tick, day, timeOfDay } = obs.time;
    this.#tick = tick;
    this.#home = home;
    this.#frames.push({
      tick, day, tod: timeOfDay, at: obs.at ?? null, dimension: obs.dimension ?? 'minecraft:overworld',
      health: obs.health ?? 0, food: obs.food ?? 0, key: choice.key, label: choice.label, why: choice.why,
      threats: (obs.threats ?? []).slice(0, 8).map(t => ({ type: t.type, at: t.at ?? null, distance: Math.round(t.distance * 10) / 10,
        hidden: !!t.hidden, targeting: !!t.targeting })),
    });
    this.#trim();
    this.#watch(obs, choice.key);
    this.#flush();
  }

  event(event: BoxEvent): void {
    this.#events.push({ ...event, tick: event.tick || this.#tick });
    if (this.#events.length > MAX_EVENTS) this.#events.splice(0, this.#events.length - MAX_EVENTS);
    if (event.type === 'died') this.trigger('death', `倒下了：${event.cause ?? '未知'}`);
    else if (event.type === 'danger' && event.health !== undefined && event.health <= 8) this.trigger('hurt', `受了重伤，还剩 ${event.health} 点血`);
  }

  /** Save the last window and the half minute that follows. */
  trigger(kind: IncidentKind, detail: string): void {
    const last = this.#last.get(kind);
    if (last !== undefined && this.#tick - last < QUIET_TICKS) return;
    this.#last.set(kind, this.#tick);
    const frame = this.#frames.at(-1);
    this.#pending.push({ kind, detail, tick: this.#tick, day: frame?.day ?? 0, tod: frame?.tod ?? 0,
      surface: this.#snapshot().catch(() => null) });
  }

  /** Write what is still waiting for its after-window (shutting down, the run ending). */
  async close(): Promise<void> {
    await Promise.all(this.#pending.splice(0).map(p => this.#write(p)));
  }

  #trim(): void {
    const from = this.#tick - WINDOW_TICKS - AFTER_TICKS;
    const first = this.#frames.findIndex(f => f.tick >= from);
    if (first > 0) this.#frames.splice(0, first);
    if (this.#frames.length > MAX_FRAMES) this.#frames.splice(0, this.#frames.length - MAX_FRAMES);
    const e = this.#events.findIndex(f => f.tick >= from);
    if (e > 0) this.#events.splice(0, e);
  }

  #watch(obs: Observation, key: string): void {
    const daylight = obs.time.timeOfDay < 12_000;
    if (key === 'wait_inside' && daylight) {
      this.#pinnedSince ??= obs.time.tick;
      if (obs.time.tick - this.#pinnedSince >= PINNED_TICKS) {
        const guards = [...new Set((obs.threats ?? []).map(t => t.type.replace('minecraft:', '')))].join('、') || '看不见的怪';
        this.trigger('pinned', `白天在屋里等了 ${Math.round((obs.time.tick - this.#pinnedSince) / 20)} 秒，门外：${guards}`);
      }
    } else if (key !== 'wait_inside') this.#pinnedSince = null;
    // The same choice over and over in one place: a loop, whatever each step reports.
    const recent = this.#frames.slice(-SPIN_REPEATS);
    const here = obs.at;
    if (here && recent.length === SPIN_REPEATS && recent.every(f => f.key === key && f.at && distance(f.at, here) < 2)
        && !['rest', 'wait_inside', 'wait_dawn', 'sleep', 'home:dusk'].includes(key) && !key.startsWith('rest'))
      this.trigger('spin', `原地反复选「${recent.at(-1)!.label}」${SPIN_REPEATS} 次`);
  }

  #flush(): void {
    const ready = this.#pending.filter(p => this.#tick - p.tick >= AFTER_TICKS);
    if (!ready.length) return;
    this.#pending = this.#pending.filter(p => !ready.includes(p));
    for (const p of ready) void this.#write(p);
  }

  async #write(p: Pending): Promise<void> {
    if (!this.#dir) return;
    const from = p.tick - WINDOW_TICKS, to = p.tick + AFTER_TICKS;
    const incident: Incident = {
      kind: p.kind, detail: p.detail, tick: p.tick, day: p.day, tod: p.tod, home: this.#home,
      frames: this.#frames.filter(f => f.tick >= from && f.tick <= to),
      events: this.#events.filter(e => e.tick >= from && e.tick <= to),
      surface: await p.surface,
    };
    try {
      mkdirSync(this.#dir, { recursive: true });
      const name = `${String(p.day).padStart(4, '0')}-${String(p.tick).padStart(9, '0')}-${p.kind}`;
      writeFileSync(join(this.#dir, name + '.json'), JSON.stringify(incident));
      writeFileSync(join(this.#dir, name + '.svg'), renderIncident(incident));
      prune(this.#dir);
    } catch { /* A full or missing disk never stops her life. */ }
  }
}

function prune(dir: string): void {
  const names = [...new Set(readdirSync(dir).filter(n => /^\d{4}-\d{9}-[a-z]+\.(json|svg)$/u.test(n)).map(n => n.replace(/\.(json|svg)$/u, '')))].sort();
  for (const name of names.slice(0, Math.max(0, names.length - KEEP)))
    for (const ext of ['.json', '.svg']) rmSync(join(dir, name + ext), { force: true });
}
