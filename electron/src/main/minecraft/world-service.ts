import { readAtlas } from './world-atlas';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { minecraftMapUrl, minecraftWorldStateSchema } from '../../shared/minecraft-world';
import type { AtlasPage, MinecraftLifeSummary, MinecraftWorldRequest, MinecraftWorldReply, MinecraftWorldSnapshot, MinecraftWorldState } from '../../shared/minecraft-world';
import type { MinecraftDedicatedServer } from './dedicated-server';
import type { MinecraftSurveyPlanStatus } from '../../shared/minecraft-dedicated';
import { atomicWriteFile } from '../persistence/atomic-file';
import { readMinecraftWorldEvents, readMinecraftWorldState } from './world-events';

const imageSchema = z.object({ dataUrl: z.string().max(4_000_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u), at: z.iso.datetime() });
const storedSchema = z.object({ status: minecraftWorldStateSchema.nullable(), mapImage: imageSchema.nullable() });
const localDate = (now: Date): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** Read-only event access, explicit server actions, and a local last-view cache. No model dependency. */
export class MinecraftWorldService {
  readonly #path: string;
  #last: MinecraftWorldState | null = null;
  #image: MinecraftWorldSnapshot['mapImage'] = null;
  #loaded: Promise<void> | null = null;
  #refresh: Promise<MinecraftWorldSnapshot> | null = null;
  constructor(readonly server: MinecraftDedicatedServer, root: string,
    readonly capture: (url: string) => Promise<string | null>, readonly activity: () => string = () => '',
    readonly life: (frame: MinecraftWorldState) => MinecraftLifeSummary | null = () => null,
    readonly plan: () => MinecraftSurveyPlanStatus | null = () => null) {
    this.#path = join(root, 'minecraft-dedicated', 'world-last-view.json');
  }
  getState(): Promise<MinecraftWorldSnapshot> {
    this.#refresh ??= this.#getState().finally(() => { this.#refresh = null; });
    return this.#refresh;
  }
  renderNearbyMap(): void {
    if (this.#last?.herOnline) this.server.renderNearbyMap(this.#last);
  }
  /** A moving marker needs neither a screenshot nor another read of today's entire event log. */
  async request(input: MinecraftWorldRequest): Promise<MinecraftWorldReply & { activity?: string; life?: MinecraftLifeSummary | null; atlas?: AtlasPage }> {
    if (input.action === 'atlas') {
      await (this.#loaded ??= this.#load());
      if (input.worldId !== this.#last?.worldId) return { requestId: 'atlas', ok: false, error: '世界已切换，请重新打开地图。' };
      const atlas = await readAtlas(this.server.getState().worldPath, input);
      return { requestId: 'atlas', ok: true, atlas };
    }
    const result = await this.server.worldRequest(input);
    if (input.action !== 'state' || !result.ok || !result.state?.herOnline || this.server.getState().status !== 'running') return result;
    if (result.state.surface && result.state.worldId === this.#last?.worldId) this.#last = result.state;
    return { ...result, activity: this.activity() || '她正在世界里活动。', life: this.life(result.state) };
  }
  async setPaused(paused: boolean): Promise<MinecraftWorldSnapshot> {
    // Persist the setting as well as stopping normally, so relaunch does not undo a pause.
    await this.server.setSettings({ enabled: !paused });
    if (!paused) await this.server.start();
    await this.#refresh;
    return this.getState();
  }
  async #load(): Promise<void> {
    try {
      const saved = storedSchema.parse(JSON.parse(await readFile(this.#path, 'utf8')));
      this.#last = saved.status; this.#image = saved.mapImage;
    } catch { /* Missing or damaged preview never changes the world. */ }
  }
  async #getState(): Promise<MinecraftWorldSnapshot> {
    this.#loaded ??= this.#load(); await this.#loaded;
    const server = this.server.getState(), running = server.status === 'running';
    let current = this.#last, error: string | null = null;
    let live = false;
    // The world folder may have been replaced while DeskPet was closed. A cache belongs to one world.
    try {
      const local = await readMinecraftWorldState(server.worldPath);
      if (local && (!current || current.worldId !== local.worldId)) { this.#last = null; this.#image = null; current = local; }
    } catch { /* A disk snapshot is never evidence of someone being online. */ }
    if (running) {
      try {
        const result = await this.server.worldRequest({ action: 'state' });
        if (result.ok && result.state) {
          current = result.state; live = true;
          if (this.#last && this.#last.worldId !== current.worldId) { this.#last = null; this.#image = null; }
        }
        else error = result.error ?? '暂时看不到她的近况。';
      } catch (failure) { error = failure instanceof Error ? failure.message : '暂时无法连接世界。'; }
    }
    const mapState = current?.herOnline ? current : this.#last ?? current;
    const mapUrl = minecraftMapUrl(mapState);
    if (live && current?.herOnline && !current.surface && (!this.#image || Date.now() - Date.parse(this.#image.at) >= 60_000)) {
      try {
        const image = await this.capture(mapUrl);
        if (image) this.#image = imageSchema.parse({ dataUrl: image, at: new Date().toISOString() });
      } catch { /* Retain the last successful image when tiles are not ready. */ }
    }
    if (live && current?.herOnline) {
      this.#last = current;
      if (current.surface) this.#image = null;
    }
    try { await atomicWriteFile(this.#path, JSON.stringify({ status: this.#last, mapImage: this.#image }) + '\n'); }
    catch { error ??= '这次的画面暂时没能保存，下次打开时可能还是之前的画面。'; }
    let events: MinecraftWorldSnapshot['events'] = [];
    try {
      const result = await readMinecraftWorldEvents(server.worldPath, localDate(new Date()), current ? { worldId: current.worldId } : {});
      events = result.events;
      if (result.truncated) error ??= '今天的故事比较多，这里暂时只显示了一部分。';
    } catch { error ??= '今天的故事暂时读不到，稍后再来看看。'; }
    const stillRunning = this.server.getState().status === 'running';
    // The live offline position is spawn. A paused map and its marker belong to the same snapshot.
    const displayed = !current?.herOnline && this.#last?.surface ? this.#last : current;
    return { running: stillRunning, status: current && displayed ? { ...displayed, herOnline: stillRunning && live && current.herOnline,
      ownerOnline: stillRunning && live && current.ownerOnline } : null,
      activity: stillRunning && live && current?.herOnline ? this.activity() || '她正在世界里活动。' : stillRunning ? '暂时看不到她的近况。' : '世界已暂停，等你回来再继续。',
      events, mapUrl, mapImage: this.#image, error,
      plan: stillRunning && live && current?.herOnline ? this.plan() : null,
      life: stillRunning && live && current?.herOnline ? this.life(current) : null };
  }
}
