import type { ChatMessage } from '../../shared';
import type { PersistentState } from './schemas';
import { isExcludedFromMemory } from './context-provenance';
import { createHistoryLookupResolver, historyLookupReference } from './chat-history-lineage';
import { supersededChat } from './companion-recent-state';

const HOUR = 3_600_000;
const TOPIC_LIMIT = 8;
// A short first-person statement with a future commitment addressed to the companion.
const promiseEnding = /(?:回来|回头|到时(?:候)?|之后|以后|稍后|晚点|过后|改天|下次|完了?以后|结束后|打完|比完|忙完|完了)(?:我)?(?:再)?(?:(?:跟|和|给)你(?:讲|说|聊|分享)(?:讲|说|聊|一讲|一说)?(?:结果|经过|这件事|这场比赛|细节)?(?:听)?|告诉你(?:结果|经过|细节)?|(?:讲|说)给你听)[吧啊呀啦哈哦]?[。！!.]?$/u;
const englishPromise = /^(.{2,65}?)[,.!]?\s+I(?:’|')ll tell you (?:about it|how it (?:went|goes)) (?:later|afterwards|when I get back)[.!]?$/iu;
const unsuitable = /[\r\n`"“”「」《》？?：:]|举例|例子|假如|假设|譬如|比方|如果|(?:他|她|别人|朋友|同事)(?:说|答应)|(?:不想|不打算|不会|别|不要|不用|可能|也许).*(?:跟你|和你|给你|告诉你)|https?:|\b(?:if|maybe|example)\b/iu;

function topicIn(text: string): string | null {
  const value = text.trim();
  if (!value || value.length > 135 || unsuitable.test(value)) return null;
  const english = value.match(englishPromise);
  if (english) return english[1]!.trim();
  const ending = promiseEnding.exec(value);
  if (!ending) return null;
  const topic = value.slice(0, ending.index).replace(/[，,、。！!\s]+$/gu, '').trim();
  if (topic.length < 2 || topic.length > 56 || /^(?:这件事|这个|那个|这事|我|行了?|好的?|嗯嗯?)$/u.test(topic)
    || /(?:意思是|这句话|的原话|说的是|说过|可能|据说|^(?:他|她|他们|她们|别人|朋友|同事)(?:们|说|要|去|明天|周)|他表示|她表示)/u.test(topic) || /我不|不去|别再/u.test(topic)) return null;
  return topic;
}

const words = new Intl.Segmenter('zh', { granularity: 'word' });
const filler = /^(?:今天|昨天|明天|后天|周末|下周|周[一二三四五六日天]|这次|这场|回来|回头|刚才|打完|已经|后来|结果|最后|准备|打算|参加|那个|感觉|the|this|that|when|about|will|today|tomorrow)$/iu;

function topicWords(text: string): Set<string> {
  const terms = new Set<string>();
  for (const part of words.segment(text.toLowerCase())) {
    if (part.isWordLike && part.segment.length >= 2 && !filler.test(part.segment)) terms.add(part.segment);
  }
  if (/高尔夫|打(?:完)?球|推杆|\d+\s*杆|\bgolf\b/iu.test(text)) terms.add('打球');
  return terms;
}

const closed = /取消|不去了|没去成|不打了|别(?:再)?问|不用(?:再)?问|不想(?:说|讲|聊)|不聊了|说过了|讲过了|聊过了|讲完了|告诉过你|算了|never mind|don.t ask|already told you|cancelled/iu;
const outcome = /打[得出]|完成|做完|考完|讲完|办完|拍完|拿到|签了|录取|淘汰|获奖|没过|不太理想|还(?:不错|行)|挺好|成绩|第[一二三四五六七八九十\d]+名|\d+\s*杆|赢|输|通过|落选|结果(?:是|出来)|结束|搞定|顺利|\b(?:went|finished|won|lost|scored|passed|failed)\b/iu;
const genericClosure = /^(?:(?:这件事|这事|那件事|上次那件事|那个约定)[，, ]?)?(?:(?:我)?(?:已(?:经)?|之前|刚才)?(?:跟你|和你|给你)?(?:说|讲|聊)过了|(?:我)?已经告诉过你了?|(?:你)?(?:别|不用)(?:再)?问(?:了|我了)?|不想(?:聊|讲|说)了?|不聊了|取消了|算了|never mind|don.t ask(?: again)?|I already told you)[吧啦哈。！!. ]*$/iu;

function dueAt(topic: string, createdAt: string): number | null {
  const start = new Date(createdAt);
  // Uncertain distant dates stay in ordinary chat until the owner brings them up.
  if (/下个月|下月|明年|寒假|暑假|过年|下学期|\d+月\d+|下下周|下周末|next month/iu.test(topic)) return null;
  let days: number | undefined;
  if (/后天/u.test(topic)) days = 2;
  else if (/明天|明早|明晚|tomorrow/iu.test(topic)) days = 1;
  else {
    const weekday = /(?:下(?:个)?|这(?:个)?|本)?(?:周|星期|礼拜)([一二三四五六日天末])/u.exec(topic);
    if (weekday) {
      const day = '日一二三四五六'.indexOf(weekday[1]!.replace(/[天末]/u, '日'));
      const today = (start.getDay() + 6) % 7, target = (day + 6) % 7;
      days = weekday[0].startsWith('下') ? 7 + target - today : (target - today + 7) % 7;
    } else if (/下(?:个)?(?:周|星期)|\d+\s*(?:日|号|天后)|next week/iu.test(topic)) return null;
  }
  if (days === undefined) return start.getTime() + 4 * HOUR;
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  end.setHours(18, 0, 0, 0);
  return Math.max(start.getTime() + 4 * HOUR, end.getTime());
}

// Mid-run additions inherit the original turn's verified origin without changing their sharing metadata.
function ownerSource(state: PersistentState, message: ChatMessage): ChatMessage['companionSource'] {
  if (!message.followupToMessageId || message.companionSource) return message.companionSource;
  const assistantIndex = state.chatMessages.findIndex(item => item.id === message.followupToMessageId && item.role === 'assistant' && item.sessionId === message.sessionId);
  for (let i = assistantIndex - 1; i >= 0; i--) {
    const original = state.chatMessages[i]!;
    if (original.sessionId !== message.sessionId || original.followupToMessageId === message.followupToMessageId) continue;
    return original.role === 'user' ? original.companionSource : undefined;
  }
  return undefined;
}

const canReadOwnerInput = (state: PersistentState, message: ChatMessage): boolean => {
  const source = ownerSource(state, message);
  const session = state.chatSessions.find(item => item.id === message.sessionId);
  return !!session && !session.analysisSource && !session.wechatTranscript && !session.archivedAt && !session.deletedAt
    && (session.companionScope === 'owner' || (source === 'telegram' && session.companionScope !== 'group'))
    && message.role === 'user' && message.status === 'complete' && !!source && !message.automationTriggerId
    && !isExcludedFromMemory(message) && message.contextTrace?.lineage === 'complete';
};

/** Called at the commit of a new, verified owner message. Only encrypted source references persist. */
export function noteUnfinishedTopic(state: PersistentState, message: ChatMessage): void {
  if (!canReadOwnerInput(state, message)) return;
  const topic = topicIn(message.content);
  if (!state.unfinishedTopics?.length && !topic) return;
  const now = Date.parse(message.createdAt);
  const incoming = topicWords(topic ?? message.content);
  const active = (state.unfinishedTopics ?? []).filter(ref => Date.parse(ref.expiresAt) > now);
  const stopSingle = active.length === 1 && genericClosure.test(message.content.trim());
  const reports = !unsuitable.test(message.content) && outcome.test(message.content);
  const cancelled = !unsuitable.test(message.content) && closed.test(message.content);
  const next = active.filter(ref => {
    if (stopSingle) return false;
    const previous = state.chatMessages.find(item => item.id === ref.messageId);
    if (!previous || !canReadOwnerInput(state, previous)) return false;
    const oldTopic = topicIn(previous.content);
    if (!oldTopic) return false;
    const related = [...topicWords(oldTopic)].some(word => incoming.has(word));
    if (topic !== null) return oldTopic !== topic;
    // A result from an earlier day need not be the future event the owner promised to describe.
    const eventDay = new Date(ref.dueAt);
    eventDay.setHours(0, 0, 0, 0);
    return !(related && (cancelled || (reports && now >= eventDay.getTime())));
  });
  // Telegram has separate memory-sharing preferences. It may close a topic locally; it never opens one here.
  const due = topic && ownerSource(state, message) !== 'telegram' && state.autoMemory.enabled ? dueAt(topic, message.createdAt) : null;
  if (due !== null) next.push({ ...historyLookupReference(message), dueAt: new Date(due).toISOString(),
    expiresAt: new Date(due + 7 * 24 * HOUR).toISOString() });
  if (next.length) state.unfinishedTopics = next.slice(-TOPIC_LIMIT); else delete state.unfinishedTopics;
}

export const isConversationOpening = (text: string): boolean =>
  /^(?:[\p{Script=Han}]{1,8}[，,！!]\s*)?(?:我回来(?:了|啦|咯)?|回来了|有空聊(?:聊|一会儿)?|聊聊天|聊会儿|来聊聊|好久不见|晚上好|你好(?:呀|啊)?|嗨|hi|hello|I(?:’|')m back)[～~！!。. ]*$/iu.test(text.trim());

/** Claim at most one on an owner-initiated desktop greeting. The card is local presentation only. */
export function claimUnfinishedTopic(state: PersistentState, sessionId: string, greetingId: string, now: number, suppressed: ReadonlySet<string>): string | null {
  if (!state.unfinishedTopics?.length || !state.autoMemory.enabled || state.focus?.status === 'running') return null;
  const greeting = state.chatMessages.find(item => item.id === greetingId);
  if (!greeting || greeting.sessionId !== sessionId || greeting.companionSource !== 'desktop'
    || !canReadOwnerInput(state, greeting) || !isConversationOpening(greeting.content)) return null;
  if (state.chatMessages.filter(item => item.sessionId === sessionId && item.role === 'user').at(-1)?.id !== greetingId) return null;
  const superseded = supersededChat(state);
  const lookup = createHistoryLookupResolver({ state, sessionId, destination: 'local', suppressed, messageAllowed: item =>
    !superseded.has(item.id) && !state.chatSessions.find(session => session.id === item.sessionId)?.archivedAt });
  for (const ref of [...state.unfinishedTopics].reverse()) {
    if (Date.parse(ref.dueAt) > now || Date.parse(ref.expiresAt) <= now) continue;
    const source = state.chatMessages.find(item => item.id === ref.messageId);
    if (!source || !canReadOwnerInput(state, source) || !lookup(ref)) continue;
    const label = topicIn(source.content);
    if (!label) continue;
    state.unfinishedTopics = state.unfinishedTopics.filter(item => item.messageId !== ref.messageId);
    if (!state.unfinishedTopics.length) delete state.unfinishedTopics;
    return label;
  }
  return null;
}
