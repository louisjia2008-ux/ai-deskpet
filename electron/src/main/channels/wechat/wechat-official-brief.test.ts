// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultWeChatOfficialBriefSettings } from '../../../shared/wechat-digests';
import type { WeChatDigestContext } from './wechat-digest-scheduler';
import { generateWeChatOfficialBrief } from './wechat-official-brief';
import { WeChatDigestScheduler } from './wechat-digest-scheduler';
import { WeChatBriefFeedback } from './wechat-brief-feedback';
import type { WeChatOfficialArticle, WeChatOfficialBriefHost } from './wechat-official-brief';

const dueAt = Date.parse('2026-11-16T08:30:00+08:00');
const href = (index: number) => `https://mp.weixin.qq.com/s/?__biz=Fixture&mid=${index}&idx=1&sn=TestToken`;
const article = (index: number, title: string, at = dueAt - index * 1000): WeChatOfficialArticle =>
  ({ title, account: '合成订阅号', url: href(index), at });
const digest = (item: WeChatOfficialArticle) => ({
  title: item.title, summary: '这是合成的两句话。简要描述文章。', detail: '合成订阅号与简要描述。', url: item.url,
});

function fixture(articles: WeChatOfficialArticle[], truncated = false) {
  const context = {
    binding: 'a'.repeat(64), dueAt, now: dueAt, signal: new AbortController().signal,
    assertCurrent: vi.fn<WeChatDigestContext['assertCurrent']>(async () => undefined),
  };
  const host = {
    settings: { ...defaultWeChatOfficialBriefSettings(), enabled: true, keywords: ['城市'] },
    read: vi.fn<WeChatOfficialBriefHost['read']>(async () => ({ articles, truncated })),
    summarize: vi.fn<WeChatOfficialBriefHost['summarize']>(async item => digest(item)),
    memoryHints: vi.fn(() => ['偏好：海洋、海岸']),
    seenUrls: [href(7) + '&scene=old'],
  };
  return { context, host };
}

it('ranks explicit interests before private hints, deduplicates known aliases and selects five', async () => {
  const f = fixture([
    article(1, '近期快讯'), article(2, '海洋观察'), article(3, '城市设计'),
    { ...article(3, '旧版城市标题', dueAt - 600_000), url: href(3) + '&chksm=OldAlias' },
    article(4, '街道记录'), article(5, '本周摘要'), article(6, '近期简讯'),
    article(7, '以前读过的城市设计'), article(8, '城市建设预告', dueAt + 1000),
    article(9, '城市建设旧文', dueAt - 2 * 86_400_000),
  ], true);
  const result = await generateWeChatOfficialBrief(f.host, f.context);
  expect(result.entries.map(item => item.title)).toEqual(['城市设计', '海洋观察', '近期快讯', '街道记录', '本周摘要']);
  expect(f.host.summarize.mock.calls.map(([item]) => item.url)).toEqual([3, 2, 1, 4, 5].map(href));
  expect(f.host.summarize.mock.calls.every(([item]) => Object.keys(item).sort().join() === 'account,at,title,url')).toBe(true);
  const message = result.messages.join(' ');
  expect(message).toContain('1. 城市设计');
  expect(message).toContain('5. 本周摘要');
  expect(message).toContain('只整理了本机可见的一部分推送。');
  expect(message).toContain('「收藏 1」「展开 1」');
  expect(result.messages.every(item => item.length <= 460 && !item.includes('\n'))).toBe(true);
  expect(result.issue).toBeUndefined();
});

it('keeps usable summaries and reports safe codes when sources cannot be read or summarized', async () => {
  const f = fixture([article(1, '城市设计'), article(2, '次篇文章'), article(3, '可读的文章'),
    { ...article(4, '外部链接'), url: 'https://example.test/a' }]);
  f.host.summarize.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('private fixture detail'));
  const result = await generateWeChatOfficialBrief(f.host, f.context);
  expect(result.entries).toEqual([digest(article(3, '可读的文章'))]);
  expect(result.messages.join(' ')).toContain('1. 可读的文章');
  expect(result).toMatchObject({ issue: 'read', failures: 3 });
  expect(JSON.stringify(result)).not.toContain('private fixture detail');
});

it('stops before summarization when the read authorization changes', async () => {
  const f = fixture([article(1, '城市设计')]);
  f.context.assertCurrent.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'));
  await expect(generateWeChatOfficialBrief(f.host, f.context)).rejects.toThrow('revoked');
  expect(f.host.read).toHaveBeenCalledOnce();
  expect(f.host.summarize).not.toHaveBeenCalled();
});

