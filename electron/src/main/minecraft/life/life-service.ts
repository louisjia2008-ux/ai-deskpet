import { warn } from 'node:console';
import { observeMap, recordResult, injury } from './map-memory';
import type { KnowledgeSession } from './knowledge/session';
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { MinecraftLifeSummary, MinecraftWorldState } from '../../../shared/minecraft-world';
import { count, isWool } from './items';
import { gearSummary } from './brain/plan/gear';
import { canRetreatOnTrail, currentMine, mineSummary, recordMine } from './mining';
import { decide, homePoint, isNight, needs, placeName, requestStep, restingAtHome, RETRY_LATER, tableInRange, watchDoor } from './brain';
import type { Activity, DoorWatch, Intention, Needs, OwnerRequest } from './brain';
import { consult, menu, morning, type FocusModel } from './brain/plan/direction';
import { LifeMemoryStore } from './memory';
import { canPlantNow, nearbyFood, noteFieldRetreat, noteSeedPatch, recordCompost, recordFieldSurvey, recordTerrace } from './field';
import { screenedBelow } from './safety';
import { beginPastureReturn, finishPastureTrip, notePasture, notePatrol, notePursuit, shelterBed, startPastureLeg } from './pastures';
import { homeSummary, recordHouseBlocks, recordLight, recordRenovation, recordRug, ShelterWatch } from './renovation';
import { recordGrain } from './granary';
import type { LifeMemory } from './memory';
import { distance, posSchema } from './protocol';
import type { LifeEvent, LifeRequest, LifeResponse, Observation, Outcome, Pos } from './protocol';
import { causeName, lines, needName } from './speech';
import { BlackBox, type Surface } from './blackbox';
import { join } from 'node:path';

export interface LifeServer {
  getState(): { status: string; startedAt: string | null };
  lifeRequest(input: LifeRequest, timeoutMs?: number): Promise<LifeResponse>;
  onLifeEvent(listener: (event: LifeEvent) => void): () => void;
  worldRequest(input: { action: 'state' }): Promise<{ ok: boolean; state?: { worldId: string } | undefined }>;
}

export interface RequestRecord {
  taskId: string;
  request: OwnerRequest;
  name: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: number;
  updatedAt: number;
  error: string | null;
  remaining?: OwnerRequest[];
  completed?: number;
  total?: number;
  steps: number;
}

export interface LifeView {
  focus?: LifeMemory['focus'];
  present: boolean;
  doing: string;
  why: string;
  activity: Activity | null;
  needs: Needs | null;
  home: Pos | null;
  observation: Observation | null;
  request: RequestRecord | null;
  recent: Array<{ at: number; text: string }>;
}

export interface LifeServiceOptions {
  focusModel?: FocusModel;
  server: LifeServer;
  memoryDirectory: string;
  knowledge?: KnowledgeSession | undefined;
  coreHomes?: string | null;
  /** The owner said something to her in game chat. */
  onOwnerChat?(from: string, text: string): void;
  onRequestFinished?(record: RequestRecord): void;
  changed?(): void;
  now?: () => number;
  pumpMs?: number;
}

interface Running { intention: Intention; taskId: string; startedAt: number; requestTaskId: string | null; startAt?: Pos | null; changes?: number }

const REMARK_GAP = 45_000;
/** Skills that may end with nothing changed as a matter of course. */
const IDLE_SKILLS = new Set(['wander', 'rest', 'follow', 'eat', 'flee', 'fight', 'go_to', 'sleep']);
/** How much more important a new need must be to interrupt a step that is going fine. */
const PREEMPT_MARGIN = 10;
/**
 * Daytime game ticks (a quarter of a day) with nothing done, while her home still lacks something, before she
 * counts as stuck and changes course: somewhere else, or digging her way out, harder each time. One watch for
 * every way of being stuck (seed 20261209, r23: three days on a spire, every step "fine", nothing done).
 */
const STALL_TICKS = 6000;
/** Failures that can mean she has no way to walk out of where she is. */
const TRAPPED_REASONS = /^(no_path|movement_stalled|search_limit|start_not_standable|stuck_in_pit|no_way_forward|no_place_to_stand|nowhere_to_go)$/u;
/** Steps that walk her somewhere. */
const MOVING_SKILLS = new Set(['wander', 'go_to', 'explore']);
/** Steps that walk her somewhere by a way that may cross water. */
const SWIMS_ON_THE_WAY = new Set(['wander', 'go_to', 'explore', 'mine', 'grow_grass', 'chop_tree', 'hunt', 'shear', 'give', 'chest_store', 'chest_take', 'follow']);
/** How long such a step may keep her in the water before she is called ashore. */
const SWIM_GRACE_MS = 30_000;

const factPos = (value: unknown): Pos | null => Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number') ? value as Pos : null;

/** What a hut build or look-over reports about her bed, chest, table and furnace, and the spots still empty. */
function takeHutFurniture(value: LifeMemory, facts: Record<string, unknown>, inspected = false): void {
  if (!inspected) recordHouseBlocks(value, facts);
  // A repair can reveal missing furniture even if she did not lay any blocks. Only invalidate
  // the exact inspected slot, never an unrelated table or a camp bed elsewhere.
  for (const [key, flag] of [['furnace', 'hasFurnace'], ['chest', 'hasChest'], ['craftingTable', 'hasTable'], ['bed', 'hasBed']] as const) {
    const remembered = value.home[key], slot = factPos(facts[key]);
    if (facts[flag] === false && slot && remembered && distance(remembered, slot) === 0) {
      value.home[key] = null;
      if (key === 'chest') {
        delete value.pantry;
        delete value.grainChest;
      }
      if (key === 'bed') delete value.home.campBed;
    }
  }
  if (facts.hasBed) { value.home.bed = factPos(facts.bed); delete value.home.campBed; }
  if (facts.hasChest) value.home.chest = factPos(facts.chest);
  if (facts.hasTable) value.home.craftingTable = factPos(facts.craftingTable);
  if (facts.hasFurnace) value.home.furnace = factPos(facts.furnace);
  if (facts.chest === undefined && facts.furnace === undefined && facts.craftingTable === undefined) return;
  const chestSpot = facts.hasChest ? null : factPos(facts.chest), furnaceSpot = facts.hasFurnace ? null : factPos(facts.furnace);
  const bench = facts.hasTable === false ? factPos(facts.craftingTable) : null;
  value.home.spots = { ...(chestSpot ? { chest: chestSpot } : {}), ...(furnaceSpot ? { furnace: furnaceSpot } : {}),
    ...(bench ? { craftingTable: bench } : {}) };
}

/**
 * Her brain's runtime: watches her body, decides one step at a time, and remembers what happens.
 * Every finished step leads to a fresh decision from what is true now: there is no other recovery path.
 */
