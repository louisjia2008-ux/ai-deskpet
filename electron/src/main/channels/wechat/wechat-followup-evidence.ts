import { z } from 'zod';
import { localParts, resolveCalendarWallTime } from '../../domain/calendar-rules';
import { timerNumber } from '../../domain/direct-tool-command';

const opaqueId = z.string().regex(/^[0-9a-f]{64}$/u);
const common = { id: opaqueId, at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  text: z.string().min(1).max(320).refine(value => value === printable(value) && value.length > 0) };
const member = z.strictObject({ ...common, role: z.literal('member'), author: opaqueId, mentionsOwner: z.literal(true) });
const owner = z.strictObject({ ...common, role: z.literal('owner'), quoteId: opaqueId.optional() });
const evidenceRow = z.discriminatedUnion('role', [member, owner]);
export const wechatFollowupEvidenceReadSchema = z.strictObject({ rows: z.array(evidenceRow).max(256), truncated: z.boolean() });
export type WeChatFollowupEvidenceRow = z.infer<typeof evidenceRow>;

export interface WeChatFollowupClassification {
  id: string;
  at: number;
  summary: string;
  detail: string;
  dueText?: string;
  /** When the time comes from the owner's reply instead of the original @. */
  dueSourceAt?: number;
  answered: boolean;
  /** Owner evidence for the current state. Multiple transitions can share a source second. */
  latestReply?: { at: number; count: number };
  promised?: true;
  /** First owner message in the current uninterrupted promise, not its latest progress or deadline. */
  promiseStart?: { id: string; at: number; count: number };
  aliases: string[];
}

const day = '(?:\\d{4}[-年]\\d{1,2}[-月]\\d{1,2}日?|\\d{1,2}月\\d{1,2}[日号]|(?:(?:本|这|下)周|周)[一二三四五六日]|今[天早晚]|明[天早晚]|后天)';
const period = '(?:早上|上午|中午|下午|傍晚|晚上|夜里)';
const numeral = '[\\d零一二两三四五六七八九十]{1,3}';
const clock = `(?:${numeral}[点时](?:半|${numeral}分?)?|[0-2]?\\d:[0-5]\\d)`;
const time = `(?:${day}(?:${period})?(?:${clock})?|${period}?${clock})`;
const defer = /^(?:(?:再)?问一下|再提醒一下|再确认一下|提醒一下|再问一遍|打扰一下)[：:，,、\s]*/u;
const activeQuestion = /[?？]|(?:是否|到底|能不能|可不可以|行不行|好不好|有没有|吗|么|嘛|呢)[。！!]*$/u;
const otherTask = /(?:另一个|另一份|另外一份|另外一件|换个话题|说件别的|顺便问)/u;
const directive = /(?:请你|请把|请发|你记得|记得把|麻烦你|别忘了|你务必)/u;
const attendanceRequest = /能来|可以来|能到|方便来|参加|到场|出席|能去|来不来|去不去|去吗|来吗/u;
const attendanceAnswer = /^(?:我|我们|这边)?(?:可以|行|能来|能到|没问题|可以来|可以去|参加|到场|会来|会去|会参加|会到场|来不了|去不了|到不了|不行|没空|不能参加|不能来|不能去|不参加)(?:的|啦|了|哈|哦)?$/u;
const artifacts = /报名表|登记表|签到表|选手名单|出场名单|名单|赛程|时间表|照片|发票|报价|合同|稿件|文档|表格|材料|资料|报告|文件|链接|地址|成绩单/gu;
const taskVerbs = [
  { request: /发|给|上传|转给|传给|分享/u, answer: /(?:已|已经|刚|会|可以)(?:经)?(?:发|上传|转发|分享)|发了|传了|发给[^，。？！!?]{1,15}了|发不了/u },
  { request: /交|提交|上交|递交/u, answer: /(?:已|已经|刚|会|可以)(?:经)?(?:交|提交|递交)|(?:交|提交)了|交不了/u },
  { request: /确认|查|核对/u, answer: /(?:已|已经|刚|会|可以)(?:经)?(?:确认|查|核对)|确认了|核对过|确认不了/u },
  { request: /改|更新|补/u, answer: /(?:已|已经|刚|会|可以)(?:经)?(?:改|更新|补)|改好了|已修改|改不了/u },
];

function printable(value: string): string {
  return value.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
}

function bounded(value: string, limit: number): string {
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
}

