import type { ElementFacts } from './page-script';

export type OwnerStep = 'secret' | 'commit' | 'unnamed';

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

/** Whether this click belongs to the owner. Payments, sending, sign-ins and anything she cannot name always do. */
export function ownerStep(facts: ElementFacts): OwnerStep | null {
  if (facts.secret) return 'secret';
  if (facts.link && !facts.linkAction && !facts.submit) return LINK_COMMIT.test(facts.words) || LINK_COMMIT.test(decode(facts.link)) ? 'commit' : null;
  if (facts.text && !facts.submit) return null;
  if (facts.submit) return facts.search && !COMMIT.test(facts.words.replace(/\bsubmit\b/giu, '')) ? null : 'commit';
  if (COMMIT.test(facts.words)) return 'commit';
  if (facts.toggle) return null;
  return facts.words.trim() ? null : 'unnamed';
}

function decode(link: string): string {
  try { const url = new URL(link); return decodeURIComponent(url.pathname + ' ' + url.search).replace(/[-_/+=&?.]/gu, ' '); } catch { return link; }
}
