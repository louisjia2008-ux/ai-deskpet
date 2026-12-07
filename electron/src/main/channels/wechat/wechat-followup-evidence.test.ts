import { expect, it } from 'vitest';
import { classifyWeChatFollowup, followupDueAt, wechatFollowupEvidenceReadSchema, type WeChatFollowupEvidenceRow } from './wechat-followup-evidence';

const id = (number: number) => number.toString(16).padStart(64, '0');
const mention = (number: number, at: number, text: string, author = 100): WeChatFollowupEvidenceRow =>
  ({ id: id(number), at, text, role: 'member', author: id(author), mentionsOwner: true });
const reply = (number: number, at: number, text: string, quote?: number): WeChatFollowupEvidenceRow =>
  ({ id: id(number), at, text, role: 'owner', ...(quote === undefined ? {} : { quoteId: id(quote) }) });

it('rejects guesses from display names or synthetic member quote fields', () => {
  const source = { rows: [mention(1, 100, '@示例主人 周五能来吗？')], truncated: false };
  expect(wechatFollowupEvidenceReadSchema.safeParse(source).success).toBe(true);
  expect(wechatFollowupEvidenceReadSchema.safeParse({ ...source, rows: [{ ...source.rows[0], mentionsOwner: false }] }).success).toBe(false);
  expect(wechatFollowupEvidenceReadSchema.safeParse({ ...source, rows: [{ ...source.rows[0], quoteId: id(2) }] }).success).toBe(false);
});

it('merges an exact repeated request by the same sender and closes it on a reply to either source', () => {
  const rows = [mention(1, 100, '@甲 周五能来吗？'), mention(2, 101, '@甲 再问一下，周五能来吗？'),
    mention(3, 101, '@甲 周五能来吗？', 101), reply(4, 102, '周五可以。', 2)];
  expect(classifyWeChatFollowup(rows)).toEqual([
    { id: id(1), at: 100, summary: '周五能来吗？', detail: '@甲 周五能来吗？', answered: true, latestReply: { at: 102, count: 1 }, aliases: [id(1), id(2)] },
    { id: id(3), at: 101, summary: '周五能来吗？', detail: '@甲 周五能来吗？', answered: false, aliases: [id(3)] },
  ]);
});

it('only accepts an unquoted reply with an unambiguous explicit answer and shared task', () => {
  const request = mention(1, 100, '@甲 周五下午能来吗？');
  for (const text of ['我去买菜了', '周五下午可以去超市', '周五上午可以', '周五下午可以吗？', '可以']) {
    expect(classifyWeChatFollowup([request, reply(2, 101, text)])[0]?.answered, text).toBe(false);
  }
  expect(classifyWeChatFollowup([request, reply(2, 101, '星期五下午我可以。')])[0]?.answered).toBe(true);
  expect(classifyWeChatFollowup([request, reply(2, 101, '星期五下午我可以。', 90)])[0]?.answered).toBe(false);
  const ambiguous = [request, mention(3, 100, '周五晚餐要一起参加吗？'), reply(2, 101, '周五我可以。')];
  expect(classifyWeChatFollowup(ambiguous).every(row => !row.answered)).toBe(true);
  const task = mention(1, 100, '@甲 请把选手名单发给我。');
  expect(classifyWeChatFollowup([task, reply(2, 101, '选手名单我已经发了。')])[0]?.answered).toBe(true);
  expect(classifyWeChatFollowup([task, reply(2, 101, '另一份选手名单我已经发了。')])[0]?.answered).toBe(false);
  expect(classifyWeChatFollowup([task, reply(2, 101, '@示例乙 记得把选手名单发给我。')])[0]?.answered).toBe(false);
});

it('keeps only explicit deadline text and bounds the persisted source excerpt', () => {
  expect(classifyWeChatFollowup([mention(1, 100, '周五能来吗？')])[0]?.dueText).toBeUndefined();
  expect(classifyWeChatFollowup([mention(1, 100, '@甲 周四下午6点前确认一下')])[0]?.dueText).toBe('周四下午6点前');
  expect(classifyWeChatFollowup([mention(1, 100, '请把表格给我，截止时间为明天中午12点')])[0]?.dueText).toBe('截止时间为明天中午12点');
  expect(classifyWeChatFollowup([mention(1, 100, '我今天下午3点前下课，到时候能见你吗？')])[0]?.dueText).toBeUndefined();
  const [long] = classifyWeChatFollowup([mention(1, 100, '周五再见🪴'.repeat(75))]);
  expect(long?.detail.length).toBeLessThanOrEqual(240);
  expect(long?.summary.length).toBeLessThanOrEqual(96);
  expect(long?.detail).not.toMatch(/[\uD800-\uDBFF]$/u);
});

it('keeps an evidenced promise open through acknowledgements and closes it on actual submission', () => {
  const task = mention(1, 100, '@甲 请提交报告。');
  const accepted = [task, reply(2, 101, '收到，我明天下午三点交报告。')];
  expect(classifyWeChatFollowup(accepted)[0]).toMatchObject({ answered: true, promised: true, dueText: '明天下午三点', dueSourceAt: 101 });
  for (const text of ['我已经看到了', '还没交', '已经交了吗？']) {
    expect(classifyWeChatFollowup([...accepted, reply(3, 102, text, 1)])[0]?.promised).toBe(true);
  }
  expect(classifyWeChatFollowup([...accepted, reply(3, 102, '报告今天已经提交了。')])[0]?.promised).toBeUndefined();
  expect(classifyWeChatFollowup([task, reply(2, 101, '如果明天有空我就交。', 1)])[0]?.promised).toBeUndefined();
});