function explicitDeadline(value: string): string | undefined {
  const normalized = normalizeTime(value);
  const prefixed = new RegExp(`(?:截止(?:时间)?(?:为|到|于|是|:)?|最晚(?:在)?|最后期限(?:为|是|:)?)${time}`, 'u').exec(normalized)?.[0];
  const before = new RegExp(`${time}(?:之前|以前|前)(?=(?:请|能|可以|务必|把|要|记得)*(?:回|回复|答复|确认|提交|上交|交|发|给|报名|完成|办好))`, 'u').exec(normalized)?.[0];
  const result = prefixed ?? before;
  return result === undefined ? undefined : bounded(result, 60);
}

function normalizeTime(value: string): string {
  return value.normalize('NFKC').replace(/星期|礼拜/gu, '周').replace(/周天/gu, '周日').replace(/\s+/gu, '');
}

/** Anchor a stated deadline to the source message's day, never to the later scan or approval. */
export function followupDueAt(text: string | null, sourceMs: number, zone: string): string | null {
  if (!text) return null;
  const value = normalizeTime(text);
  const local = localParts(sourceMs, zone);
  const date = new Date(Date.UTC(local.year, local.month - 1, local.day));
  const explicit = /(?:(\d{4})[-年])?(\d{1,2})[-月](\d{1,2})[日号]?/u.exec(value);
  if (explicit) {
    date.setUTCFullYear(Number(explicit[1] ?? local.year), Number(explicit[2]) - 1, Number(explicit[3]));
    if (date.getUTCMonth() + 1 !== Number(explicit[2]) || date.getUTCDate() !== Number(explicit[3])) return null;
  } else {
    const weekday = /([本这下]?)周([一二三四五六日])/u.exec(value);
    const today = (date.getUTCDay() + 6) % 7;
    const diff = weekday ? '一二三四五六日'.indexOf(weekday[2]!) - today : 0;
    const days = weekday ? (weekday[1] === '下' ? diff + 7 : !weekday[1] && diff < 0 ? diff + 7 : diff)
      : value.includes('后天') ? 2 : /明[天早晚]/u.test(value) ? 1 : 0;
    date.setUTCDate(date.getUTCDate() + days);
  }
  const time = new RegExp(`(${numeral})[:点时](半|${numeral})?`, 'u').exec(explicit ? value.slice(explicit.index + explicit[0].length) : value);
  if (!time) return null; // Preserve day-only deadlines as text rather than invent an hour.
  let hour = timerNumber(time[1]!);
  if (hour > 0 && hour < 12 && (/下午|傍晚|晚/u.test(value) || /中午/u.test(value) && hour <= 3)) hour += 12;
  const minutes = time[2]?.replace(/^零/u, '');
  const minute = minutes === '半' ? 30 : minutes ? timerNumber(minutes) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) return null;
  return resolveCalendarWallTime({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour, minute }, zone);
}

function withoutMention(value: string): string {
  return value.replace(/^(?:\s*[@＠][^\s\u2005]{1,64}[\s\u2005]+)+/u, '').trim();
}

function compact(value: string): string {
  return normalizeTime(value).replace(/[\p{P}\p{Z}]+/gu, '');
}

function repeats(value: string): string {
  return compact(withoutMention(value).replace(defer, '')).replace(/能不能|可不可以|可以(?=来|到|去)/gu, '能');
}

function sharedTime(request: string, reply: string): string | undefined {
  const requested = request.match(new RegExp(time, 'gu')) ?? [];
  const provided = reply.match(new RegExp(time, 'gu')) ?? [];
  if (requested.length !== 1 || provided.length !== 1) return undefined;
  const [left] = requested;
  const [right] = provided;
  return left === undefined || right === undefined || !(left.startsWith(right) || right.startsWith(left)) ? undefined : right;
}

function clearUnquotedReply(question: Question, reply: string): boolean {
  if (activeQuestion.test(reply) || otherTask.test(reply) || directive.test(reply)) return false;
  const { request } = question;
  const asked = normalizeTime(withoutMention(request));
  const said = normalizeTime(reply);
  const date = sharedTime(asked, said);
  if (date !== undefined && attendanceRequest.test(asked) && attendanceAnswer.test(compact(said.replace(date, '')))) return true;
  const subjects = asked.match(artifacts) ?? [];
  const answeredSubjects = said.match(artifacts) ?? [];
  if (subjects.length !== 1 || answeredSubjects.length !== 1 || subjects[0] !== answeredSubjects[0]) return false;
  // When both sides say a time, an unrelated appointment cannot resolve this request.
  const hasTime = new RegExp(time, 'u');
  if (date === undefined && hasTime.test(asked) && hasTime.test(said)) return false;
  if (question.view.promised && fulfilledPromise(request, question.promise ?? '', reply)) return true;
  const promise = promisesWork(said);
  if (promise) {
    const requested = actionsIn(asked);
    if ([...actionsIn(said)].some(action => requested.has(action))) return true;
  }
  return taskVerbs.some(verb => verb.request.test(asked) && (verb.answer.test(said) || promise && verb.request.test(said)));
}