it('does not read or summarize when the briefing is disabled', async () => {
  const f = fixture([article(1, '城市设计')]);
  f.host.settings.enabled = false;
  await expect(generateWeChatOfficialBrief(f.host, f.context)).resolves.toEqual({ entries: [], messages: [] });
  expect(f.host.read).not.toHaveBeenCalled();
  expect(f.host.summarize).not.toHaveBeenCalled();
});

it('applies feedback on the numbered delivered brief, persists across restart, and restores the next ranking on undo', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wechat-brief-feedback-'));
  try {
    const vault = { getVaultKey: async () => Buffer.alloc(32, 19) };
    const owner = 'a'.repeat(64), other = 'b'.repeat(64);
    let now = dueAt - 60_000;
    const reports = fixture([article(1, '城市设计'), article(2, '高尔夫球场周末开放')]);
    let feedback = new WeChatBriefFeedback(root, vault, () => now);
    const scheduler = new WeChatDigestScheduler(join(root, 'official.enc.json'), vault, {
      now: () => now, spec: async () => ({ revision: 'fixture', time: '08:30', timezone: 'Asia/Shanghai' }),
      feature: 'wechat-official-brief', ownerBinding: async () => owner, available: () => true, quiet: () => false,
      generate: context => generateWeChatOfficialBrief(reports.host, context), deliverOwner: async () => 'sent',
    });
    await scheduler.tick();
    now = dueAt;
    await scheduler.tick();
    const host = { expand: (index: number) => scheduler.expand(owner, index),
      keywords: async () => reports.host.settings.keywords, assertCurrent: async () => undefined };
    const command = (text: string, id: number) =>
      feedback.command({ text, eventId: id.toString(16).padStart(64, '0'), binding: owner }, host);
    expect(await command('第 99 条这类少给我', 1)).toContain('找不到这个编号');
    expect(await command('第2条少看「别的主题」', 2)).toContain('标题里选');
    const reply = await command('第 ２ 条这类少给我', 3);
    expect(reply).toContain('标题含「高尔夫」');
    feedback = new WeChatBriefFeedback(root, vault, () => now);
    expect(await feedback.topics(owner)).toEqual(['高尔夫']);
    expect(await feedback.topics(other)).toEqual([]);
    const lower = fixture([article(10, '高尔夫挥杆技巧'), article(11, '烘焙笔记')]);
    lower.host.settings.limit = 1;
    const next = async () => generateWeChatOfficialBrief({ ...lower.host, lessTopics: await feedback.topics(owner) }, lower.context);
    expect((await next()).entries[0]?.title).toBe('烘焙笔记');
    expect(lower.host.summarize.mock.calls[0]?.[0]).toEqual(article(11, '烘焙笔记'));
    const undo = await command('撤销', 4);
    expect(undo).toContain('已撤销「高尔夫」');
    expect(await command('第 ２ 条这类少给我', 3)).toBe(reply);
    expect(await command('撤销', 4)).toBe(undo);
    expect((await next()).entries[0]?.title).toBe('高尔夫挥杆技巧');
    expect(await command('撤销', 5)).toBeNull();
    for (const name of await readdir(root)) expect(await readFile(join(root, name), 'utf8')).not.toContain('高尔夫');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('serializes owner feedback, avoids ambiguous numbering, and bounds an English title term at word edges', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wechat-brief-undo-'));
  try {
    let now = dueAt;
    const feedback = new WeChatBriefFeedback(root, { getVaultKey: async () => Buffer.alloc(32, 21) }, () => now);
    const owner = 'a'.repeat(64);
    const host = { expand: async (index: number) => index === 1 ? digest(article(1, 'AI 专栏')) : null,
      keywords: async () => ['AI'], assertCurrent: vi.fn(async () => undefined) };
    const call = (text: string, id: number) => feedback.command({ text, eventId: id.toString().padStart(64, '0'), binding: owner }, host);
    expect(await call('收藏 1', 1)).toBeNull();
    expect(await call('第2条这类少给我', 2)).toContain('找不到');
    await Promise.all([call('第1条这类少给我', 3), call('第1条少看「AI」', 4)]);
    expect(await feedback.topics(owner)).toEqual(['AI']);
    const f = fixture([article(1, 'AI bulletin'), article(2, 'Train timetable')]);
    const generated = await generateWeChatOfficialBrief({ ...f.host, lessTopics: await feedback.topics(owner) }, f.context);
    expect(generated.entries.map(entry => entry.title)).toEqual(['Train timetable', 'AI bulletin']);
    now += 86_400_000;
    expect(await call('撤销', 5)).toBeNull();
    host.assertCurrent.mockRejectedValueOnce(Error('authority changed'));
    await expect(call('撤销少看', 6)).rejects.toThrow('authority changed');
    expect(await feedback.topics(owner)).toEqual(['AI']);
    expect(await call('撤销少看', 7)).toContain('已撤销');
  } finally { await rm(root, { recursive: true, force: true }); }
});
