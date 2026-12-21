import type { MinecraftDedicatedServerSnapshot } from '../../shared/minecraft-dedicated';
import type { MinecraftCompanionService } from './companion-service';

const holdsWorld = new Set(['starting', 'running', 'restarting', 'stopping']);

/** Reconciles the one Core helper against the currently running local world. */
export class MinecraftDedicatedCompanion {
  #world: MinecraftDedicatedServerSnapshot | null = null;
  #attached: string | null = null;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #operation: Promise<void> | null = null;
  #disposed = false;
  #error: string | null = null;

  /** {@code standDown}: her body lives in the mod, so the old network helper must not take her name. */
  constructor(private readonly companion: MinecraftCompanionService, private readonly dataDirectory: string, private readonly changed: () => void,
    private readonly standDown: () => boolean = () => false) {}

  ownsHelper(): boolean { return this.#attached !== null; }
  reserved(): boolean { return this.ownsHelper() || holdsWorld.has(this.#world?.status ?? ''); }
  error(): string | null { return this.#error; }

  update(world: MinecraftDedicatedServerSnapshot): void {
    const target = this.#target();
    this.#world = world;
    if (this.#target() !== target) {
      this.#error = null;
      if (this.#retry) clearTimeout(this.#retry);
      this.#retry = null;
    }
    this.sync();
  }

  #target(): string | null {
    const world = this.#world;
    if (this.#disposed || world?.status !== 'running' || this.standDown()) return null;
    return JSON.stringify([world.port, world.startedAt, world.ownerName, world.botName, world.settings.allowPlanApproval]);
  }

  #scheduleRetry(): void {
    if (this.#retry) return;
    this.#retry = setTimeout(() => { this.#retry = null; this.sync(true); }, 5_000);
    this.#retry.unref();
  }

  sync(retrying = false): void {
    if (this.#disposed || this.#operation || this.#retry) return;
    const target = this.#target();
    if (!target && !this.#attached) return;
    if (target && target === this.#attached) {
      const state = this.companion.getState();
      if (state.connectionState === 'ready' || state.connectionState === 'connecting') return;
      if (!retrying) {
        this.#error = state.lastError;
        this.#scheduleRetry();
        this.changed();
        return;
      }
    }
    this.#operation = Promise.resolve().then(async () => {
      const world = this.#world;
      const desired = this.#target();
      if (this.#attached || desired) await this.companion.disconnect();
      this.#attached = null;
      if (!world || !desired || desired !== this.#target()) return;
      this.#attached = desired;
      await this.companion.connect({ host: '127.0.0.1', port: world.port, username: world.botName, auth: 'offline',
        version: world.versions.minecraft, ownerName: world.ownerName }, () => {
        if (desired !== this.#target()) throw new Error('Minecraft dedicated world changed while the bot was connecting.');
      }, { dataDirectory: this.dataDirectory, execute: world.settings.allowPlanApproval && world.ownerName !== '' });
      this.#error = null;
    }).catch(error => {
      if (this.#disposed || this.#target() !== target) return;
      this.#error = error instanceof Error ? error.message.slice(0, 500) : 'Minecraft bot could not connect.';
      this.#scheduleRetry();
    }).finally(() => {
      this.#operation = null;
      this.changed();
      this.sync();
    });
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
    await this.#operation;
  }
}
