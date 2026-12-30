import { randomUUID } from 'node:crypto';
import type { BrowserOutcome, CompanionBrowser, OwnerNod } from '../../browser/companion-browser';
import type { MomentPreviewOutcome } from './wechat-moments';
import { wechatLine } from '../../../shared/wechat-line';

const VALID_MS = 10 * 60_000;
/** The listener sends her reply first; the picture follows. */
const AFTER_REPLY_MS = 2_500;
const RETRY_MS = 15_000;
const TRIES = 6;
/** How long a step stays worth mentioning when she comes to the same one again. */
const AGAIN_MS = 60 * 60_000;

/** Names people use for a site. The address itself, or its main word, counts too. */
const NICKNAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/油管/u, 'youtube.com'], [/[b哔]站|哔哩哔哩/iu, 'bilibili.com'], [/知乎/u, 'zhihu.com'], [/微博/u, 'weibo.com'], [/小红书/u, 'xiaohongshu.com'], [/豆瓣/u, 'douban.com'], [/抖音/u, 'douyin.com'],
  [/淘宝/u, 'taobao.com'], [/天猫/u, 'tmall.com'], [/京东/u, 'jd.com'], [/大众点评|点评网/u, 'dianping.com'], [/携程/u, 'ctrip.com'], [/12306|铁路/u, '12306.cn'], [/百度/u, 'baidu.com'], [/谷歌/u, 'google.com'],
  [/维基/u, 'wikipedia.org'], [/推特/u, 'x.com'], [/领英/u, 'linkedin.com'], [/亚马逊/u, 'amazon.com'],
];
const SHARED_ENDING = /\.(?:com|net|org|gov|edu|ac|co)\.[a-z]{2}$/u;

