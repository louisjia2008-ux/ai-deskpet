import { readFileSync } from 'node:fs';
import { atomicWriteFile } from '../../../persistence/atomic-file';
import { consolidate, contradiction } from './organize';
import { usable } from './validation';
import { emptyKnowledge, knowledgeSchema, type Journal, type Knowledge } from './schema';

function read(file: string, frozen: boolean) {
  let book: Knowledge;
  try {
    book = knowledgeSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    if (!frozen && (error as NodeJS.ErrnoException).code === 'ENOENT') return emptyKnowledge();
    // Never replace an unreadable book, or silently run a different blind-test snapshot.
    throw new Error('常识文件无法读取，或与当前游戏版本不符。');
  }
  for (const rule of book.rules) {
    if (contradiction(rule)) rule.status = 'review';
    else if (rule.status === 'active' && !usable(rule, book.revision))
      throw new Error('常识中有缺少验证依据的生效规则。');
  }
  return book;
}

/** Single writer. The batch runner serializes worlds and commits only after checking both segments. */
export class KnowledgeStore {
  #book: Knowledge;
  #writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string, readonly frozen: boolean) {
    this.#book = read(file, frozen);
  }

  get current(): Knowledge { return this.#book; }

  async save(data: Journal, revision = this.#book.revision + 1): Promise<void> {
    if (this.frozen || revision <= this.#book.revision) return this.#writing;
    const next = consolidate(this.#book, { data, revision });
    const snapshot = JSON.stringify(next) + '\n';
    this.#book = next;
    // Each caller still observes its own error. A later full snapshot also contains the unsaved evidence.
    this.#writing = this.#writing.catch(() => undefined).then(() => atomicWriteFile(this.file, snapshot));
    return this.#writing;
  }
}