export class MinecraftLifeService {
  readonly #options: LifeServiceOptions;
  readonly #memory: LifeMemoryStore;
  readonly #now: () => number;
  #enabled = false;
  #departure: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #unsubscribe: (() => void) | null = null;
  #pumping = false;
  #again = false;
  #startedAt: string | null = null;
  #ready = false;
  #obs: Observation | null = null;
  #running: Running | null = null;
  #lastSupplyHelp: { id: string; detail: string; at: number } | null = null;
  #request: RequestRecord | null = null;
  #ownerFresh = false;
  #ownerWasOnline = false;
  #preempt = false;
  #lastRemark = 0;
  #saidMorning = -1;
  #saidNight = -1;
  #recent: Array<{ at: number; text: string }> = [];
  #lastObserved = 0;
  #decisionCount = 0;
  #lastDecisionKey?: string;
  #focusCalls = 0;
  get focusModelCalls() { return this.#focusCalls; }

  #chooseFocus(input: Parameters<typeof decide>[0]) {
    const choice = morning(input);
    if (choice === undefined) return;
    this.#memory.change(value => {
      value.focusCheckedDay = input.obs.time.day;
      if (choice) value.focus = choice.focus;
    });
    void this.#memory.save();
    const model = this.#options.focusModel;
    if (!choice || !model?.enabled) return;
    this.#focusCalls++;
    // The optional answer never delays a safety decision or replaces another world's choice.
    void consult(choice, this.#recent.map(e => e.text), model).then(focus => {
      if (!this.#enabled || this.#memory.current?.focus !== choice.focus || this.#obs?.time.day !== focus.day
          || this.#ownerFresh || this.#activeRequest() || focus === choice.focus) return;
      this.#memory.change(value => { value.focus = focus; });
      void this.#memory.save();
    });
  }

  #decide(input: Parameters<typeof decide>[0]): Intention {
    this.#chooseFocus(input);
    const file = process.env.DESKPET_LIFE_DECISIONS;
    const choose = () => {
      const chosen = this.#options.knowledge?.choose(input) ?? decide(input);
      const { door = null, inside = null, bed = null } = input.memory.home;
      this.#box.frame(input.obs, chosen, { door, inside, bed });
      return chosen;
    };
    if (!file) return choose();
    const snapshot = structuredClone(input);
    const result = choose();
    this.#decisionCount++;
    if (result.key !== this.#lastDecisionKey || this.#decisionCount % 50 === 0) {
      appendFileSync(file, JSON.stringify(snapshot) + '\n');
    }
    this.#lastDecisionKey = result.key;
    return result;
  }

  #doorWatch: DoorWatch | null = null;
  readonly #shelterWatch = new ShelterWatch();
  #swim: { since: number; tick: number; at: Pos } | null = null;
  /** The game tick last seen by the progress watch. */
  #watchedTick: number | null = null;
  /** When she was last hurt, and by what: the brain lies low after an arrow from out of sight. */
  #heatAttempt = -Infinity;
  #lastHurt: { at: number; tick?: number; cause?: string } | null = null;
  #pendingRespawnLine: string | null = null;
  #still: { at: Pos; moves: number } | null = null;
  #lastSkill: string | null = null;
  /** When each step last finished, for spotting a step that keeps finishing instantly. */
  #recentDone = new Map<string, number[]>();

  constructor(options: LifeServiceOptions) {
    this.#options = options;
    this.#memory = new LifeMemoryStore(options.memoryDirectory, options.coreHomes ?? null);
    this.#now = options.now ?? Date.now;
    this.#box = new BlackBox(process.env.DESKPET_LIFE_BLACKBOX === '0' ? null : join(options.memoryDirectory, 'incidents'),
      () => this.#surface());
  }

  readonly #box: BlackBox;
  /** The live map's ground around her, for the flight recorder's picture. */
  async #surface(): Promise<Surface | null> {
    const reply = await this.#options.server.worldRequest({ action: 'state' }) as
      { ok: boolean; state?: { surface?: { tiles?: string }; position?: { x: number; y: number; z: number } } };
    const tiles = reply.state?.surface?.tiles, at = reply.state?.position;
    return reply.ok && tiles && at ? { tiles, centre: [Math.floor(at.x), Math.floor(at.y), Math.floor(at.z)] } : null;
  }

  get enabled(): boolean { return this.#enabled; }

  /** Off saves her player and releases the name for the older helper. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.#enabled) return;
    this.#enabled = enabled;
    if (enabled) {
      this.#unsubscribe = this.#options.server.onLifeEvent(event => this.#onEvent(event));
      this.#timer = setInterval(() => this.poke(), this.#options.pumpMs ?? 1000);
      this.#timer.unref?.();
      this.poke();
    } else {
      // Step her body out of the world so the older helper can use her name.
      const server = this.#options.server.getState();
      if (server.status === 'running' || server.status === 'stopping') {
        const running = this.#running, world = this.#memory.current?.worldId;
        this.#departure = this.#options.server.lifeRequest({ op: 'remove' }, 3000).then(async reply => {
          const last = reply.departed;
          if (!reply.ok || !last?.present || last.alive === false || !world || world !== this.#memory.current?.worldId) return;
          if (last.task?.mine && last.task.skill === 'prospect_iron' && last.task.taskId === running?.taskId) {
            const facts = last.task.mine, returning = running.intention.key === 'iron:return';
            this.#memory.change(value => recordMine(value, facts, last.time.day, false, returning));
            await this.#memory.save();
          }
        }).catch(() => undefined);
      }
      this.#unsubscribe?.(); this.#unsubscribe = null;
      void this.#box.close();
      if (this.#timer) clearInterval(this.#timer);
      this.#timer = null;
      this.#doorWatch = null;
      this.#shelterWatch.reset();
      this.#ready = false;
      this.#running = null;
      void this.#options.knowledge?.end().catch(() => warn('结束时未能保存常识。'));
    }
  }

  /** Stops her life; resolves once her memory is on disk. */
  async dispose(): Promise<void> {
    this.setEnabled(false);
    await this.#departure;
    await this.#memory.save();
    await this.#options.knowledge?.end().catch(() => undefined);
  }

  view(): LifeView {
    const memory = this.#memory.current;
    const server = this.#options.server.getState();
    const observation = this.#ready && server.status === 'running' && server.startedAt === this.#startedAt ? this.#obs : null;
    const intention = observation ? this.#running?.intention ?? null : null;
    return {
      present: observation?.present === true,
      focus: memory?.focus && memory.focus.day === observation?.time.day ? { ...memory.focus } : undefined,
      doing: intention?.label ?? (observation?.sleeping ? '在睡觉' : observation?.present ? '在想接下来做什么' : '不在世界里'),
      why: intention?.why ?? '',
      activity: intention?.activity ?? null,
      needs: observation && memory ? needs(observation, memory, this.#now()) : null,
      home: observation && memory ? homePoint(observation, memory) : null,
      observation: observation ? structuredClone(observation) : null,
      request: this.#request ? structuredClone(this.#request) : null,
      recent: this.#recent.slice(-20),
    };
  }

  /** Inventory is observed. Stored bread is a ledger of transfers, never a remote chest inspection. */
  supplies(frame?: Pick<MinecraftWorldState, 'position' | 'worldId' | 'dimension'>): MinecraftLifeSummary['supplies'] {
    const memory = this.#memory.current;
    const inv = this.#obs?.inventory;
    if (!memory || !this.#ready || !this.#obs?.present || this.#obs.alive === false || !inv) return undefined;
    if (frame && frame.worldId !== memory.worldId) return undefined;
    const { pantry, home, stats, production } = memory;
    const workshops: NonNullable<MinecraftLifeSummary['supplies']>['workshops'] = [];
    for (const kind of ['smelter', 'collector'] as const) {
      const at = kind === 'smelter' ? production?.smelter?.chest : production?.collector;
      if (!at) continue;
      const [x, y, z] = at;
      const ticket = this.#obs.stationWork;
      const pending = !!ticket && ticket.smelter === (kind === 'smelter') && distance(ticket.chest, at) === 0;
      const key = pending ? 'station:resume' : kind === 'smelter' ? 'station:smelt' : 'station:pass';
      workshops.push({ kind, position: { x, y, z }, runs: (kind === 'smelter' ? production?.smelterRuns : production?.collectorRuns) ?? 0,
        ingots: kind === 'smelter' ? production?.smelterIron ?? 0 : 0, pending, blocked: (memory.blocked[key]?.until ?? 0) > this.#now() });
    }
    const pos = frame?.position;
    const current: Pos | undefined = pos ? [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)] : this.#obs.at;
    const house = homeSummary(memory, inv);
    const focus = memory.focus;
    return {
      ...(focus && this.#obs.time.day === focus.day && { focus: { name: menu[focus.key], why: focus.why } }),
      food: count.food(inv), bread: inv['minecraft:bread'] ?? 0, rawIron: inv['minecraft:raw_iron'] ?? 0,
      provisions: { ready: count.ready(inv), raw: count.rawMeat(inv), wheat: inv['minecraft:wheat'] ?? 0,
        bales: inv['minecraft:hay_block'] ?? 0, growing: memory.farm?.growing ?? null },
      ...(!home.bed || home.campBed ? { bedding: {
        matchingWool: Math.max(0, ...Object.entries(inv).filter(([id]) => isWool(id)).map(([, n]) => n)),
        string: inv['minecraft:string'] ?? 0,
      } } : {}),
      ingots: inv['minecraft:iron_ingot'] ?? 0, hoppers: inv['minecraft:hopper'] ?? 0, gear: gearSummary(inv),
      storedBread: pantry && home.chest && distance(pantry.at, home.chest) === 0 ? pantry.bread : null,
      mine: mineSummary(memory, this.#obs, current, frame?.dimension),
      ...(house ? { home: house } : {}),
      ...(workshops.length ? { workshops } : {}),
      harvests: stats.harvests, nights: stats.nights, deaths: stats.deaths,
    };
  }

  memory(): LifeMemory | null { return this.#memory.current ? structuredClone(this.#memory.current) : null; }

  /** The owner asks for something. It replaces an earlier request. */
  ask(request: OwnerRequest, name: string, remaining: OwnerRequest[] = []): RequestRecord {
    if (this.#request?.status === 'running') this.#finishRequest('cancelled', 'replaced');
    const now = this.#now();
    this.#request = { taskId: randomUUID(), request, name, status: 'running', createdAt: now, updatedAt: now, error: null, steps: 0,
      ...(remaining.length ? { remaining: structuredClone(remaining), completed: 0, total: remaining.length + 1 } : {}) };
    // By night she stays in and starts in the morning: say so, or the owner hears nothing for minutes (her-life e2e).
    if (this.#obs && (!this.#obs.dimension || this.#obs.dimension === 'minecraft:overworld') && isNight(this.#obs) && !this.#obs.sleeping) void this.#remark(lines.atNight(), true);
    this.#preempt = true;
    this.poke();
    return structuredClone(this.#request);
  }

  async cancelRequest(): Promise<RequestRecord | null> {
    if (this.#request?.status !== 'running') return this.#request ? structuredClone(this.#request) : null;
    this.#finishRequest('cancelled', null);
    if (this.#running?.requestTaskId) await this.#cancelCurrent();
    this.poke();
    return structuredClone(this.#request);
  }

  async say(text: string): Promise<void> {
    await this.#options.server.lifeRequest({ op: 'say', text: text.slice(0, 256) });
    this.#remember(`她说：${text.slice(0, 120)}`);
  }

  /** Run the brain now (coalesced). */
  /** Resolves once she has finished thinking (no decision in flight). For tests and orderly shutdown. */
  async whenIdle(timeoutMs = 3000): Promise<void> {
    const until = Date.now() + timeoutMs;
    // A tick first, so pokes from events that just arrived have started.
    await new Promise(resolve => setTimeout(resolve, 0));
    while ((this.#pumping || this.#again) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 2));
  }

  poke(): void {
    if (!this.#enabled) return;
    if (this.#pumping) { this.#again = true; return; }
    this.#pumping = true;
    void this.#pump().catch(() => undefined).finally(() => {
      this.#pumping = false;
      if (this.#again) { this.#again = false; this.poke(); }
    });
  }

  async #pump(): Promise<void> {
    const server = this.#options.server.getState();
    if (server.status !== 'running' || this.#startedAt !== server.startedAt) this.#shelterWatch.reset();
    if (server.status !== 'running') { this.#doorWatch = null; this.#ready = false; this.#running = null; this.#obs = null; return; }
    if (this.#startedAt !== server.startedAt) { this.#startedAt = server.startedAt; this.#doorWatch = null; this.#ready = false; this.#running = null; this.#swim = null; }
    if (!this.#ready) { await this.#prepare(); if (!this.#ready) return; }
    const now = this.#now();
    // A replacement has the same priority and may even have the same skill as the old order.
    // Cancel the old work before observing inventory for the new one.
    if (this.#running?.requestTaskId && this.#running.requestTaskId !== this.#request?.taskId) await this.#cancelCurrent();
    const interval = this.#running?.intention.call.skill === 'prospect_iron' ? 1000 : 4000;
    if (this.#running && !this.#preempt && now - this.#lastObserved < interval) return;
    const obs = await this.#observe();
    if (!this.#enabled || !obs?.present || obs.alive === false) { this.#doorWatch = null; this.#shelterWatch.reset(); return; }
    // Bobbing vertically in one column is not progress across a river. Use world ticks for
    // stalls and keep a wall-clock cap for long trips, even when the server is lagging.
    if (!obs.afloat || !obs.at) this.#swim = null;
    else if (!this.#swim || obs.time.tick < this.#swim.tick)
      this.#swim = { since: now, tick: obs.time.tick, at: obs.at };
    else if (Math.hypot(obs.at[0] - this.#swim.at[0], obs.at[2] - this.#swim.at[2]) >= 3)
      this.#swim = { since: this.#swim.since, tick: obs.time.tick, at: obs.at };
    const memory = this.#memory.current!;
    this.#doorWatch = watchDoor(this.#doorWatch, obs, memory);
    const residence = this.#shelterWatch.observe(memory, obs);
    if (residence) {
      this.#memory.change(value => { value.home.residence = residence; });
      void this.#memory.save();
    }
    this.#noticeOwner(obs, memory);
    if (!obs.dimension || obs.dimension === 'minecraft:overworld') {
      this.#timeOfDayRemarks(obs, memory);
      this.#watchProgress(obs, memory);
    }
    if (this.#running) {
      // Danger interrupts anything less important. Otherwise only something clearly more important does
      // (night falling while she is out mining, hunger), so steps are not abandoned for small reasons.
      // Do not send her out of a sealed shelter because a mob walked over
      // the lid. Physical cover is rechecked in the world at each observation.
      if (obs.task?.skill === 'dig_in' && obs.task.taskId === this.#running.taskId && obs.task.covered
          && !obs.afloat && (obs.air ?? 300) > 100 && obs.threats?.every(t => t.hidden)
          && !(this.#lastHurt?.cause === 'inWall' && now - this.#lastHurt.at < 5000)) {
        this.#preempt = false;
        return;
      }
      // Finish the climb while the same cave mobs are screened below her.
      if (obs.task?.taskId === this.#running.taskId && !isNight(obs) && !obs.time.thundering
          && (obs.task.skill === 'dig_in' && obs.task.exiting || obs.task.skill === 'dig_out')
          && screenedBelow(obs, now, this.#lastHurt)) {
        this.#preempt = false;
        return;
      }
      // The body can turn back between observations. Do not cancel its exit
      // and replace a known, lit staircase with a chase through a cave.
      if (obs.task?.skill === 'prospect_iron' && obs.task.taskId === this.#running.taskId
          && !((memory.blocked.trapped?.until ?? 0) > now) && canRetreatOnTrail(memory, obs)) {
        this.#preempt = false;
        return;
      }
      const urgent = this.#preempt;
      this.#preempt = false;
      const next = this.#decide({ obs, memory, now, request: this.#activeRequest(), ownerFresh: this.#ownerFresh, recentHurt: this.#lastHurt, doorWatch: this.#doorWatch });
      const needed = this.#running.intention.priority + (urgent || this.#running.intention.activity === 'plan' ? 1 : PREEMPT_MARGIN);
      const preparing = this.#running.intention.activity === 'plan' && this.#running.intention.call.skill !== 'build_plan';
      const stopPreparing = preparing && (!obs.plan || !['confirmed', 'running'].includes(obs.plan.status)
        || (next.call.skill === 'build_plan' && !Object.values(obs.planMissing ?? {}).some(n => n > 0)));
      if (!stopPreparing && (next.priority < needed || next.key === this.#running.intention.key)) return;
      // A walk whose way crosses water: let her swim on for a while before calling her ashore (seed 101, r22:
      // mining by a lake, called ashore and sent back in, 33 times over).
      if (next.key === 'dig_out' && obs.afloat && SWIMS_ON_THE_WAY.has(this.#running.intention.call.skill)
        && this.#swim && (obs.air ?? 300) > 100 && obs.time.tick - this.#swim.tick < 160
        && now - this.#swim.since < SWIM_GRACE_MS) return;
      if (this.#running.intention.key === 'farm' && this.#running.intention.call.skill === 'farm'
          && !this.#running.requestTaskId && obs.threats?.length && next.priority >= 80
          && ['flee', 'fight', 'go_home', 'rest', 'shelter'].includes(next.activity))
        this.#memory.change(value => { if (value.farm) noteFieldRetreat(value.farm, obs.time); });
      await this.#cancelCurrent();
    }
    this.#preempt = false;
    const intention = this.#decide({ obs, memory, now, request: this.#activeRequest(), ownerFresh: this.#ownerFresh, recentHurt: this.#lastHurt, doorWatch: this.#doorWatch });
    if (this.#request?.status === 'running' && intention.activity !== 'request' && intention.priority < 75) {
      // Nothing left to do for the request: it is satisfied.
      const pending = requestStep(this.#request.request, obs, memory, now);
      if (!pending) {
        this.#finishRequest('completed', null);
        if (this.#activeRequest()) { this.poke(); return; }
      }
      else if ('blocked' in pending && pending.blocked !== RETRY_LATER) this.#failRequest(pending.blocked);
    }
    // Java owns swimming out. A safe flee may finish synchronously between observations.
    if (intention.key === 'flee:heat') {
      if (obs.inLava || (now - this.#heatAttempt < 500 && !obs.threats?.length)) return;
      this.#heatAttempt = now;
    }
    if (this.#enabled) await this.#dispatch(intention, obs);
  }

  #activeRequest(): OwnerRequest | null {
    return this.#request?.status === 'running' ? this.#request.request : null;
  }

  async #prepare(): Promise<void> {
    const state = await this.#options.server.worldRequest({ action: 'state' }).catch(() => null);
    if (!state?.ok || !state.state) return;
    const memory = await this.#memory.open(state.state.worldId);
    let obs = await this.#observe();
    if (!obs || !this.#enabled) return;
    if (obs.nameTaken) return; // the old helper is still connected under her name
    if (!obs.present) {
      const spawned = await this.#options.server.lifeRequest({ op: 'spawn' }).catch(() => null);
      if (!spawned?.ok) return;
      obs = await this.#observe();
      if (!obs?.present) return;
    }
    if (!obs.dimension || obs.dimension === 'minecraft:overworld') await this.#findHome(obs, memory);
    if (!this.#enabled) return;
    this.#ready = true;
    this.#changed();
  }

  /** Find her bed and, next to it, the chest, crafting table and furnace she uses. */
  async #findHome(obs: Observation, memory: LifeMemory): Promise<void> {
    // Until she sleeps in the new room the server can still report the old camp respawn.
    // Once the hut exists, only its inspection can confirm what is in its bed slot.
    const inside = memory.home.builtAt && memory.home.inside;
    const centre = inside || obs.bed || memory.home.bed || memory.home.origin;
    if (!centre) return;
    const found = await this.#options.server.lifeRequest({ op: 'scan', x: centre[0], y: centre[1], z: centre[2], radius: 10,
      blocks: ['minecraft:chest', 'minecraft:crafting_table', 'minecraft:furnace', '#minecraft:beds'] }).catch(() => null);
    const nearest = (id: string): Pos | null => {
      const items = (found?.found ?? []).filter(item => id.startsWith('#') ? item.block.endsWith('_bed') : item.block === id);
      return items[0]?.at ?? null;
    };
    this.#memory.change(value => {
      if (!inside) value.home.bed = obs.bed ?? value.home.bed ?? nearest('#beds');
      value.home.chest = value.home.chest ?? nearest('minecraft:chest');
      value.home.craftingTable = value.home.craftingTable ?? nearest('minecraft:crafting_table');
      value.home.furnace = value.home.furnace ?? nearest('minecraft:furnace');
    });
    await this.#memory.save();
  }

  async #observe(): Promise<Observation | null> {
    const reply = await this.#options.server.lifeRequest({ op: 'observe' }).catch(() => null);
    if (!reply?.ok || !reply.state) return null;
    this.#obs = reply.state;
    this.#options.knowledge?.observe(reply.state);
    this.#lastObserved = this.#now();
    const { task, time, at } = reply.state;
    // A retreat can fail on the ridge and be possible in the valley. Ticks
    // also bound the pause if this server is running faster than real time.
    if (at && this.#memory.current) {
      for (const key of ['flee', 'flee:local']) {
        const pause = this.#memory.current.blocked[key]?.escape;
        if (!pause || time.tick < pause.retryTick && distance(at, pause.at) < 12) continue;
        this.#recentDone.delete(key);
        this.#memory.change(memory => { delete memory.blocked[key]; });
      }
      // A single visitor at the door can prevent sleep for several nights.
      // Recheck the original bed once the room is quiet. The server still
      // verifies the block, reach, occupancy and threat radius on use.
      const { home, blocked } = this.#memory.current;
      const retry = blocked.sleep?.disturbedBed;
      const { bed, present, alive, sleeping, dimension, threats } = reply.state;
      // A sequence of unsuccessful planting trips can leave a cooldown
      // longer than a day. With one seed and no food she cannot heal by
      // waiting. Retry once on a new clear morning, never in the same day.
      const plot = blocked['farm:new'], stock = reply.state.inventory;
      if (plot && plot.count >= 2 && plot.until > this.#lastObserved && (plot.plotDay ?? -1) < time.day
          && !task && !this.#activeRequest() && present && alive && !sleeping && !reply.state.afloat
          && dimension === 'minecraft:overworld' && time.timeOfDay >= 500 && time.timeOfDay < 6500
          && !time.thundering && !time.raining && threats?.length === 0 && !nearbyFood(reply.state)
          && home.builtAt && !home.repair && home.inside && distance(at, home.inside) < 2
          && !this.#memory.current.farm && !this.#memory.current.pantry?.bread
          && (reply.state.food ?? 20) <= 6 && stock && canPlantNow(stock, reply.state)
          && !count.food(stock) && !count.rawMeat(stock) && (stock['minecraft:wheat'] ?? 0) < 3) {
        this.#memory.change(memory => {
          memory.blocked['farm:new'] = { ...plot, until: this.#lastObserved, plotDay: time.day };
        });
      }
      if (retry && present && alive && !sleeping && dimension === 'minecraft:overworld' && threats?.length === 0
          && time.tick >= retry.retryTick && isNight(reply.state) && home.builtAt && !home.repair
          && home.inside && distance(at, home.inside) < 2 && home.bed && bed
          && distance(retry.at, bed) === 0 && distance(home.bed, bed) === 0 && distance(at, bed) <= 3) {
        this.#recentDone.delete('sleep');
        this.#memory.change(memory => { delete memory.blocked.sleep; });
      }
    }
    if (task?.skill === 'prospect_iron' && task.mine && task.taskId === this.#running?.taskId) {
      const returning = this.#running.intention.key === 'iron:return';
      this.#memory.change(value => recordMine(value, task.mine, time.day, false, returning));
      void this.#memory.save();
    } else if (this.#memory.current && at && (!reply.state.dimension || reply.state.dimension === 'minecraft:overworld')) {
      const last = currentMine(this.#memory.current)?.last;
      if (last && !last.returned && distance(at, last.home) <= 6) {
        this.#memory.change(() => { last.returned = true; });
        void this.#memory.save();
      }
    }
    if (!reply.state.dimension || reply.state.dimension === 'minecraft:overworld') this.#rememberSightings(reply.state);
    return reply.state;
  }

  #rememberSightings(obs: Observation): void {
    if (this.#memory.current) this.#memory.change(m => observeMap(m, obs));
    if (obs.forage?.seeds && this.#memory.current) this.#memory.change(memory => noteSeedPatch(memory, obs));
    const trip = this.#memory.current?.pastures, house = this.#memory.current?.home.inside;
    if (trip && obs.threats?.some(t => t.targeting && !t.hidden && t.at))
      this.#memory.change(memory => notePursuit(memory, obs));
    if (trip && (trip.trail?.length || trip.returning) && obs.at && house && distance(obs.at, house) <= 9
        && (trip.returning || trip.day !== obs.time.day || trip.trail?.some(p => distance(p, house) > 32))) {
      this.#memory.change(memory => finishPastureTrip(memory, obs));
    }
    if (obs.fibres && !obs.fibres.sheep && this.#memory.current && !shelterBed(obs, this.#memory.current) && !obs.sleeping
        && !this.#memory.current.map?.some(p => p.type === 'empty' && obs.at && distance(p.at, obs.at) < 32
          && p.tick <= obs.time.tick && obs.time.tick - p.tick < 8 * 24_000))
      this.#memory.change(memory => notePasture(memory, obs));
  }

  #noticeOwner(obs: Observation, memory: LifeMemory): void {
    const online = !!obs.owner;
    if (online && !this.#ownerWasOnline) this.#ownerFresh = true;
    this.#ownerWasOnline = online;
    if (online) this.#memory.change(value => { value.lastOwnerSeen = new Date(this.#now()).toISOString(); });
    if (this.#pendingRespawnLine && online) { void this.#remark(this.#pendingRespawnLine, true); this.#pendingRespawnLine = null; }
    void memory;
  }

  #timeOfDayRemarks(obs: Observation, memory: LifeMemory): void {
    if (!obs.owner || (obs.owner.distance ?? 999) > 48) return;
    if (obs.time.timeOfDay < 1500 && this.#saidMorning !== obs.time.day) { this.#saidMorning = obs.time.day; void this.#remark(lines.goodMorning()); }
    if (isNight(obs) && this.#saidNight !== obs.time.day && shelterBed(obs, memory)) { this.#saidNight = obs.time.day; void this.#remark(lines.goodNight()); }
  }

  async #dispatch(intention: Intention, obs: Observation): Promise<void> {
    // Ask only once per unchanged shortage, after all available preparation steps are exhausted.
    const plan = obs.plan;
    if (!plan || !['confirmed', 'running'].includes(plan.status) || plan.waiting !== 'materials') this.#lastSupplyHelp = null;
    if (obs.owner && plan?.waiting === 'materials' && intention.key === `plan-wait:${plan.planId}`) {
      const previous = this.#lastSupplyHelp;
      const id = plan.planId + ':' + plan.revision;
      if (!previous || previous.id !== id || (previous.detail !== intention.why && this.#now() - previous.at >= 30_000)) {
        this.#lastSupplyHelp = { id, detail: intention.why, at: this.#now() };
        void this.#remark('我暂时备不齐材料。' + intention.why, true);
      }
    }
    this.#noticeStill(obs, intention.call.skill);
    const taskId = randomUUID();
    const requestTaskId = intention.activity === 'request' ? this.#request?.taskId ?? null : null;
    this.#running = { intention, taskId, startedAt: this.#now(), requestTaskId, startAt: obs.at ?? null };
    this.#options.knowledge?.start(intention, taskId, obs);
    const reply = await this.#options.server.lifeRequest({ op: 'do', taskId, skill: intention.call.skill, args: intention.call.args ?? {} }).catch(() => null);
    if (!reply?.ok) {
      if (this.#running?.taskId === taskId) { this.#running = null; this.#options.knowledge?.cancel(); }
      this.#block(intention.key, 1);
      return;
    }
    if (intention.key === 'herd:scout') {
      this.#memory.change(value => { value.home.scoutTick = obs.time.tick; });
    } else if (intention.key === 'home:stroll') {
      this.#memory.change(memory => { memory.home.strollDay = obs.time.day; });
    } else if (intention.call.skill === 'explore' && intention.call.args?.seekPasture
        || intention.key === 'goto:sighting:minecraft:sheep' && obs.fibres && this.#memory.current?.home.builtAt
        && !shelterBed(obs, this.#memory.current)) {
      this.#memory.change(memory => startPastureLeg(memory, obs));
    } else if (intention.activity === 'go_home' && this.#memory.current?.pastures?.trail?.length) {
      this.#memory.change(memory => beginPastureReturn(memory, obs));
    }
    if (intention.key === 'pasture:wood' || intention.key === 'mine:kindling') {
      // A cancellation or restart on the road must not pay for a second detour.
      this.#memory.change(memory => { memory.home.localTimberDay = obs.time.day; });
      void this.#memory.save();
    }
    if (intention.key === 'farm' && intention.call.args?.expand) {
      this.#memory.change(value => { if (value.farm) value.farm.expandDay = obs.time.day; });
    }
    if (intention.key === 'farm:terrace') {
      this.#memory.change(value => { if (value.farm) value.farm.terraceDay = obs.time.day; });
      void this.#memory.save();
    }
    if (intention.call.skill === 'grow_grass' || intention.key === 'compost:leaves' || intention.key === 'gather_seeds'
        || intention.call.skill === 'farm' && intention.call.args?.returnHome) {
      this.#memory.change(memory => { memory.grassDay = obs.time.day; });
      void this.#memory.save();
    }
    if (intention.key === 'seeds:revisit' || intention.key === 'mine:grass') {
      this.#memory.change(memory => {
        const patch = memory.seedPatch;
        if (patch && (intention.key === 'seeds:revisit' || obs.at && distance(patch.at, obs.at) < 24))
          patch.triedDay = obs.time.day;
      });
    }
    if (intention.activity === 'greet' && obs.owner) {
      const memory = this.#memory.current!;
      const hours = memory.lastGreeted ? (this.#now() - Date.parse(memory.lastGreeted)) / 3_600_000 : 99;
      // Show them what she has been up to since she last said hello.
      const before = memory.greetedStats ?? { trees: 0, meals: 0, nights: 0, deaths: 0, built: 0, harvests: 0 };
      const since = { trees: memory.stats.trees - before.trees, harvests: memory.stats.harvests - before.harvests,
        built: memory.stats.built - before.built, nights: memory.stats.nights - before.nights };
      const lastGreeted = memory.lastGreeted ? Date.parse(memory.lastGreeted) : 0;
      const deaths = memory.deaths.filter(death => Date.parse(death.realAt) > lastGreeted).map(death => causeName(death.cause, death.attacker));
      const news = lines.whileAway(since, deaths);
      this.#memory.change(value => { value.lastGreeted = new Date(this.#now()).toISOString(); value.greetedStats = { ...value.stats }; });
      this.#ownerFresh = false;
      void this.#remark(news ? `${lines.greet(hours)}${news}` : lines.greet(hours), true);
    }
    if (requestTaskId && this.#request?.taskId === requestTaskId && this.#request.status === 'running'
      && this.#request.steps++ === 0) void this.#remark(lines.requestStarted(intention.label), true);
    this.#changed();
  }

  /** Set out another way next time she goes looking: a quarter turn from the way this trip went. */
  #turnExplore(trip: Intention): void {
    this.#memory.change(value => {
      const went = Number(trip.call.args?.yaw ?? value.explore?.yaw ?? 0);
      value.explore = { ...value.explore, yaw: (went + 90) % 360, trips: value.explore?.trips ?? 0 };
    });
  }

  async #cancelCurrent(): Promise<void> {
    const running = this.#running;
    if (!running) return;
    this.#running = null;
    this.#options.knowledge?.cancel();
    // Its finish is never learned from (the done event no longer matches), so a trip called off here (too far
    // from home, dusk) must turn her now, or she sets out the same way next time and walks the same strip again.
    if (running.intention.call.skill === 'explore') this.#turnExplore(running.intention);
    await this.#options.server.lifeRequest({ op: 'cancel' }).catch(() => undefined);
  }

  #done(event: Extract<LifeEvent, { type: 'done' }>): void {
    const running = this.#running;
    if (!running || running.taskId !== event.taskId) return;
    this.#running = null;
    const memory = this.#memory.current;
    if (memory) this.#learn(running, event.outcome, memory);
    if (memory && event.outcome.ok && event.outcome.progress) {
      const skill = running.intention.call.skill;
      if (skill === 'build_pen') this.#remember('围好了动物圈');
      if (skill === 'lure') this.#remember('带动物回家了');
      if (skill === 'breed') this.#remember('圈里有了幼崽');
    }
    this.poke();
  }

  #onEvent(event: LifeEvent): void {
    this.#options.knowledge?.event(event, this.#obs);
    const tick = this.#obs?.time.tick ?? 0;
    if (event.type === 'done') this.#box.event({ tick, type: 'done', skill: event.skill, ok: event.outcome.ok === true, ...(event.outcome.reason && { reason: event.outcome.reason }) });
    else if (event.type === 'danger') this.#box.event({ tick, type: 'danger', ...(event.health !== undefined && { health: event.health }), ...(event.cause && { cause: event.cause }) });
    else if (event.type === 'died') this.#box.event({ tick, type: 'died', cause: (event.attacker ?? event.cause).replace('minecraft:', '') });
    const memory = this.#memory.current;
    switch (event.type) {
      case 'done': return this.#done(event);
      case 'danger':
        if (event.hurt) this.#doorWatch = null;
        // A fight too: more monsters coming, or hurt badly, the brain may now choose to run.
        if (this.#running && (event.lowAir || this.#running.intention.priority < 90 || this.#running.intention.activity === 'fight')) {
          this.#preempt = true; this.poke();
        }
        if (event.hurt) this.#lastHurt = { ...(event.tick == null ? {} : { tick: event.tick }), at: this.#now(), ...(event.cause ? { cause: event.cause } : {}) };
        if (memory && event.hurt) this.#memory.change(value => {
          if (this.#obs?.at && this.#obs.dimension === 'minecraft:overworld')
            injury(value, 'hurt', this.#obs.at, this.#obs.time.tick, event.cause);
          value.mood = Math.max(0, value.mood - 0.02);
          if (value.pastures?.trail?.length || value.pastures?.returning) value.pastures.hurt = true;
        });
        // Suffocating inside a block: whatever failed before, digging out is the only thing that matters now.
        if (memory && event.hurt && event.cause === 'inWall') {
          this.#memory.change(value => { delete value.blocked.dig_out; });
          this.#markTrapped();
          if (this.#running?.intention.call.skill !== 'dig_out') { this.#preempt = true; this.poke(); }
        }
        break;
      case 'died':
        this.#shelterWatch.reset();
        this.#running = null;
        if (memory) {
          const cause = (event.attacker ?? event.cause).replace('minecraft:', '');
          this.#memory.change(value => {
            if (event.dimension === 'minecraft:overworld' && this.#obs) injury(value, 'death', event.at, this.#obs.time.tick, event.cause);
            value.deaths.push({ realAt: new Date(this.#now()).toISOString(), day: this.#obs?.time.day ?? 0,
              cause: event.cause, attacker: event.attacker ?? null, at: event.at, dimension: event.dimension });
            if (value.deaths.length > 50) value.deaths.shift();
            value.fears[cause] = Math.min(1, (value.fears[cause] ?? 0) + 0.5);
            if (this.#obs && (!this.#obs.dimension || this.#obs.dimension === 'minecraft:overworld') && isNight(this.#obs)) value.fears.night = Math.min(1, (value.fears.night ?? 0) + 0.3);
            value.mood = Math.max(0, value.mood - 0.2);
            value.stats.deaths++;
            if (value.pastures) {
              delete value.pastures.trail;
              delete value.pastures.returning;
              delete value.pastures.furthest;
              delete value.pastures.left;
              delete value.pastures.departureFibre;
              delete value.pastures.turn;
              delete value.pastures.hurt;
            }
            delete value.home.estimate;
          });
          void this.#memory.save();
        }
        this.#pendingRespawnLine = lines.died(causeName(event.cause, event.attacker));
        this.#remember(`她倒下了（${causeName(event.cause, event.attacker)}）`);
        break;
      case 'left_lava':
        this.#lastHurt = { at: this.#now(), cause: 'lava' };
        this.poke();
        break;
      case 'respawned':
        // A dead end or unsuitable ground at the place of death says nothing about spawn.
        this.#lastHurt = { at: this.#now(), ...(event.tick == null ? {} : { tick: event.tick }), cause: 'respawn' };
        this.#still = null;
        if (memory) this.#memory.change(value => {
          for (const key of ['flee', 'flee:local', 'dig_in', 'dig_out', 'trapped', 'place:bed', 'pantry:take', 'explore', 'chop_tree', 'hunt:food']) delete value.blocked[key];
        });
        this.poke();
        break;
      case 'chat':
        this.#ownerFresh = false;
        this.#options.onOwnerChat?.(event.from, event.text);
        break;
      case 'world':
        this.#onWorld(event.event);
        break;
    }
    this.#changed();
  }

  #onWorld(event: Record<string, unknown>): void {
    const type = String(event.type ?? ''), operation = String(event.operation ?? ''), kind = String(event.kind ?? '');
    const position = event.position as { x?: number; y?: number; z?: number } | undefined;
    const at: Pos | null = position && typeof position.x === 'number' ? [Math.round(position.x), Math.round(position.y ?? 64), Math.round(position.z ?? 0)] : null;
    const herAt = this.#obs?.at;
    const near = at && herAt ? distance(at, herAt) : Infinity;
    if (type === 'owner_join') { this.#ownerFresh = true; this.poke(); return; }
    if (type === 'structure_generated' && at) {
      this.#memory.change(value => {
        value.places.push({ kind, at, madeAt: new Date(this.#now()).toISOString(), visited: false });
        if (value.places.length > 50) value.places.shift();
      });
      void this.#remark(lines.newPlace(placeName(kind)));
      return;
    }
    if (type !== 'god_action') return;
    if (operation === 'lightning' && near < 40) {
      this.#memory.change(value => { value.mood = Math.max(0, value.mood - 0.05); value.fears.lightningBolt = Math.min(1, (value.fears.lightningBolt ?? 0) + 0.1); });
      void this.#remark(lines.lightning(), true);
      return;
    }
    if (operation === 'summon' && near < 48 && /zombie|skeleton|creeper|spider|witch|husk|drowned|stray/u.test(kind)) {
      void this.#remark(lines.monstersFromGod());
      this.#preempt = true; this.poke();
      return;
    }
    if (operation === 'give' || operation === 'heal' || operation === 'feed') {
      const what = operation === 'heal' ? '治疗' : operation === 'feed' ? '食物' : String(event.description ?? '').replace(/^主人给了她\s*/u, '').replace(/，.*$/u, '') || '礼物';
      this.#memory.change(value => {
        value.gifts.push({ realAt: new Date(this.#now()).toISOString(), what: what.slice(0, 200), from: this.#obs?.owner?.mode === 'survival' ? 'owner' : 'god' });
        if (value.gifts.length > 50) value.gifts.shift();
        value.mood = Math.min(1, value.mood + 0.1);
      });
      void this.#remark(lines.thanks(what, true), true);
    }
  }

  /** Update what she remembers from how a step went, and mark dead ends so she tries something else. */
  #learn(running: Running, outcome: Outcome, memory: LifeMemory): void {
    const { intention } = running;
    const observation = this.#obs;
    if (observation) this.#memory.change(m => recordResult(m, observation, intention.call, outcome));
    const facts = (outcome.facts ?? {}) as Record<string, unknown>;
    if ((intention.call.skill === 'lure' || intention.call.skill === 'explore' && intention.call.args?.seekPasture)
        && !outcome.ok && outcome.kind === 'interrupted'
        && outcome.reason === 'pasture_patrol' && this.#obs) {
      const obs = this.#obs;
      const herd = intention.key === 'herd:scout' || intention.call.skill === 'lure';
      this.#memory.change(value => { notePatrol(value, obs, facts, herd); });
      if (herd) this.#block(intention.key, (memory.blocked[intention.key]?.count ?? 0) + 1);
      void this.#memory.save();
      return;
    }
    if (intention.call.skill === 'grow_grass' && outcome.ok && facts.boneMealUsed === 1 && facts.seedPlants === true)
      this.#memory.change(value => { delete value.blocked['mine:grass']; });
    if ((intention.key === 'compost:leaves' || intention.key === 'gather_seeds') && outcome.ok && Number(facts.seedsPicked) > 0) {
      this.#memory.change(value => { delete value.blocked['mine:grass']; });
    } else if (intention.key === 'compost' && this.#obs) {
      const { time } = this.#obs;
      this.#memory.change(value => {
        if (value.farm) recordCompost(value.farm, intention.call, outcome, time);
      });
    }
    if (intention.activity === 'home_project' && intention.call.skill === 'explore' && intention.call.args?.seekTrees
        && memory.home.builtAt && this.#obs) {
      const day = this.#obs.time.day;
      this.#memory.change(value => { value.home.timberDay = day; });
    }
    if (intention.activity === 'home_project' && intention.call.skill === 'chop_tree'
        && memory.home.builtAt && (!memory.home.bed || memory.home.campBed) && this.#obs) {
      const day = this.#obs.time.day;
      this.#memory.change(value => { value.home.localTimberDay = day; });
    }
    if (intention.call.skill === 'light_hut' && outcome.kind !== 'interrupted') {
      let verified = false;
      this.#memory.change(value => { verified = recordLight(value, intention.call, outcome); });
      if (!verified) this.#block('light_hut', 1, 5 * 60_000);
      else if (outcome.progress && facts.placed === 1) this.#remember('在工作台上方装好火把，照亮了小屋');
      void this.#memory.save();
      return;
    }
    if (intention.call.skill === 'lay_rug' && outcome.kind !== 'interrupted') {
      let verified = false;
      this.#memory.change(value => { verified = recordRug(value, intention.call, outcome); });
      if (!verified) this.#block('lay_rug', 1, 5 * 60_000);
      else if (outcome.progress && Number(facts.placed) > 0) {
        this.#remember('用余下的羊毛在床边铺好了地毯');
        void this.#note('home', '在床边铺好了地毯，床头留了一块空地。');
      }
      void this.#memory.save();
      return;
    }
    if (intention.call.skill === 'renovate' && this.#obs && outcome.kind !== 'interrupted') {
      const tick = this.#obs.time.tick;
      const before = memory.home.renovation?.stage ?? 1;
      let inspected = false;
      this.#memory.change(value => { inspected = recordRenovation(value, intention.call, outcome, tick); });
      if (inspected) {
        const house = this.#memory.current?.home.renovation;
        if (outcome.ok && house && house.stage > before) {
          const note = house.stage === 2 ? '给小屋添了门廊和木阶' : house.stage === 3 ? '给小屋盖好了坡屋顶'
            : house.stage === 5 ? '在露台窗边安好了粮仓' : '在家旁边搭好了带灯的工作露台';
          void this.#note('home', note + '。');
          this.#remember(note);
        }
        void this.#memory.save();
        return;
      }
      this.#block('renovate', 1, 5 * 60_000);
      return;
    }
    if (intention.call.skill === 'wander' && outcome.ok && !outcome.progress && facts.lingered === true) this.#lastSkill = null;
    if (intention.call.skill === 'prospect_iron' && this.#obs && outcome.kind !== 'interrupted') {
      const day = this.#obs.time.day;
      this.#memory.change(value => recordMine(value, facts, day, true, intention.key === 'iron:return'));
      void this.#memory.save();
    }
    if (intention.key === 'stone:quarry' && this.#obs) {
      const day = this.#obs.time.day;
      this.#memory.change(value => {
        value.quarryDay = day;
        value.quarryMisses = outcome.ok && Number(facts.gained) > 0 ? 0 : (value.quarryMisses ?? 0) + 1;
      });
      void this.#memory.save();
    }
    if ((intention.key === 'iron:mine' || intention.key === 'stone:scout') && this.#obs && outcome.kind !== 'interrupted') {
      const day = this.#obs.time.day;
      this.#memory.change(value => {
        if (intention.key === 'iron:mine') value.ironSearchDay = day;
        else value.stoneSearchDay = day;
      });
      void this.#memory.save();
    }
    if (intention.key.startsWith('granary:') && this.#obs && outcome.ok && !outcome.wait) {
      const tick = this.#obs.time.tick;
      let checked = false;
      this.#memory.change(value => { checked = recordGrain(value, intention.call, outcome, tick); });
      if (checked) void this.#memory.save();
      else {
        this.#block(intention.key, 1, 5 * 60_000);
        return;
      }
    }
    if ((intention.key === 'pantry:store' || intention.key === 'pantry:take') && outcome.ok && !outcome.wait) {
      const at = factPos(facts.chest);
      const moved = Number(facts.moved);
      const limit = Number(intention.call.args?.count);
      if (at && memory.home.chest && distance(memory.home.chest, at) === 0 && Number.isInteger(moved) && moved >= 0 && moved <= limit) {
        this.#memory.change(value => {
          const old = value.pantry && distance(value.pantry.at, at) === 0 ? value.pantry.bread : 0;
          const bread = intention.key === 'pantry:store' ? Math.min(12, old + moved)
            : moved < limit ? 0 : Math.max(0, old - moved);
          value.pantry = { at, bread };
        });
        void this.#memory.save();
      }
    }
    // Entering spectator mode or leaving ends ambient company. It is not a material shortage.
    if (intention.call.skill === 'follow' && outcome.reason === 'owner_away') {
      if (running.requestTaskId && this.#request?.taskId === running.requestTaskId) this.#failRequest('follow:owner_away');
      return;
    }
    // Exact shortages are in the next observation. She can gather or craft immediately; when she cannot,
    // check her supply chest every half minute in case the owner has added the missing items.
    if (intention.call.skill === 'build_plan' && outcome.kind === 'material') {
      this.#block(`plan-supplies:${String(intention.call.args?.planId ?? '')}`, 0, 30_000);
      return;
    }
    if (intention.key === 'supply:charcoal' && outcome.reason === 'furnace_busy' && !memory.home.charcoalFurnace) {
      this.#block('supply:busy', 1, 300_000);
      return;
    }
    if (intention.key === 'supply:charcoal' && outcome.reason === 'no_furnace')
      this.#memory.change(value => { delete value.home.charcoalFurnace; });
    const pos = factPos;
    // The same step finishing over and over within moments is a loop, whatever it reports: stop it for a while.
    const stamp = this.#now(), recent = (this.#recentDone.get(intention.key) ?? []).filter(at => stamp - at < 5000);
    recent.push(stamp);
    this.#recentDone.set(intention.key, recent);
    // Running too: a flee that ends the moment it starts while the brain still sees danger is a disagreement,
    // not safety. A short pause lets the brain fight or dig in instead.
    // Repeated zero-length walks must yield even when the client is older
    // and reports the support block instead of the walkable cell above it.
    if (recent.length >= 4 && !running.requestTaskId && intention.call.skill === 'go_to'
        && outcome.ok && outcome.progress === false) {
      this.#recentDone.delete(intention.key);
      this.#block(intention.key, 1, 10_000);
      return;
    }
    const spinningFlee = intention.call.skill === 'flee';
    if (recent.length >= 12 && (!IDLE_SKILLS.has(intention.call.skill) || spinningFlee)) {
      this.#recentDone.delete(intention.key);
      this.#block(intention.key, (memory.blocked[intention.key]?.count ?? 0) + 1, spinningFlee ? 30_000 : 2 * 60_000);
      return;
    }
    // Ran as far as she could, and it is still close: running again at once gets no further (acceptance 3, 33-3:
    // six flees in a second, each "done" with the creeper 9 blocks off, then cornered). Let the brain fight or wait.
    if (outcome.ok && intention.call.skill === 'flee' && (!outcome.progress || Number(facts.threats ?? 0) > 0)
        && Number(facts.displacement ?? 0) < 8) {
      this.#block(intention.key, 0, intention.key === 'flee:local' ? 2000 : 10_000);
      return;
    }
    if (outcome.ok && intention.call.skill === 'dig_out') this.#memory.change(value => { delete value.blocked.trapped; });
    // Looking her hut over: nothing to fix is no dead end, just done until the next look.
    if (intention.key === 'rear_exit' && facts.houseBlocks) {
      const day = this.#obs?.time.day;
      this.#memory.change(value => {
        const previous = value.home.survey;
        recordHouseBlocks(value, facts);
        // Once she is back inside, a stationary guard must not trigger
        // another trip every 600 ticks, even if the app restarts.
        if (value.home.survey !== previous && day !== undefined && outcome.ok && outcome.progress && pos(facts.at))
          value.home.rearTripDay = day;
      });
      void this.#memory.save();
    }
    if (intention.key === 'repair_hut' && outcome.kind !== 'interrupted') {
      const tick = this.#obs?.time.tick;
      this.#memory.change(value => {
        if (tick !== undefined) value.home.checkedTick = tick;
        // A look-over also sets down the furniture she carries: remember where it went.
        if (outcome.ok) { delete value.home.repair; takeHutFurniture(value, facts); }
        else if (outcome.kind === 'material') value.home.repair = { need: String(facts.need ?? '#minecraft:planks').slice(0, 80), count: Math.max(1, Number(facts.count ?? 1)) };
        else if (facts.facing === value.home.facing && recordHouseBlocks(value, facts)) {
          // A partial repair can still prove the old pantry and furnace were
          // destroyed. Keep the repair pending and use the new material count.
          takeHutFurniture(value, facts, true);
          const left = facts.remaining;
          if (typeof left === 'number' && Number.isInteger(left) && left >= 0 && left <= 81)
            value.home.repair = left === 0 && facts.hasDoor === false ? { need: '#minecraft:wooden_doors', count: 1 }
              : { need: '#minecraft:planks', count: Math.max(1, left) };
        }
      });
      if (outcome.ok) {
        if (outcome.progress) { void this.#note('home', '把小屋坏掉的地方修好了。'); this.#remember('修好了小屋'); }
        void this.#memory.save();
        return;
      }
      if (outcome.kind === 'material') { void this.#memory.save(); return; }
    }
    // The body can finish the plot, then lose the path back. Retain its measured crop,
    // but leave the trip failed and let the normal interruption / retry logic run.
    if (!outcome.ok && intention.activity !== 'request' && intention.call.skill === 'farm' && intention.call.args?.returnHome
        && facts.returned === false && (outcome.reason === 'garden_return' || outcome.reason === 'garden_unsafe') && this.#obs) {
      const { time } = this.#obs;
      this.#memory.change(value => {
        if (intention.key === 'farm:terrace') recordTerrace(value, intention.call, facts, time);
        if (intention.key === 'farm' && value.farm) {
          const { x, y, z } = intention.call.args ?? {};
          const at = pos([x, y, z]);
          if (at && !distance(at, value.farm.centre)) recordFieldSurvey(value.farm, facts, time.tick);
        }
      });
      void this.#memory.save();
    }
    if (intention.key === 'farm' && outcome.ok && !outcome.wait && this.#obs) {
      const tick = this.#obs.time.tick;
      this.#memory.change(value => {
        if (value.farm) recordFieldSurvey(value.farm, facts, tick);
      });
    }
    // Healthy immature crops are normal. Check again the next game morning instead of backing
    // off for an hour after several empty visits. Failed access and owner requests stay separate.
    if ((intention.activity === 'farm' || intention.activity === 'get_food') && intention.key === 'farm' && memory.farm && outcome.ok
      && !outcome.wait && outcome.progress === false && facts.skipped === 0) {
      this.#memory.change(value => {
        if (value.farm) value.farm.tendedDay = this.#obs?.time.day ?? value.farm.tendedDay;
        delete value.blocked.farm;
      });
      void this.#memory.save();
      return;
    }
    if (intention.call.skill === 'station_run' && outcome.ok && outcome.progress) {
      const where = factPos(facts.chest);
      const smelter = intention.call.args?.smelter === true;
      const at = smelter ? memory.production?.smelter?.chest : memory.production?.collector;
      const item = facts.product;
      const moved = facts.collected;
      if (where && at && distance(at, where) === 0 && facts.kind === (smelter ? 'smelter' : 'collector')
        && typeof moved === 'number' && Number.isInteger(moved) && moved >= 1 && moved <= 8
        && (smelter ? item === 'minecraft:stone' || item === 'minecraft:iron_ingot' : item === 'minecraft:cobblestone')) {
        this.#memory.change(value => {
          if (!value.production) return;
          if (smelter) {
            value.production.smelterRuns = (value.production.smelterRuns ?? 0) + 1;
            if (item === 'minecraft:iron_ingot') value.production.smelterIron = (value.production.smelterIron ?? 0) + moved;
          } else value.production.collectorRuns = (value.production.collectorRuns ?? 0) + 1;
        });
        void this.#memory.save();
        const name = item === 'minecraft:iron_ingot' ? '铁锭' : item === 'minecraft:stone' ? '石头' : '圆石';
        void this.#note('visit', '从' + (smelter ? '自动熔炉的出料箱' : '漏斗收集箱') + '取回了 ' + moved + ' 块' + name + '。');
      }
    }
    if (intention.call.skill === 'station_survey') {
      const active = this.#request;
      if (active && active.taskId === running.requestTaskId && active.status === 'running' && active.request.kind === 'station'
        && !active.request.chest && outcome.kind !== 'interrupted') {
        const at = factPos(facts.chest);
        if (!outcome.ok || !at || !memory.home.bed || distance(at, memory.home.bed) > 20) {
          this.#failRequest(outcome.reason ?? 'station_no_site');
        } else {
          active.request = { ...active.request, chest: at, automatic: true };
          active.updatedAt = this.#now();
          void this.#note('visit', '选好了空地，出料箱放在 ' + at.join(' · ') + '。');
        }
      }
      return;
    }
    if (running.requestTaskId && running.requestTaskId === this.#request?.taskId && this.#request.request.kind === 'station'
      && !outcome.ok && (outcome.reason === 'needs_crafting_table' || outcome.reason === 'crafting_table_unreachable')) {
      this.#failRequest(outcome.reason);
      return;
    }
    if (intention.call.skill === 'portal_scout' || intention.call.skill === 'collection_station' || intention.call.skill === 'auto_smelter') {
      if (!outcome.ok && outcome.kind !== 'interrupted' && running.requestTaskId === this.#request?.taskId) {
        this.#failRequest(outcome.reason ?? 'no_dry_route');
        return;
      }
      if (outcome.ok && outcome.progress) {
        if (intention.call.skill !== 'portal_scout') {
          const chest = factPos(facts.chest), input = factPos(facts.input), fuel = factPos(facts.fuel);
          const { x, y, z } = intention.call.args ?? {};
          const furnace = intention.call.skill === 'auto_smelter';
          if (!chest || chest[0] !== x || chest[1] !== y || chest[2] !== z || (furnace
            ? !input || !fuel || distance(input, [x, y + 3, z]) !== 0 || distance(fuel, [x + 1, y + 2, z]) !== 0
            : facts.tested !== true)) {
            if (running.requestTaskId && running.requestTaskId === this.#request?.taskId) this.#failRequest('station_changed');
            return;
          }
          this.#memory.change(value => {
            value.production ??= {};
            if (furnace && input && fuel) {
              value.production.smelter = { chest, input, fuel };
              value.production.smelterRuns = value.production.smelterIron = 0;
            }
            if (!furnace) { value.production.collector = chest; value.production.collectorRuns = 0; }
          });
          void this.#memory.save();
        }
        const where = facts.dimension === 'minecraft:the_end' ? '末地' : facts.dimension === 'minecraft:the_nether' ? '下界' : '主世界';
        const message = intention.call.skill === 'portal_scout' ? '在' + where + '探查了落脚点附近的路'
          : intention.call.skill === 'auto_smelter' ? '搭好了自动熔炉，顶部放原料，东侧放燃料，底部箱子收成品' : '搭好了漏斗收集箱，拉杆开关测试通过';
        this.#remember(message);
        void this.#note('visit', message + '。');
      }
    }
    // A hut found already finished still counts as built the first time.
    const firstHut = intention.call.skill === 'build_hut' && !memory.home.builtAt;
    if (firstHut && !running.requestTaskId && intention.key === 'build_hut' && !outcome.ok && outcome.kind === 'material'
        && outcome.reason === 'missing_building_blocks' && facts.need === '#minecraft:planks') {
      // On uneven ground a first stack can fall short. Acquire the missing
      // blocks immediately. A quote does not mean a single block was placed.
      const site = posSchema.safeParse(facts.site), blocks = facts.count, obs = this.#obs;
      if (site.success && obs?.at && obs.inventory && obs.dimension === 'minecraft:overworld'
          && distance(obs.at, site.data) <= 32 && (!memory.home.origin || distance(memory.home.origin, site.data) === 0)
          && typeof blocks === 'number' && Number.isInteger(blocks) && blocks > 0 && blocks <= 81
          && facts.carried === count.building(obs.inventory) && facts.carried < blocks) {
        const { tick, day } = obs.time;
        this.#memory.change(value => {
          value.home.estimate = { site: site.data, blocks, tick, day };
          delete value.blocked.build_hut;
        });
        void this.#memory.save();
        return;
      }
    }
    if (outcome.ok && !outcome.wait && outcome.progress === false && !IDLE_SKILLS.has(intention.call.skill) && !firstHut) {
      // Done, but nothing changed (no water to farm by, nothing to store): not worth repeating straight away.
      const repeats = (memory.blocked[intention.key]?.count ?? 0) + 1;
      this.#block(intention.key, repeats);
      // For the owner's request that is not done: say so (her-life e2e: a farm with nothing tilled said "弄好了").
      if (running.requestTaskId && intention.activity === 'request' && this.#request?.taskId === running.requestTaskId)
        this.#failRequest(`${intention.call.skill}:nothing_done`);
      return;
    }
    if (outcome.ok && !outcome.wait) {
      delete memory.blocked[intention.key];
      this.#memory.change(value => {
        // Something done: no longer stuck.
        if (outcome.progress && !IDLE_SKILLS.has(intention.call.skill)) delete value.stall;
        if (outcome.progress) value.mood = Math.min(1, value.mood + 0.02);
        switch (intention.call.skill) {
          case 'go_to':
            if (intention.key === 'seeds:revisit') delete value.blocked['mine:grass'];
            if (intention.key.startsWith('pasture:back:') && value.pastures?.trail) {
              const index = Number(intention.key.split(':').at(-1));
              value.pastures.trail = value.pastures.trail.slice(0, index);
              delete value.blocked['pasture:home'];
              delete value.blocked.go_home;
            }
            if (intention.key.startsWith('goto:sighting:')) {
              // She can hunt again here even if she just found nothing where she set out.
              delete value.blocked['hunt:food'];
              if (intention.key === 'goto:sighting:minecraft:sheep') delete value.blocked['hunt:sheep'];
            }
            break;
          case 'chop_tree': value.stats.trees++; break;
          case 'reopen_path':
            for (const key of ['trapped', 'home:no_path', 'go_home', 'go_to', 'sleep', 'dig_out', 'shelter:hut'])
              delete value.blocked[key];
            break;
          case 'dig_out': {
            delete value.blocked.trapped; delete value.blocked.go_home; delete value.blocked.sleep;
            delete value.blocked['home:no_path'];
            // A trunk unreachable from the canopy may now be at eye level.
            // A no-op escape or a one-block hop must not reset a failed search.
            const start = running.startAt, end = pos(facts.at);
            if (outcome.progress && start && end && (Math.abs(start[1] - end[1]) >= 3 || distance(start, end) >= 6)) {
              for (const key of ['chop_tree', 'mine', 'mine:grass', 'dig_in', 'explore']) delete value.blocked[key];
            }
            break;
          }
          case 'explore': {
            const at = pos(facts.at), last = value.explore?.at;
            if (at && last && distance(at, last) < 24) {
              // The last survey may have ended here yesterday. A failed
              // tree search back at the hut does not describe this stand.
              if (intention.activity === 'home_project' && intention.call.args?.seekTrees
                  && running.startAt && distance(at, running.startAt) >= 28)
                delete value.blocked.chop_tree;
              // Ended up where the last trip ended: not a new area. Turn, and wait a while before trying again.
              value.explore = { ...value.explore, yaw: (value.explore?.yaw ?? 0) + 90, trips: value.explore?.trips ?? 0, at };
              value.blocked.explore = { count: (value.blocked.explore?.count ?? 0) + 1, until: this.#now() + (intention.call.args?.seekTrees ? 12_000 : 4 * 60_000) };
              if (intention.key === 'explore' && intention.call.args?.seekPasture) value.blocked.explore.revisit = at;
              break;
            }
            // A new area: what was missing back there may be here.
            for (const key of Object.keys(value.blocked)) if (/^(chop_tree|mine|mine:grass|forage|shear|hunt:.*)$/u.test(key)) delete value.blocked[key];
            {
              const base = value.explore?.base ?? running.startAt ?? at;
              value.explore = { yaw: Number(facts.yaw ?? value.explore?.yaw ?? 0), trips: (value.explore?.trips ?? 0) + 1, ...(at ? { at } : {}), ...(base ? { base } : {}) };
            }
            break;
          }
          case 'eat': value.stats.meals++; break;
          case 'sleep': if (outcome.progress) { value.stats.nights++; value.mood = Math.min(1, value.mood + 0.03); } break;
          case 'farm': {
            const args = intention.call.args as { x: number; y: number; z: number };
            const day = this.#obs?.time.day ?? 0;
            if (intention.key === 'farm:terrace') {
              if (this.#obs) recordTerrace(value, intention.call, facts, this.#obs.time);
              break;
            }
            if (!value.farm && Number(facts.sown ?? 0) > 0)
              value.farm = { centre: pos(facts.firstSown) ?? [args.x, args.y, args.z], tendedDay: day, lastHarvest: 0 };
            const harvested = Number(facts.harvested ?? 0) > 0;
            if (value.farm && (intention.activity !== 'request' || distance(value.farm.centre, [args.x, args.y, args.z]) <= 6)) {
              value.farm.tendedDay = day;
              if (harvested) value.farm.lastHarvest = day;
              if (intention.key === 'farm:new' && this.#obs) recordFieldSurvey(value.farm, facts, this.#obs.time.tick);
            }
            if (harvested) value.stats.harvests++;
            break;
          }
          case 'place': {
            const at = pos(facts.at), block = String(facts.block ?? '');
            if (at && block === 'minecraft:crafting_table') {
              if (!value.home.builtAt && outcome.progress) value.home.temporaryTable = at;
              const base = value.home.inside ?? value.home.origin;
              if (value.home.builtAt && base && distance(base, at) > 8) value.home.fieldTable = at;
              else {
                value.home.craftingTable = at;
                if (value.home.spots) delete value.home.spots.craftingTable;
              }
            }
            if (at && block.endsWith('_bed') && (!value.home.builtAt || intention.key !== 'place:bed')) {
              value.home.bed = at;
              if (!value.home.builtAt && intention.key === 'place:bed') value.home.campBed = true;
            }
            if (at && block === 'minecraft:chest') { value.home.chest = at; if (value.home.spots) delete value.home.spots.chest; }
            if (at && block === 'minecraft:furnace') {
              if (intention.call.args?.workshop) value.home.charcoalFurnace = at;
              else { value.home.furnace = at; if (value.home.spots) delete value.home.spots.furnace; }
            }
            break;
          }
          case 'build_hut': {
            delete value.home.estimate;
            if (!value.home.builtAt) value.stats.built++;
            const facing = String(facts.facing ?? ''), inside = pos(facts.inside);
            if (facing === 'north' || facing === 'south' || facing === 'east' || facing === 'west') value.home.facing = facing;
            if (inside) value.home.inside = inside;
            value.home.origin = pos(facts.origin);
            takeHutFurniture(value, facts);
            value.home.door = pos(facts.door);
            delete value.home.remaining;
            value.home.builtAt = new Date(this.#now()).toISOString();
            break;
          }
        }
        if (intention.activity === 'visit') {
          const index = Number(intention.key.split(':')[1]);
          const place = value.places[index];
          if (place) place.visited = true;
        }
      });
      if (intention.call.skill === 'build_hut') { void this.#remark(lines.builtHome(), true); void this.#note('home', '盖好了自己的小屋。'); }
      if (intention.activity === 'visit') {
        const place = memory.places[Number(intention.key.split(':')[1])];
        if (place) { void this.#note('visit', `去看了${placeName(place.kind)}。`); void this.#remark(lines.visited(placeName(place.kind))); }
      }
      if (intention.call.skill === 'chop_tree') this.#remember(`砍了一棵树（捡到 ${String(facts.gained ?? '?')} 块原木）`);
      if (intention.call.skill === 'farm' && Number(facts.harvested ?? 0) > 0) { this.#remember(`收了 ${String(facts.harvested)} 株庄稼`); void this.#note('farm', `收了 ${String(facts.harvested)} 株庄稼。`); }
      if (intention.call.skill === 'sleep' && outcome.progress) void this.#note('sleep', '在自己的床上睡了一觉。');
      if (intention.call.skill === 'hunt' && Number(facts.kills ?? 0) > 0) this.#remember('打猎回来了');
      if (intention.call.skill === 'shear' && Number(facts.wool) > 0) this.#remember(`剪到 ${String(facts.wool)} 块羊毛，留着做床`);
      if (intention.key === 'wool:web' && Number(facts.string) > 0)
        this.#remember(`从露天的蛛网取到 ${String(facts.string)} 根线，留着做床`);
      // A successful skill can still have moved only part of a stack or tilled without planting.
      if (running.requestTaskId && this.#request?.taskId === running.requestTaskId) {
        const request = this.#request.request;
        if (intention.call.skill === 'chest_store' && request.kind === 'materials') {
          const index = request.stored ?? 0;
          if (facts.moved !== request.items[index]?.count) this.#failRequest('chest_store:partial');
          else this.#request = { ...this.#request, request: { ...request, stored: index + 1 } };
        }
        if (intention.call.skill === 'give' && request.kind === 'give' && facts.given !== request.count)
          this.#failRequest('give:partial');
        if (intention.call.skill === 'farm' && request.kind === 'farm') {
          if (facts.sown !== request.plots) this.#failRequest('farm:partial');
          else if (request.bread > 0) this.#request = { ...this.#request, request: { ...request, planted: true } };
        }
      }
      if (running.requestTaskId && intention.finishesRequest && this.#request?.taskId === running.requestTaskId) {
        this.#finishRequest('completed', null);
      }
      void this.#memory.save();
      return;
    }
    if (outcome.wait) { this.#block(intention.key, 0, 30_000); return; }
    // A trip cut short (too far from home, night, a monster) found nothing that way: next time set out another way,
    // or she walks the same strip out and back day after day.
    if (outcome.kind === 'interrupted' && intention.call.skill === 'explore') this.#turnExplore(intention);
    if (intention.call.skill === 'farm' && outcome.reason === 'field_guarded' && this.#obs) {
      const tick = this.#obs.time.tick;
      if (memory.farm && memory.home.inside && this.#obs.at && distance(memory.home.inside, this.#obs.at) < 2)
        this.#memory.change(value => { if (value.farm) value.farm.guardedTick = tick; });
      else this.#block(intention.key, 1, 5000);
    }
    if (outcome.kind === 'interrupted') return;
    // Nowhere to walk to from here: maybe she is trapped (a pit, a cave). Digging out checks, and stops at once if she is not.
    // "No place to stand" because the spot was out of walking range is not being trapped.
    const tooFar = outcome.facts?.lastWalk === 'too_far';
    if (TRAPPED_REASONS.test(outcome.reason ?? '') && !tooFar && intention.call.skill !== 'dig_out') {
      this.#markTrapped();
      if (intention.call.skill === 'sleep' || intention.activity === 'go_home' || intention.key === 'station:home')
        this.#block('home:no_path', 1, 15 * 60_000);
    }
    // Even a failed action may leave a substantial building. Seed 681007 placed
    // 33 blocks before hitting the step limit and used to abandon them all.
    const interruptedBuild = intention.call.skill === 'build_hut' && !memory.home.builtAt && (outcome.reason === 'could_not_climb_to_roof'
      || (outcome.reason === 'too_many_failed_steps' && (Number(facts.placed) > 0 || !!memory.home.origin)));
    if (intention.call.skill === 'build_hut' && (outcome.reason === 'unfinished' || interruptedBuild)) this.#memory.change(value => {
      delete value.home.estimate;
      const left = Number(facts.remaining);
      value.home.remaining = Number.isSafeInteger(left) && left > 0 ? left : undefined;
      const origin = pos(facts.origin), facing = String(facts.facing ?? '');
      if (origin) value.home.origin = origin;
      if (facing === 'north' || facing === 'south' || facing === 'east' || facing === 'west') value.home.facing = facing;
      if (facts.hasBed && !value.home.bed) value.home.bed = pos(facts.bed);
      // Hardly a block placed or dug this time, again: something there she cannot get past (her doorstep dug away,
      // the door's spot out of reach). Start afresh somewhere else rather than circling this spot for days.
      const stalled = Number(facts.placed ?? 0) + Number(facts.dug ?? 0) <= 3;
      value.home.stalls = stalled ? (value.home.stalls ?? 0) + 1 : 0;
      if (stalled && value.home.stalls >= 2 && !facts.hasBed && !value.home.builtAt) {
        delete value.home.remaining;
        value.home.origin = null; value.home.facing = undefined; value.home.inside = undefined; value.home.stalls = 0;
        value.home.spots = undefined;
      }
    });
    // A furniture spot in her hut that something else already fills: stop trying to put the piece there.
    if (outcome.reason === 'cell_occupied' && intention.key.startsWith('furnish:')) this.#memory.change(value => {
      if (value.home.spots) delete value.home.spots[intention.key.slice('furnish:'.length) as 'chest' | 'furnace'];
    });
    // A failed search in the field says nothing about a table back at home.
    if ((outcome.reason === 'crafting_table_unreachable' || outcome.reason === 'needs_crafting_table') && running.startAt) {
      const start = running.startAt;
      this.#memory.change(value => {
        if (tableInRange(start, value.home.craftingTable)) value.home.craftingTable = null;
        if (tableInRange(start, value.home.fieldTable)) delete value.home.fieldTable;
      });
    }
    if (intention.call.skill === 'dig_out' && running.startAt && outcome.reason) {
      const old = memory.blocked.dig_out;
      const dig = { at: running.startAt, reason: outcome.reason };
      const same = old?.dig?.reason === dig.reason && distance(old.dig.at, dig.at) < 2;
      const count = same ? old.count + 1 : 1;
      this.#block('dig_out', count, same ? Math.min(180_000, 30_000 * count) : undefined);
      this.#memory.change(value => { if (value.blocked.dig_out) value.blocked.dig_out.dig = dig; });
    }
    // A dead end: try something else for a while, longer each time it repeats.
    const repeats = (memory.blocked[intention.key]?.count ?? 0) + 1;
    // With no refuge, both escape keys dispatch exactly the same local search.
    if (intention.key === 'flee' && intention.call.args?.x == null && !running.requestTaskId)
      this.#block('flee:local', repeats, 2000);
    // After placing the walls, try from a different footing before night. Keep normal backoff if it persists.
    const treeSearch = intention.call.skill === 'explore' && intention.call.args?.seekTrees;
    if (intention.key !== 'dig_out' || !running.startAt || !outcome.reason)
      this.#block(intention.key, repeats, treeSearch ? Math.min(45_000, 6000 * repeats)
      : (interruptedBuild || outcome.reason === 'unfinished') && repeats === 1 && Number(facts.placed) > 3 ? 5_000 : undefined);
    if (intention.key === 'sleep' && outcome.reason === 'cannot_sleep_now' && outcome.kind === 'environment'
        && facts.seesBed === true && typeof facts.monsters === 'number' && facts.monsters > 0 && this.#obs) {
      const args = intention.call.args;
      const bed = factPos([args?.x, args?.y, args?.z]);
      const retryTick = this.#obs.time.tick + 400;
      if (bed) this.#memory.change(value => {
        if (value.blocked.sleep) value.blocked.sleep.disturbedBed = { at: bed, retryTick };
      });
    }
    // Exploring the same way failed: turn for next time.
    if (intention.call.skill === 'explore') this.#turnExplore(intention);
    this.#memory.change(value => { value.mood = Math.max(0, value.mood - 0.01); });
    if (running.requestTaskId && this.#request?.taskId === running.requestTaskId && repeats >= 3) {
      this.#finishRequest('failed', `${intention.call.skill}:${outcome.reason ?? outcome.kind}`);
      void this.#remark(lines.stuck(needName(outcome.reason ?? '')), true);
    } else if (repeats === 3 && this.#obs?.owner && intention.activity !== 'plan') {
      void this.#remark(lines.stuck(needName(outcome.reason ?? '')));
    }
  }

  /** Count daytime with nothing done; past STALL_TICKS she is stuck and the brain changes course. */
  #watchProgress(obs: Observation, memory: LifeMemory): void {
    const tick = obs.time.tick, last = this.#watchedTick;
    this.#watchedTick = tick;
    const task = obs.task, running = this.#running;
    if (running && task && task.taskId === running.taskId && task.skill === running.intention.call.skill
        && (task.skill === 'build_hut' || task.skill === 'renovate') && task.changes && task.changes > (running.changes ?? 0)) {
      // The server reports completed digs and placements only. Walks, old
      // task IDs and unchanged counts cannot prolong a stalled repair.
      running.changes = task.changes;
      if (memory.stall) this.#memory.change(value => { delete value.stall; });
      return;
    }
    if (restingAtHome(obs, memory)) {
      if (memory.stall) this.#memory.change(value => { delete value.stall; });
      return;
    }
    if (last === null || tick <= last) return;
    const home = memory.home;
    const settled = !!(home.builtAt && home.bed && !home.campBed && home.furnace && home.chest);
    // Settled in, she may idle as she likes; by night, asleep, or with the owner, nothing is expected of her.
    if (settled || isNight(obs) || obs.sleeping || obs.owner || this.#activeRequest()) return;
    const quiet = (memory.stall?.quiet ?? 0) + Math.min(400, tick - last);
    if (quiet < STALL_TICKS) { this.#memory.change(value => { value.stall = { level: value.stall?.level ?? 0, quiet }; }); return; }
    this.#memory.change(value => { value.stall = { level: (value.stall?.level ?? 0) + 1, quiet: 0 }; delete value.blocked.unstick; });
    this.#remember('在这里好久没做成事了，换个办法');
    this.#box.trigger('stalled', '好久没做成事了');
    if (this.#running && this.#running.intention.priority < 48) this.#preempt = true;
  }

  #markTrapped(): void {
    this.#box.trigger('trapped', '走不出去了');
    this.#memory.change(value => { value.blocked.trapped = { count: (value.blocked.trapped?.count ?? 0) + 1, until: this.#now() + 15 * 60_000 }; });
  }

  /** Steps that should move her, yet she is still where she was: she is stuck somewhere walking cannot leave. */
  #noticeStill(obs: Observation, skill: string): void {
    const at = obs.at, previous = this.#lastSkill;
    this.#lastSkill = skill;
    if (!at) return;
    if (!this.#still || distance(this.#still.at, at) > 2.5) { this.#still = { at, moves: 0 }; return; }
    if (previous && MOVING_SKILLS.has(previous)) this.#still.moves++;
    if (this.#still.moves >= 6) { this.#still.moves = 0; this.#markTrapped(); }
  }

  #block(key: string, count: number, forMs?: number): void {
    // Looking further afield is cheap to retry; everything else backs off longer each time.
    // Running and fighting: in a fight her place changes by the second, so "cornered" a minute ago says little
    // (seed 20261209, r22: flee still barred 50 s after one cornered, she stood at 5 health under a skeleton).
    const combat = key === 'flee' || key.startsWith('fight');
    const cap = key === 'explore' ? 4 : 60;
    // A missed dig (falling gravel, losing sight of a block) must not keep her underground for
    // minutes. Recheck after settling, with a short bounded delay even on repeated failures.
    const delay = key === 'flee:local' ? 2000
      : key === 'dig_out' || key === 'dig_in' ? Math.min(30_000, 5_000 * 2 ** Math.max(0, count - 1))
      : combat ? Math.min(60_000, 15_000 * 2 ** Math.max(0, count - 1))
        : Math.min(cap, 2 ** Math.max(0, count - 1)) * 60_000;
    const wait = forMs ?? delay;
    const obs = this.#obs;
    const escape = (key === 'flee' || key === 'flee:local') && obs?.at
      ? { at: obs.at, retryTick: obs.time.tick + Math.ceil(wait / 50) } : null;
    this.#memory.change(value => {
      value.blocked[key] = { count, until: this.#now() + wait, ...(escape && { escape }),
        ...(key === 'farm:new' && obs && { plotDay: obs.time.day }) };
    });
  }

  /** The owner's request cannot be done: end it and tell them why in plain words. */
  #failRequest(reason: string): void {
    if (!this.#request || this.#request.status !== 'running') return;
    const kind = this.#request.request.kind;
    this.#finishRequest('failed', kind === 'scout' || kind === 'station' ? lines.cannot(reason) : reason);
    void this.#remark(lines.cannot(reason), true);
  }

  #finishRequest(status: RequestRecord['status'], error: string | null): void {
    if (!this.#request || this.#request.status !== 'running') return;
    if (status === 'completed' && this.#request.total) {
      this.#request.completed = (this.#request.completed ?? 0) + 1;
      const next = this.#request.remaining?.shift();
      if (next) {
        this.#request.request = next;
        this.#request.updatedAt = this.#now();
        this.#preempt = true;
        this.#changed();
        this.poke();
        return;
      }
    }
    delete this.#request.remaining;
    this.#request = { ...this.#request, status, error, updatedAt: this.#now() };
    if (status === 'completed') void this.#remark(lines.requestDone(), true);
    this.#options.onRequestFinished?.(structuredClone(this.#request));
    this.#changed();
  }

  async #remark(text: string, important = false): Promise<void> {
    const now = this.#now();
    if (!this.#obs?.owner) return; // nobody to hear it
    if (!important && now - this.#lastRemark < REMARK_GAP) return;
    this.#lastRemark = now;
    await this.say(text).catch(() => undefined);
  }

  async #note(kind: string, text: string): Promise<void> {
    await this.#options.server.lifeRequest({ op: 'note', kind, text }).catch(() => undefined);
  }

  #remember(text: string): void {
    this.#recent.push({ at: this.#now(), text });
    if (this.#recent.length > 50) this.#recent.shift();
  }

  #changed(): void { this.#options.changed?.(); }
}
