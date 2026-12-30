import type { ElementFacts } from './page-script';

export type OwnerStep = 'secret' | 'commit' | 'unnamed' | 'human';

/* Anything that pays, sends, agrees, signs in, deletes or saves. The list errs towards asking: a wrongly listed word costs
 * the owner one click, a missing one could cost money. */
const COMMIT = new RegExp([
  '付款|支付|付钱|购买|买单|下单|订购|结算|结账|充值|打赏|捐|转账|汇款|提现|订阅|续费|开通|预订|预定|预约|报名|抢购|领取|兑换',
  '提交|发送|发布|发表|发帖|回复|评论|留言|分享|转发|上传|申请|确认|确定|同意|接受|授权|允许|批准|签署|签名|保存|更新|修改|应用',
  '删除|移除|清空|清除|注销|取消订单|取消预订|退订|退款|退出|登录|登陆|注册|绑定|解绑|关注|点赞|投票|加入|邀请|呼叫|拨打|完成',
  String.raw`\b(?:pay|buy|purchase|order|check\s?out|place|submit|send|post|publish|tweet|reply|comment|share|upload|apply|confirm|agree|accept|authori[sz]e|allow|approve|sign|save|update|delete|remove|clear|erase|cancel|unsubscribe|refund|subscribe|renew|donate|tip|transfer|withdraw|book|reserve|register|enrol?l|join|invite|follow|like|vote|log\s?in|log\s?out|call|install|download|finish|complete|done|ok|yes)\b`,
  String.raw`[$€£¥￥₩]\s?\d|\d\s?(?:元|块|美元|usd|eur|gbp|cny|rmb)`,
].join('|'), 'iu');
/* A link only opens a page, so “Order history” is fine. These words on a link still act on something. */
const LINK_COMMIT = /付款|支付|立即购买|下单|提交|发送|转账|同意|授权|确认|删除|注销|退订|退出登录|取消订单|\b(?:pay|buy now|place (?:an |your |my )?order|submit|send|agree|accept|confirm|delete|remove|unsubscribe|log\s?out|sign\s?out|cancel (?:order|booking|subscription)|approve|authori[sz]e)\b/iu;

/* A site asking whether a person is there gets a person, never the program. */
const HUMAN = /(?:验证|确认|证明)[^\n]{0,6}(?:真人|人类|不是机器人)|人机验证|(?:我|你|您)不是机器人|滑块验证|\b(?:not a robot|(?:verify|prove|confirm)\b[^\n]{0,20}\bhuman|human verification|captcha)\b/iu;

/** Whether this click belongs to the owner. Payments, sending, sign-ins and anything she cannot name always do. */
export function ownerStep(facts: ElementFacts): OwnerStep | null {
  if (facts.secret) return 'secret';
  if (!facts.text && HUMAN.test(facts.words)) return 'human';
  if (facts.link && !facts.linkAction && !facts.submit) return LINK_COMMIT.test(facts.words) || LINK_COMMIT.test(decode(facts.link)) ? 'commit' : null;
  if (facts.text && !facts.submit) return null;
  if (facts.submit) return facts.search && !COMMIT.test(facts.words.replace(/\bsubmit\b/giu, '')) ? null : 'commit';
  if (COMMIT.test(facts.words)) return 'commit';
  if (facts.toggle) return null;
  return facts.words.trim() ? null : 'unnamed';
}

/* Steps the owner may allow from the phone, after seeing them in a picture. Everything else in COMMIT stays on the Mac:
 * money, speaking for the owner, agreeing to terms, signing in and removing things. */
const NOD = /提交|报名|预约|预订|预定|申请|确认|确定|保存|更新|修改|应用|领取|完成|下一步|\b(?:submit|apply|confirm|save|update|reserve|book|rsvp|done|finish|next|continue)\b/iu;
const MAC_ONLY = new RegExp([
  '付|购|买|订单|下单|结算|结账|充值|打赏|捐|转账|汇款|提现|订阅|续费|开通|抢|兑换|押金|发送|发布|发表|发帖|回复|评论|留言|分享|转发|上传|同意|接受|授权|允许|批准|签|删|移除|清空|清除|注销|取消|退|登录|登陆|注册|绑定|解绑|关注|点赞|投票|加入|邀请|呼叫|拨打',
  String.raw`\b(?:pay|buy|purchase|order|check\s?out|donate|subscribe|send|post|publish|tweet|reply|comment|share|upload|agree|accept|authori[sz]e|allow|approve|sign|delete|remove|clear|erase|cancel|unsubscribe|log\s?in|log\s?out|register|follow|vote|join|invite|call)\b`,
  String.raw`[$€£¥￥₩]\s?\d|\d\s?(?:元|块|美元|usd|eur|gbp|cny|rmb)`,
].join('|'), 'iu');

/** Whether the owner may let the program click this from WeChat. */
export const ownerMayNod = (facts: ElementFacts): boolean => !facts.secret && !facts.sensitive && !facts.text && !facts.disabled && facts.reachable && !HUMAN.test(facts.words)
  && NOD.test(facts.words) && !MAC_ONLY.test(facts.words) && !(facts.link && MAC_ONLY.test(decode(facts.link)));

function decode(link: string): string {
  try { const url = new URL(link); return decodeURIComponent(url.pathname + ' ' + url.search).replace(/[-_/+=&?.]/gu, ' '); } catch { return link; }
}

/** What a picture without words can be. The model only picks one of these; what may be pressed is decided here. */
export const ICONS = ['上一个', '下一个', '向上', '向下', '展开', '收起', '关闭', '菜单', '搜索', '日历', '加号', '减号', '放大', '缩小', '播放', '暂停', '筛选', '刷新', '首页',
  '发送', '删除', '爱心或大拇指', '收藏', '分享', '购物车', '付款', '登录', '麦克风', '上传', '下载', '设置', '更多', '看不出来'] as const;
export type Icon = typeof ICONS[number];
const HARMLESS: ReadonlySet<string> = new Set<Icon>(['上一个', '下一个', '向上', '向下', '展开', '收起', '关闭', '菜单', '搜索', '日历', '加号', '减号', '放大', '缩小', '播放', '暂停', '筛选', '刷新', '首页']);
/** A button that only shows a picture stays the owner's, unless it plainly just moves around the page. */
export const iconMayPress = (facts: ElementFacts, seen: string): boolean => ownerStep(facts) === 'unnamed' && HARMLESS.has(seen) && !facts.submit && !facts.link
  // A sign-in box that slid over the page may be closed. Nothing else is touched next to a password or money.
  && (!facts.sensitive || facts.login === true && seen === '关闭');
