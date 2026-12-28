import { syncConsolidations } from './consolidation-state';
import { isDeepStrictEqual } from 'node:util';
import { EncryptedJsonStore } from '../persistence';
import type { VaultKeyProvider } from '../persistence';
import { EncryptedStoreWriteError } from '../persistence/encrypted-json-store';
import { createDefaultState, persistentStateSchema } from './schemas';
import type { PersistentState } from './schemas';

export class DomainRepository {
  readonly #store: EncryptedJsonStore<PersistentState>;
  #state: PersistentState | null = null;
  #mutationQueue: Promise<void> = Promise.resolve();
  #commitUncertain = false;
  readonly #suppressedMemoryRecall = new Set<string>();
  #suppressionChanges = 0; #commits = 0; #counted: PersistentState | null = null;

  constructor(path: string, vault: VaultKeyProvider) {
    this.#store = new EncryptedJsonStore({ path, schema: persistentStateSchema, defaultValue: createDefaultState, vault });
  }

  async initialize(): Promise<void> {
    if (this.#state === null) {
      const loaded = await this.#store.load();
      const beforeConsolidations = JSON.stringify(loaded); syncConsolidations(loaded);
      if (beforeConsolidations !== JSON.stringify(loaded)) await this.#store.save(loaded);
      if (loaded.chatMessages.some((message) => message.status === 'streaming')) {
        for (const message of loaded.chatMessages) {
          if (message.status === 'streaming') { message.status = 'failed'; message.errorCode = 'chat.interrupted'; }
        }
        await this.#store.save(loaded);
      }
      // Publish recovery only after its durable write, just like ordinary transactions.
      this.#state = loaded;
    }
  }

  #current(): PersistentState {
    if (this.#commitUncertain) throw new Error('repository.commitUncertain');
    if (this.#state === null) {
      throw new Error('DomainRepository must be initialized before use.');
    }
    return this.#state;
  }

  /** A private copy of this moment's state. A commit replaces the authority and never edits it, so each collection
   * can wait to be copied until someone reads it: most callers want one small field, several times a second. */
  snapshot(): PersistentState {
    const state = this.#current(), copy = {} as PersistentState;
    for (const key of Object.keys(state) as Array<keyof PersistentState>) {
      const settle = (value: unknown): void => { Object.defineProperty(copy, key, { value, writable: true, enumerable: true, configurable: true }); };
      Object.defineProperty(copy, key, { enumerable: true, configurable: true, set: settle,
        get: () => { const value = structuredClone(state[key]); settle(value); return value; } });
    }
    return copy;
  }

  /** Counts every commit and suppression, so a caller that checks often can tell that nothing changed since. */
  version(): string {
    const state = this.#current();
    if (state !== this.#counted) { this.#counted = state; this.#commits++; }
    return `${this.#commits}:${this.#suppressionChanges}`;
  }

  /** Clone only the requested collection/value, never expose mutable authority. */
  read<K extends keyof PersistentState>(key: K): PersistentState[K] { return structuredClone(this.#current()[key]); }

  async flush(): Promise<void> { await this.#mutationQueue; }

  /** Re-enter through authenticated authority before a UI read or retry. */
  async recoverAuthority(): Promise<void> {
    const recover = async (): Promise<void> => {
      if (!this.#commitUncertain) return;
      let persisted: PersistentState | null;
      try { persisted = await this.#store.readPersisted(); }
      catch (cause) { throw new Error('repository.commitUncertain', { cause }); }
      if (persisted === null) throw new Error('repository.commitUncertain');
      this.#state = persisted; this.#commitUncertain = false;
    };
    this.#mutationQueue = this.#mutationQueue.then(recover, recover);
    await this.#mutationQueue;
  }

  /** Process-local privacy boundary after a requested deletion cannot be confirmed. */
  suppressMemoryRecall(ids: readonly string[]): void { for (const id of ids) this.#suppressedMemoryRecall.add(id); this.#suppressionChanges++; }
  clearMemoryRecallSuppression(ids: readonly string[]): void { for (const id of ids) this.#suppressedMemoryRecall.delete(id); this.#suppressionChanges++; }
  isMemoryRecallSuppressed(id: string): boolean { return this.#suppressedMemoryRecall.has(id); }
  memoryRecallSuppressionIds(): ReadonlySet<string> { return new Set(this.#suppressedMemoryRecall); }

  async transaction<T>(mutation: (draft: PersistentState) => T | Promise<T>): Promise<T> {
    let resolveResult: ((value: T) => void) | undefined;
    let rejectResult: ((reason: unknown) => void) | undefined;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });

    const execute = async (): Promise<void> => {
      try {
        if (this.#commitUncertain) {
          let recovered: PersistentState | null;
          try { recovered = await this.#store.readPersisted(); }
          catch (cause) { throw new Error('repository.commitUncertain', { cause }); }
          if (recovered === null) throw new Error('repository.commitUncertain');
          this.#state = recovered;
          this.#commitUncertain = false;
        }
        const current = structuredClone(this.#current());
        const output = await mutation(current);
        syncConsolidations(current);
        if (this.#store.hasPersistedValue && isDeepStrictEqual(current, this.#state)) { resolveResult?.(output); return; }
        const validated = persistentStateSchema.parse(current);
        try { await this.#store.save(validated); }
        catch (writeError) {
          if (!(writeError instanceof EncryptedStoreWriteError)) throw writeError;
          // The file rename may have committed even when acknowledgement failed.
          // Resolve only from authenticated disk state, never from the draft.
          let persisted: PersistentState | null;
          try { persisted = await this.#store.readPersisted(); }
          catch {
            this.#commitUncertain = true;
            throw new Error('repository.commitUncertain', { cause: writeError });
          }
          if (persisted === null) {
            this.#commitUncertain = true;
            throw new Error('repository.commitUncertain', { cause: writeError });
          }
          if (JSON.stringify(persisted) !== JSON.stringify(validated)) {
            this.#state = persisted;
            throw writeError;
          }
        }
        this.#state = validated;
        resolveResult?.(output);
      } catch (error) {
        rejectResult?.(error);
      }
    };
    this.#mutationQueue = this.#mutationQueue.then(execute, execute);
    await this.#mutationQueue;
    return result;
  }
}