it('distinguishes a progress update from fulfillment of the original request', () => {
  const accepted = [mention(1, 100, '@甲 请提交报告。'), reply(2, 101, '收到，我明天下午三点交。', 1)];
  for (const progress of ['报告已完成80%。', '完成了一半。', '已提交三分之一。', '报告已完成初稿，尚未提交。',
    '报告已经完成。', '发票已经提交。', '报告已提交了吗？']) {
    expect(classifyWeChatFollowup([...accepted, reply(3, 102, progress, 1)])[0], progress)
      .toMatchObject({ answered: true, promised: true, dueSourceAt: 101 });
  }
  expect(classifyWeChatFollowup([...accepted, reply(3, 102, '报告已提交。', 1)])[0]?.promised).toBeUndefined();
  const writing = [mention(1, 100, '@甲 请完成报告。'), reply(2, 101, '我明天完成。', 1)];
  expect(classifyWeChatFollowup([...writing, reply(3, 102, '报告已完成八成。', 1)])[0]?.promised).toBe(true);
  expect(classifyWeChatFollowup([...writing, reply(3, 102, '报告已完成。', 1)])[0]?.promised).toBeUndefined();
  const homework = [mention(1, 100, '@甲 请提交作业。'), reply(2, 101, '我明天交。', 1)];
  for (const done of ['已提交作业。', '作业已提交。', '我已经把作业提交了。']) {
    expect(classifyWeChatFollowup([...homework, reply(3, 102, done, 1)])[0]?.promised, done).toBeUndefined();
  }
});

it.each([
  ['请把报告交给我。', '我明天交。', ['报告已完成。', '报告已写完。', '报告已交给老师。'], '报告已交给你。'],
  ['麻烦交一下报告。', '我明天交报告。', ['报告已改好。', '报告已完成。'], '报告已提交。'],
  ['请写一下报告。', '我明天写。', ['资料已写好。', '报告已写了一半。'], '报告写好了。'],
  ['请修改报告。', '我明天改。', ['报告已写好。', '报告已发送。'], '报告已改好。'],
  ['请把报告写好后发给我。', '我明天发。', ['报告已写好。', '报告已上传。'], '报告已发给你。'],
  ['请上传报告。', '我明天上传。', ['报告已发给你。', '报告已写好。'], '报告已上传。'],
  ['请完成报告。', '我明天提交。', ['报告已完成。'], '报告已提交。'],
] as const)('requires the requested work before closing: %s', (request, promise, incomplete, done) => {
  const accepted = [mention(1, 100, `@甲 ${request}`), reply(2, 101, promise, 1)];
  expect(classifyWeChatFollowup(accepted)[0]).toMatchObject({ answered: true, promised: true });
  for (const text of incomplete) {
    expect(classifyWeChatFollowup([...accepted, reply(3, 102, text, 1)])[0]?.promised, text).toBe(true);
  }
  // Explicit owner quote and unambiguous subject-matched owner message.
  for (const quote of [1, undefined]) {
    const [closed] = classifyWeChatFollowup([...accepted, reply(3, 102, done, quote)]);
    expect(closed).toMatchObject({ answered: true, latestReply: { at: 102, count: 1 } });
    expect(closed?.promised).toBeUndefined();
  }
});

it('resolves local deadlines from the source date across midnight and leaves day-only or nonexistent times unspecified', () => {
  const instant = Date.parse('2026-12-04T16:30:00Z'); // Saturday in Shanghai, Friday in California.
  expect(followupDueAt('明天下午三点零五分', instant, 'Asia/Shanghai')).toBe('2026-12-06T07:05:00.000Z');
  expect(followupDueAt('明天下午三点', instant, 'America/Los_Angeles')).toBe('2026-12-05T23:00:00.000Z');
  expect(followupDueAt('下周一上午九点半', instant, 'Asia/Shanghai')).toBe('2026-12-07T01:30:00.000Z');
  expect(followupDueAt('明天', instant, 'Asia/Shanghai')).toBeNull();
  expect(followupDueAt('2026-03-08 02:30', instant, 'America/New_York')).toBeNull();
});

it('keeps the first source ID through changes within an open promise and starts anew only after fulfillment', () => {
  const rows = [mention(1, 100, '@甲 请提交报告。'), reply(2, 101, '我明天下午三点交。', 1),
    reply(3, 102, '我明天下午四点交。', 1), reply(4, 103, '完成了80%。', 1)];
  expect(classifyWeChatFollowup(rows)[0]).toMatchObject({ promiseStart: { id: id(2), at: 101 }, dueSourceAt: 102 });
  const [again] = classifyWeChatFollowup([...rows, reply(5, 104, '报告已提交。', 1), reply(6, 104, '我会提交报告。', 1)]);
  expect(again).toMatchObject({ promiseStart: { id: id(6), at: 104, count: 2 }, promised: true });
  expect(again?.dueText).toBeUndefined();
});