/** Whether the owner's own words name this site, so opening it needs no second question. */
export function ownerNamedSite(text: string, host: string): boolean {
  const said = text.normalize('NFKC').toLowerCase(), parts = host.split('.');
  const main = parts.slice(SHARED_ENDING.test(host) ? -3 : -2);
  if (said.includes(main.join('.'))) return true;
  if (NICKNAMES.some(([pattern, site]) => pattern.test(said) && site === main.join('.'))) return true;
  const word = main[0]!;
  return word.length >= 3 && new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![a-z0-9])`, 'u').test(said);
}

const bare = (text: string): string => text.normalize('NFKC').replace(/[\s。.！!~～，,]+/gu, '');
const CLICK_YES = /^(?:点吧|帮我点|可以点|确认点击|你点吧)$/u;
const CLICK_NO = /^(?:不点|别点|不点了|先不点|算了|取消)$/u;
const SITE_YES = /^(?=.)(?:嗯+|好的?|好呀|行|可以的?|没问题|对|是的?|ok|okay)*(?:你?打开(?:它|看看)?吧?|开吧|点吧|去吧)?$/iu;
/** A label comes from the page, so it is shown as a label and cannot add words of its own. */
const label = (name: string): string => [...name.replace(/[「」\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/gu, ' ').trim()].slice(0, 40).join('');

export interface WeChatBrowserHost {
  browser: Pick<CompanionBrowser, 'sites' | 'nod' | 'picture' | 'finished'>;
  send(input: { id: string; text: string; image: Buffer }): Promise<MomentPreviewOutcome>;
  now(): number;
}

/**
 * Her browser while the owner is on the phone. There is no window to watch, so the owner sees pictures instead, and one
 * step that would submit something waits for 「点吧」. Which control that is, its name and its site are the program's own
 * reading of the page; the click checks all three again. Paying, passwords, signing in, sending and deleting never get here.
 */
export class WeChatBrowser {
  #site: { host: string; at: number } | null = null;
  #click: { step: OwnerNod; at: number; shown: boolean } | null = null;
  /** Steps the owner let her take, so that doing one of them again is never a surprise. */
  #clicked: { host: string; name: string; at: number }[] = [];
  readonly #pictures = new Map<string, { text: string; image: Buffer; click: OwnerNod | null }>();

  constructor(private readonly host: WeChatBrowserHost) {}

  /** Null when she may open it now. Otherwise the owner is asked, and their next message can be the yes. */
  refusal(site: string | null, ownerWords: string): string | null {
    if (!site) return null;
    if (this.host.browser.sites.has(site)) return null;
    if (ownerNamedSite(ownerWords, site)) { this.host.browser.sites.add(site); return null; }
    this.#site = { host: site, at: this.host.now() };
    return `Not opened: the owner has not agreed to ${site} yet. Ask in one short sentence whether to open ${site}, saying they can answer 「打开吧」, and end your turn. You continue after their answer.`;
  }

  /** She reached a step the owner may allow from the phone. */
  async waiting(runId: string, step: OwnerNod): Promise<boolean> {
    const image = await this.host.browser.picture().catch(() => null);
    if (!image) return false;
    const now = this.host.now(), before = [...this.#clicked].reverse().find(item => item.host === step.host && item.name === step.name && now - item.at < AGAIN_MS);
    this.#click = { step, at: now, shown: false };
    this.#pictures.set(runId, { image, click: step,
      text: wechatLine(`${before ? `注意：${Math.max(1, Math.round((now - before.at) / 60_000))} 分钟前已经点过一次「${label(step.name)}」了，再点可能就是办第二次。` : ''}要点的是「${label(step.name)}」（${step.host}），图里框出来了。回「点吧」我就点，回「不点」就算了，10 分钟内有效。`) });
    return true;
  }

  async show(runId: string): Promise<boolean> {
    const image = await this.host.browser.picture().catch(() => null);
    if (!image) return false;
    // The outlined step matters more than another look at the page.
    if (!this.#pictures.get(runId)?.click) this.#pictures.set(runId, { image, click: null, text: '现在的页面是这样的：' });
    return true;
  }

  /** The owner's next message: the program acts on a plain yes or no itself, and everything else goes to her as usual. */
  async answer(text: string, guard: { signal: AbortSignal; assertCurrent(): Promise<void> }): Promise<string | null> {
    const words = bare(text), now = this.host.now(), site = this.#site, click = this.#click;
    this.#site = null;
    if (site && now - site.at < VALID_MS && SITE_YES.test(words)) { this.host.browser.sites.add(site.host); return null; }
    if (!click) return null;
    if (CLICK_NO.test(words)) { this.#click = null; return '好，没有点。'; }
    if (!CLICK_YES.test(words)) return null;
    if (now - click.at >= VALID_MS) { this.#click = null; return '隔太久了，页面可能已经变了，所以没有点。要的话跟我说一声，我重新走到这一步。'; }
    if (!click.shown) return '图还没发到你那边，所以先没点。看到图以后再回「点吧」。';
    await guard.assertCurrent();
    this.#click = null;
    const runId = randomUUID(), name = label(click.step.name);
    let outcome: BrowserOutcome;
    try { outcome = await this.host.browser.nod(runId, click.step, guard.signal); }
    finally { this.host.browser.finished(runId); }
    // It was clicked, or may have been. Every other answer means it was not.
    if (!('reason' in outcome) || outcome.reason === 'load-failed' || outcome.reason === 'silent') this.#clicked = [...this.#clicked.slice(-19), { host: click.step.host, name: click.step.name, at: now }];
    if ('reason' in outcome) {
      return ({ closed: '没有点：浏览器窗口已经关了。', 'in-use': '没有点：浏览器正被另一个对话用着，等会儿再说一次。', 'load-failed': `点了「${name}」，但是新页面没打开。到底成没成，得去那个网站上看一下。`,
        silent: `点了「${name}」，但是页面没有反应。到底成没成，得去那个网站上看一下。` } as Partial<Record<typeof outcome.reason, string>>)[outcome.reason]
        ?? '没有点：页面和刚才给你看的不一样了。要的话跟我说一声，我重新走到这一步。';
    }
    const image = await this.host.browser.picture().catch(() => null);
    if (image) this.#deliver({ image, click: null, text: '点完以后是这样的：' });
    return `点了「${name}」。现在的页面是「${label(outcome.title) || click.step.host}」${image ? '，图随后发你' : ''}。`;
  }

  /** Her reply is on its way; now the picture. */
  finished(runId: string, replied: boolean): void {
    const picture = this.#pictures.get(runId);
    this.#pictures.delete(runId);
    if (!picture) return;
    if (replied) this.#deliver(picture);
    else if (picture.click && this.#click?.step === picture.click) this.#click = null;
  }

  #deliver(picture: { text: string; image: Buffer; click: OwnerNod | null }): void {
    const id = randomUUID().replaceAll('-', '').repeat(2);
    void (async () => {
      let sent: MomentPreviewOutcome = 'retry';
      for (let attempt = 0; attempt < TRIES && !['sent', 'uncertain'].includes(sent); attempt++) {
        await new Promise(resolve => { setTimeout(resolve, attempt === 0 ? AFTER_REPLY_MS : RETRY_MS).unref?.(); });
        sent = await this.host.send({ id, text: picture.text, image: picture.image }).catch(() => 'retry' as const);
      }
      const arrived = sent === 'sent' || sent === 'uncertain';
      if (picture.click && this.#click?.step === picture.click) { if (arrived) this.#click.shown = true; else this.#click = null; }
    })();
  }
}
