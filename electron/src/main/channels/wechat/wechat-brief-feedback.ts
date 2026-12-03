import { join } from 'node:path';
import { z } from 'zod';
import { EncryptedJsonStore, type VaultKeyProvider } from '../../persistence/encrypted-json-store';
import type { WeChatDigestEntry } from './wechat-digest-scheduler';

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const topic = z.string().min(2).max(48);
const stateSchema = z.strictObject({
  rules: z.array(z.strictObject({ topic, addedAt: z.number().int().nonnegative() })).max(64),
  receipts: z.array(z.strictObject({ eventId: hash, reply: z.string().max(500) })).max(1024),
});
const normalize = (value: string): string => value.normalize('NFKC').toLowerCase().trim();
const undo = /^(撤销|撤销少看|撤销简报反馈)$/u;
const less = /^第[ \t]*([0-9]{1,3})[ \t]*条[ \t]*(?:(?:这类|这类的)(?:以后)?少给我|少看「([^「」\r\n]{2,48})」)$/u;
const word = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const generic = new Set(('今天 昨天 明天 最近 终于 现在 这次 这个 这些 一个 如何 为什么 我们 他们 大家 可以 什么 有关 关于'
  + ' 全新 最新 发布 开始 快讯 消息 文章 新闻 公众号 观察 解读 了解 分享 介绍 盘点 推荐 揭晓 重点'
  + ' 第一次 第一 全部 这是 到底 其实 还有 正在 怎样 大幅 正式 今年 今年度'
  + ' the and for with from that this what when where which your news latest review how new are have').split(' '));

/** Alphanumeric terms match whole words, so muting AI never demotes a title about trains. */
export function briefTitleMatches(title: string, term: string): boolean {
  const needle = normalize(term);
  if (!needle) return false;
  if (!/^[a-z0-9 ]+$/u.test(needle)) return normalize(title).includes(needle);
  return new RegExp(`(?:^|[^a-z0-9])${needle}(?:$|[^a-z0-9])`, 'u').test(normalize(title));
}

function chooseTopic(title: string, summary: string, keywords: readonly string[]): string | undefined {
  const byLength = (a: string, b: string): number => b.length - a.length;
  const usable = (term: string): boolean => topic.safeParse(term).success && /\p{L}/u.test(term) && !generic.has(normalize(term));
  const configured = keywords.map(value => value.trim()).filter(value => usable(value) && briefTitleMatches(title, value));
  if (configured.length) return configured.sort(byLength)[0];
  const candidates = [...word.segment(title.normalize('NFKC'))].filter(part => part.isWordLike && usable(part.segment))
    .map(part => part.segment);
  // A headline word echoed in the already delivered summary is usually more informative than headline framing.
  return candidates.sort((a, b) => Number(briefTitleMatches(summary, b)) - Number(briefTitleMatches(summary, a)) || byLength(a, b))[0];
}

interface FeedbackHost {
  expand(index: number): Promise<WeChatDigestEntry | null | undefined>;
  keywords(): Promise<readonly string[]>;
  assertCurrent(): Promise<void>;
}

export class WeChatBriefFeedback {
  #queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string, private readonly vault: VaultKeyProvider, private readonly now = Date.now) {}

  #store(binding: string): EncryptedJsonStore<z.infer<typeof stateSchema>> {
    hash.parse(binding);
    return new EncryptedJsonStore({ path: join(this.root, `wechat-official-feedback-${binding}.enc.json`),
      vault: this.vault, schema: stateSchema, defaultValue: () => ({ rules: [], receipts: [] }) });
  }

  async topics(binding: string): Promise<string[]> {
    await this.#queue;
    return (await this.#store(binding).load()).rules.map(rule => rule.topic);
  }

  async command(input: { binding: string; eventId: string; text: string }, host: FeedbackHost): Promise<string | null> {
    const text = input.text.normalize('NFKC').trim();
    const match = less.exec(text);
    if (!match && !undo.test(text)) return null;
    hash.parse(input.eventId);
    const update = async (): Promise<string | null> => {
      await host.assertCurrent();
      const store = this.#store(input.binding);
      const state = await store.load();
      const receipt = state.receipts.find(item => item.eventId === input.eventId);
      if (receipt) { await host.assertCurrent(); return receipt.reply; }
      let reply: string;
      if (match) {
        const entry = await host.expand(Number(match[1]));
        if (!entry?.url) {
          reply = '最近一份已确认送达的公众号简报里找不到这个编号。请核对编号，我还没有调整选文。';
        } else {
          const explicit = match[2]?.trim();
          const term = explicit === undefined ? chooseTopic(entry.title, entry.summary, await host.keywords()) : explicit;
          if (!term || !topic.safeParse(term).success || !/\p{L}/u.test(term) || !briefTitleMatches(entry.title, term)) {
            reply = `请从第 ${match[1]} 条的标题里选一个具体词，用“第 ${match[1]} 条少看「标题词」”告诉我。`;
          } else if (state.rules.some(rule => normalize(rule.topic) === normalize(term))) {
            reply = `标题含「${term}」的文章已经会排在后面。`;
          } else if (state.rules.length === 64) {
            reply = '少看词已满。回复「撤销少看」可以移除最近一项。';
          } else {
            state.rules.push({ topic: term, addedAt: this.now() });
            reply = `收到《${entry.title}》的反馈。以后选公众号简报时，标题含「${term}」的文章会排在后面。回复「撤销少看」可恢复。`;
          }
        }
      } else {
        const last = state.rules.at(-1);
        // An unqualified undo belongs to ordinary conversation outside this short follow-up window.
        if (text === '撤销' && (!last || this.now() - last.addedAt > 10 * 60_000)) return null;
        if (last) state.rules.pop();
        reply = last ? `已撤销「${last.topic}」的少看设置。` : '目前没有可以撤销的简报少看设置。';
      }
      state.receipts.push({ eventId: input.eventId, reply });
      state.receipts = state.receipts.slice(-1024);
      await host.assertCurrent();
      await store.save(state);
      await host.assertCurrent();
      return reply;
    };
    const pending = this.#queue.then(update);
    this.#queue = pending.catch(() => undefined);
    return pending;
  }
}