// Use the same verbs for the requested action and the owner's completion.
// A transfer is the outcome of “写好后发给我”; writing alone is a prerequisite.
const workVerbs = {
  handoff: ['交给', '交付', '移交', '递给', '送交'],
  submit: ['提交', '递交', '上交', '交上', '交'],
  upload: ['上传', '上载', '传到'],
  send: ['发送', '转发', '转给', '传给', '寄给', '发给', '分享', '发'],
  revise: ['修改', '修订', '更新', '补充', '改', '补'],
  write: ['撰写', '编写', '写', '整理'],
  finish: ['做完', '完成', '处理', '办好'],
  check: ['确认', '核对'],
} as const;
type WorkAction = keyof typeof workVerbs;
const actionOf = new Map<string, WorkAction>();
for (const action of Object.keys(workVerbs) as WorkAction[]) for (const verb of workVerbs[action]) actionOf.set(verb, action);
const workVerb = [...actionOf.keys()].sort((a, b) => b.length - a.length).join('|');
const transfers: ReadonlySet<WorkAction> = new Set(['handoff', 'submit', 'upload', 'send']);
const futureWork = new RegExp(`^(?:我这边|我)?(?:会|来|明[天早晚]|后天|今天|今晚|稍后|晚点|待会儿?|等会儿?|回头|马上|这就)[^，,。！？?!]{0,20}(?:${workVerb}|给)`, 'u');
const completion = new RegExp(`(?:我这边|我)?(?:今天|昨天|昨晚|刚才)?(?:把|将)?(?:都|全部)?(?<past>已经|已|刚刚?)?(?:把|将)?(?:全部|都)?(?<verb>${workVerb})(?:给)?(?<recipient>你|您|大家|老师)?(?<result>好|完毕|完|过)?(?<le>了)?`, 'u');

function actionsIn(text: string): Set<WorkAction> {
  const actions = new Set<WorkAction>();
  // Nouns such as 发票 and 交通 are not requests to send or hand in work.
  const plain = text.replace(artifacts, '').replace(/交通|交流|交易|交代|发现|发展|发生|发布会/gu, '');
  for (const match of plain.matchAll(new RegExp(workVerb, 'gu'))) actions.add(actionOf.get(match[0])!);
  const delivery = [...actions].filter(action => transfers.has(action));
  if (delivery.length) return new Set(delivery);
  if (actions.size > 1) actions.delete('finish');
  return actions;
}

function promisesWork(reply: string): boolean {
  return reply.split(/[，,。；;！!]/u).some(clause => {
    if (/[?？“”「」]|不|没|可能|如果|能否|已|了\s*$/u.test(clause)) return false;
    const action = clause.replace(artifacts, '').trim();
    return futureWork.test(action);
  });
}

