import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { minecraftWorldReplySchema } from '../../shared/minecraft-world';
import { lifeEventSchema, lifeResponseSchema } from './life/protocol';
import type { LifeEvent, LifeRequest, LifeResponse } from './life/protocol';
import type { MinecraftWorldReply, MinecraftWorldRequest } from '../../shared/minecraft-world';

const SERVER_INFO = /^\[\d{2}:\d{2}:\d{2}\] \[Server thread\/INFO\]: (.+)$/u;
const PLAYER_EVENT = /^([A-Za-z0-9_]{1,16}) (joined|left) the game$/u;
const PLAYER_LIST = /^There are \d+ of a max of \d+ players online:(.*)$/u;

export const DEDICATED_READY = /^Done \([\d.]+s\)! For help, type "help"$/u;

/** Commands are only hard-coded strings and acknowledgements only match server-thread output. */
export class MinecraftDedicatedConsole {
  readonly exit: Promise<void>;
  readonly #waiters = new Set<(line: string | null) => void>();
  #closed = false;
  #lastError: string | null = null;
  stopping = false;

  constructor(readonly child: ChildProcessWithoutNullStreams, onPlayers: (event: { name: string; joined: boolean } | string[]) => void) {
    this.exit = new Promise<void>((resolve) => {
      child.once('error', (error) => { this.#lastError = error.message; });
      child.once('close', (code, signal) => {
        this.#closed = true;
        this.#lastError ??= `Minecraft server exited (${signal ?? code ?? 'unknown result'}).`;
        for (const waiter of this.#waiters) waiter(null);
        resolve();
      });
    });
    child.stdin.on('error', (error) => { this.#lastError = error.message; });
    createInterface({ input: child.stdout }).on('line', (line: string) => {
      // Java server diagnostics may contain player chat. Use only console-shaped state messages.
      const info = SERVER_INFO.exec(line)?.[1];
      if (!info) return;
      for (const waiter of this.#waiters) waiter(info);
      const player = PLAYER_EVENT.exec(info);
      if (player?.[1]) onPlayers({ name: player[1], joined: player[2] === 'joined' });
      const names = PLAYER_LIST.exec(info)?.[1];
      if (names !== undefined) onPlayers(names.split(',').map(name => name.trim()).filter(name => /^[A-Za-z0-9_]{1,16}$/u.test(name)));
    });
    // Java launcher errors such as an invalid runtime or failed bind give the UI useful context.
    createInterface({ input: child.stderr }).on('line', (line: string) => {
      if (line.trim()) this.#lastError = line.trim().slice(0, 300);
    });
  }

  get closed(): boolean { return this.#closed; }

  /** Her body's reports. Only well-formed server-thread lines with the exact prefix count. */
  onLifeEvent(listener: (event: LifeEvent) => void): () => void {
    const prefix = 'DeskPet life event ';
    const onLine = (line: string | null) => {
      if (line === null || !line.startsWith(prefix) || line.length > 65_536) return;
      try {
        const event = lifeEventSchema.safeParse(JSON.parse(line.slice(prefix.length)));
        if (event.success) listener(event.data);
      } catch { /* Not an event. */ }
    };
    this.#waiters.add(onLine);
    return () => { this.#waiters.delete(onLine); };
  }

  lifeRequest(input: LifeRequest, timeoutMs = 10_000): Promise<LifeResponse> {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const settle = (reply?: LifeResponse, error?: Error) => {
        clearTimeout(timer); this.#waiters.delete(onLine);
        if (error) reject(error); else resolve(reply!);
      };
      const onLine = (line: string | null) => {
        if (line === null) { settle(undefined, new Error('minecraft.worldClosed')); return; }
        const prefix = 'DeskPet life response ';
        if (!line.startsWith(prefix) || line.length > 65_536) return;
        try {
          const reply = lifeResponseSchema.safeParse(JSON.parse(line.slice(prefix.length)));
          if (reply.success && reply.data.requestId === requestId) settle(reply.data);
        } catch { /* Untrusted console content cannot answer a request. */ }
      };
      const timer = setTimeout(() => settle(undefined, new Error('minecraft.lifeTimeout')), timeoutMs);
      this.#waiters.add(onLine);
      if (this.#closed) { onLine(null); return; }
      try { this.send(`deskpet life ${Buffer.from(JSON.stringify({ ...input, requestId })).toString('base64url')}`); }
      catch (error) { settle(undefined, error instanceof Error ? error : new Error('minecraft.worldClosed')); }
    });
  }
  get error(): string | null { return this.#lastError; }

  send(command: string): void {
    if (this.#closed || !this.child.stdin.writable) throw new Error('Minecraft server console is unavailable.');
    this.child.stdin.write(`${command}\n`);
  }

  /** Register before writing; only structured server-thread replies can settle this request. */
  worldRequest(input: MinecraftWorldRequest): Promise<MinecraftWorldReply> {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const settle = (reply?: MinecraftWorldReply, error?: Error) => {
        clearTimeout(timer); this.#waiters.delete(onLine);
        if (error) reject(error); else resolve(reply!);
      };
      const onLine = (line: string | null) => {
        if (line === null) { settle(undefined, new Error('世界已经关闭，请重新打开后再试。')); return; }
        const prefix = 'DeskPet world response ';
        if (!line.startsWith(prefix) || line.length > 65_536) return;
        try {
          const reply = minecraftWorldReplySchema.safeParse(JSON.parse(line.slice(prefix.length)));
          if (reply.success && reply.data.requestId === requestId) settle(reply.data);
        } catch { /* Untrusted console content cannot acknowledge an operation. */ }
      };
      const timer = setTimeout(() => settle(undefined, new Error('世界还没有回应，请稍后查看结果。')), input.action === 'confirm' ? 120_000 : 15_000);
      this.#waiters.add(onLine);
      if (this.#closed) { onLine(null); return; }
      try { this.send(`deskpet world ${Buffer.from(JSON.stringify({ ...input, requestId })).toString('base64url')}`); }
      catch (error) { settle(undefined, error instanceof Error ? error : new Error('暂时无法连接世界。')); }
    });
  }

  waitFor(pattern: RegExp, timeoutMs: number, description: string, signal?: AbortSignal, command?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (error?: Error) => {
        this.#waiters.delete(onLine);
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error) reject(error); else resolve();
      };
      const onLine = (line: string | null) => {
        if (line === null) settle(new Error(this.#lastError ?? 'Minecraft server console closed.'));
        else if (pattern.test(line)) settle();
      };
      const onAbort = () => settle(new Error('Minecraft server operation was stopped.'));
      const timer = setTimeout(() => settle(new Error(`Minecraft server did not acknowledge ${description}.`)), timeoutMs);
      this.#waiters.add(onLine);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      if (this.#closed) { onLine(null); return; }
      try { if (command) this.send(command); }
      catch (error) { settle(error instanceof Error ? error : new Error('Minecraft server command failed.')); }
    });
  }
}