function fulfilledPromise(request: string, promise: string, reply: string): boolean {
  const text = reply.normalize('NFKC');
  if (activeQuestion.test(text) || /[“”「」]|还没|尚未|没有|还(?:差|剩|需)|(?:没|未)(?:能|交|提交|发|上传|完成|处理|确认)|如果|可能/u.test(text)) return false;
  const original = request.normalize('NFKC').replace(/\s+/gu, '');
  const subjects = new Set(request.match(artifacts) ?? []);
  let required = actionsIn(original);
  // A general request to finish or confirm can have a more specific promise
  // (“我明天提交”). Do not close that promise merely because writing is done.
  if ([...required].every(action => action === 'check' || action === 'finish')) {
    const pledged = actionsIn(promise);
    if (pledged.size) required = pledged;
  }
  const recipient = /给(我|老师|大家)/u.exec(original)?.[1];
  const completed = new Set<WorkAction>();
  for (const part of text.split(/[，,。；;！!]/u)) {
    // Require a whole, affirmative completion clause about the requested item.
    // Removing only its known object leaves qualifiers like “80%”, “一半”,
    // “初稿” or a different deliverable intact; those are not completion.
    const clause = part.trim().replace(/\s+/gu, '').replace(artifacts, word => subjects.has(word) ? '' : word);
    if (/^(?:(?:这个|该)?任务|这件事)?(?:已(?:经)?)?(?:不用了|取消了)$/u.test(clause)) return true;
    const match = completion.exec(clause);
    const status = match?.groups;
    if (!match || !status || !(status.past || status.result || status.le)) continue;
    // A named object outside the familiar artifact vocabulary is also valid
    // (“作业已提交” / “已提交作业”), but only if it is literal in this request.
    const before = clause.slice(0, match.index).replace(/^(?:我这边|我)?(?:已(?:经)?)?(?:把|将)/u, '');
    const after = clause.slice(match.index + match[0].length);
    const object = before || after;
    if (before && after || object && (!original.includes(object) || /[%半]|分之|部分|[一二三四五六七八九]成/u.test(object))) continue;
    if (status.recipient && recipient && !(recipient === '我' ? /^(你|您)$/u.test(status.recipient) : status.recipient === recipient)) continue;
    const action = actionOf.get(status.verb!)!;
    completed.add(action);
    if (action === 'handoff') completed.add('submit');
    if ((action === 'send' || action === 'submit') && status.recipient) completed.add('handoff');
    if (action === 'write' && /^(好|完毕|完)$/u.test(status.result ?? '')) completed.add('finish');
  }
  return required.size > 0 && [...required].every(action => completed.has(action));
}

interface Question { request: string; view: WeChatFollowupClassification; promise?: string }

function noteAnswer(question: Question, { text, at, id }: WeChatFollowupEvidenceRow): void {
  const { request, view } = question;
  const firstAnswer = !view.answered;
  view.answered = true;
  const evidence = { at, count: view.latestReply?.at === at ? view.latestReply.count + 1 : 1 };
  if (promisesWork(text)) {
    if (!view.promised) {
      view.promiseStart = { id, ...evidence };
      if (view.dueSourceAt !== undefined) { delete view.dueText; delete view.dueSourceAt; }
    }
    question.promise = text;
    view.promised = true;
    if (!view.dueText || view.dueSourceAt !== undefined) {
      const times = normalizeTime(text).match(new RegExp(time, 'gu'));
      if (times?.length === 1) { view.dueText = times[0]; view.dueSourceAt = at; }
    }
  } else if (view.promised && fulfilledPromise(request, question.promise ?? '', text)) {
    delete view.promised;
    delete view.promiseStart;
  } else if (!firstAnswer) return;
  view.latestReply = evidence;
}

/** Pair only owner-authored answers with evidenced @s in this one group. */
export function classifyWeChatFollowup(rows: readonly WeChatFollowupEvidenceRow[]): WeChatFollowupClassification[] {
  const ordered = [...rows].sort((left, right) => left.at - right.at || Number(left.role === 'owner') - Number(right.role === 'owner'));
  const questions: Question[] = [];
  const byId = new Map<string, Question>();
  const byRequest = new Map<string, Question>();
  for (const row of ordered) {
    if (row.role === 'owner') {
      if (row.quoteId !== undefined) {
        const quoted = byId.get(row.quoteId);
        if (quoted && row.at >= quoted.view.at) noteAnswer(quoted, row);
        continue;
      }
      const matches = questions.filter(question => (!question.view.answered || question.view.promised) &&
        row.at > question.view.at && clearUnquotedReply(question, row.text));
      if (matches.length === 1) noteAnswer(matches[0]!, row);
      continue;
    }
    if (byId.has(row.id)) continue;
    const content = printable(row.text);
    const subject = withoutMention(content) || content;
    const requestKey = repeats(content);
    const key = requestKey.length >= 4 ? `${row.author}\0${requestKey}` : '';
    const earlier = key ? byRequest.get(key) : undefined;
    if (earlier && (!earlier.view.answered || earlier.view.promised)) {
      earlier.view.aliases.push(row.id);
      byId.set(row.id, earlier);
      continue;
    }
    const dueText = explicitDeadline(subject);
    const view: WeChatFollowupClassification = { id: row.id, at: row.at, detail: bounded(content, 240), summary: bounded(subject, 96),
      answered: false, aliases: [row.id], ...(dueText === undefined ? {} : { dueText }) };
    const question = { request: subject, view };
    questions.push(question);
    byId.set(row.id, question);
    if (key) byRequest.set(key, question);
  }
  return questions.map(({ view }) => view);
}
