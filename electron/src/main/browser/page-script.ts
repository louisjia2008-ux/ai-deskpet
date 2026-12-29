/** Runs in its own world inside the page she has open: the site's scripts cannot see or change it, and it reads the page
 * without calling anything the site defined. Kept as text because it is evaluated there, not here. */
export const PAGE_SCRIPT = String.raw`
(() => {
  if (globalThis.deskpetPage) return;
  const refs = new Map(), known = new WeakMap();
  let next = 1, marked = null;
  const squeeze = (text, max) => { const clean = String(text ?? '').replace(/\s+/gu, ' ').trim(); return clean.length > max ? clean.slice(0, max - 1) + '…' : clean; };
  const interactive = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=""],[contenteditable=true],[onclick],[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[role=searchbox]';
  const everything = function* (root) {
    for (const element of root.querySelectorAll('*')) { yield element; if (element.shadowRoot) yield* everything(element.shadowRoot); }
  };
  const visible = element => {
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) < 0.05) return false;
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  };
  const labels = element => {
    const root = element.getRootNode();
    const described = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/u).map(id => id && root.getElementById?.(id)?.textContent).filter(Boolean).join(' ');
    const field = element.matches('input,textarea,select');
    const button = field && ['submit', 'button', 'reset', 'image'].includes(element.type);
    return [element.getAttribute('aria-label'), described, field ? [...element.labels ?? []].map(label => element.textContent ? label.textContent.replace(element.textContent, ' ') : label.textContent).join(' ') : '',
      button ? element.value || (element.type === 'submit' ? 'Submit' : '') : '', field ? '' : element.innerText,
      element.getAttribute('placeholder'), element.getAttribute('title'), element.getAttribute('alt'),
      ...[...element.querySelectorAll('img[alt],svg title')].map(item => item.getAttribute('alt') ?? item.textContent)].map(text => squeeze(text, 160)).filter(Boolean);
  };
  const kind = element => {
    const role = element.getAttribute('role');
    if (role) return role;
    const tag = element.localName;
    if (tag === 'a') return 'link';
    if (tag === 'select') return 'drop-down';
    if (tag === 'textarea' || element.isContentEditable) return 'text box';
    if (tag === 'input') return ['checkbox', 'radio', 'file', 'password', 'date', 'time'].includes(element.type) ? element.type : ['submit', 'button', 'reset', 'image'].includes(element.type) ? 'button' : 'text box';
    return 'button';
  };
  const refOf = element => {
    let ref = known.get(element);
    if (!ref) { ref = 'e' + next++; known.set(element, ref); refs.set(ref, new WeakRef(element)); }
    return ref;
  };
  const find = ref => { const element = refs.get(ref)?.deref(); return element?.isConnected ? element : null; };
  const textField = element => element.matches('textarea,select') || element.isContentEditable || (element.localName === 'input' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'hidden'].includes(element.type));
  const secret = element => element.matches('input') && (['password', 'file'].includes(element.type) || /cc-|one-time-code|password/u.test(element.autocomplete ?? '')
    || /(?:passw|cvv|cvc|card.?num|cardnumber|\botp\b|security.?code|ssn|验证码|卡号|密码)/iu.test([element.name, element.id, ...labels(element)].join(' ')));
  // A chat or comment box is often a form with one field too, so something has to actually say “search”.
  const says = item => /search|query|keyword|搜索|搜一搜|查找|关键词|検索|검색/iu.test([item.name, item.id, item.getAttribute('action'), item.getAttribute('aria-label'), item.getAttribute('placeholder')].filter(text => typeof text === 'string').join(' ')) || /^(?:q|s|wd|kw|k)$/u.test(item.getAttribute('name') ?? '');
  const searchForm = form => {
    if (form.getAttribute('role') === 'search' || form.closest('[role=search]') !== null) return true;
    const fields = [...form.elements].filter(field => textField(field) && field.type !== 'hidden');
    return form.method === 'get' && fields.length === 1 && (fields[0].type === 'search' || says(fields[0]) || says(form));
  };
  const money = /付款|支付|收银|应付|实付|合计|总价|总计|金额|订单|信用卡|银行卡|余额|\b(?:check\s?out|payments?|billing|subtotal|total due|amount due|credit card|debit card|card number)\b|[$€£¥￥₩]\s?\d|\d\s?(?:元|美元|港币|港元|usd|eur|gbp|cny|rmb|hkd)(?![a-z])/iu;
  const total = /应付|实付|待支付|待付款|合计|总价|总计|订单金额|\b(?:subtotal|total due|amount due|order total)\b|\btotal\b\s*:?\s*[$€£¥￥₩]\s?\d/iu;
  // Whether a control sits where money or a sign-in is involved. A bare “confirm” says nothing about that; what surrounds it does.
  const sensitive = element => {
    if (/(?:^|[/_.-])(?:pay|payments?|checkout|billing|cashier|log-?in|sign-?in|auth|oauth2?|passport)(?=$|[/_.-])/iu.test(location.hostname + location.pathname)) return true;
    if (total.test(String(document.body?.innerText ?? '').slice(0, 200000))) return true;
    for (const field of everything(document)) if (field.matches('input') && secret(field) && field.type !== 'file' && visible(field)) return true;
    const near = element.closest('form,dialog,[role=dialog],[role=alertdialog],[aria-modal=true]') ?? element.closest('section,article,main') ?? document.body;
    return money.test(String(near.innerText ?? '').slice(0, 20000));
  };
  const unmark = () => { if (marked) { marked.element.style.outline = marked.outline; marked.element.style.outlineOffset = marked.offset; marked = null; } };
  globalThis.deskpetPage = {
    look({ offset = 0, limit = 6000, find: wanted = '' }) {
      unmark();
      const text = (document.body?.innerText ?? '').replace(/[^\S\n]+/gu, ' ').replace(/\n\s*\n+/gu, '\n').trim();
      const elements = [];
      let total = 0;
      for (const element of everything(document)) {
        if (!element.matches(interactive) || !visible(element)) continue;
        const names = labels(element);
        if (wanted && !names.some(name => name.toLowerCase().includes(wanted.toLowerCase()))) continue;
        total++;
        if (elements.length >= 120) continue;
        const item = { ref: refOf(element), kind: kind(element), name: squeeze(names[0], 80) };
        if (element.disabled || element.getAttribute('aria-disabled') === 'true') item.disabled = true;
        if (element.matches('input[type=checkbox],input[type=radio]')) item.checked = element.checked;
        else if (textField(element) && !secret(element)) { const value = squeeze(element.localName === 'select' ? element.selectedOptions[0]?.label : element.value ?? element.innerText, 80); if (value) item.value = /^\d[\d\s-]{10,21}\d$/u.test(value) ? '(a long number, hidden)' : value; }
        if (element.localName === 'select') item.options = [...element.options].slice(0, 30).map(option => squeeze(option.label, 60));
        elements.push(item);
      }
      return { text: text.slice(offset, offset + limit), textLength: text.length, elements, total };
    },
    facts(ref) {
      const element = find(ref);
      if (!element) return null;
      unmark();
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box = element.getBoundingClientRect();
      const x = Math.min(Math.max(box.left + box.width / 2, 1), innerWidth - 1), y = Math.min(Math.max(box.top + box.height / 2, 1), innerHeight - 1);
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
      const label = hit?.closest?.('label');
      const form = element.form ?? element.closest('form'), link = element.closest('a[href]');
      const names = labels(element);
      return { kind: kind(element), name: squeeze(names[0], 80), words: names.join(' '), x, y,
        reachable: Boolean(hit) && (element === hit || element.contains(hit) || hit.contains(element) && !hit.matches('iframe,html,body') || label?.control === element),
        disabled: element.disabled === true || element.getAttribute('aria-disabled') === 'true',
        link: link && link.contains(element) ? link.href : '', linkAction: Boolean(link && (link.getAttribute('role') === 'button' || (link.getAttribute('href') ?? '').match(/^(?:#|javascript:)/iu))),
        submit: Boolean(form) && element.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]'),
        search: element.matches('input[type=search],[role=searchbox]') || Boolean(form && searchForm(form)),
        toggle: element.matches('input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],summary,select'),
        text: textField(element), select: element.localName === 'select', secret: secret(element), sensitive: sensitive(element) };
    },
    clear(ref) {
      const element = find(ref);
      if (!element) return false;
      element.focus();
      if (element.isContentEditable) { const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
      else element.select?.();
      return element.getRootNode().activeElement === element || element.contains(document.activeElement);
    },
    choose(ref, wanted) {
      const element = find(ref), clean = squeeze(wanted, 200).toLowerCase();
      if (!element) return false;
      const options = [...element.options], option = options.find(item => squeeze(item.label, 200).toLowerCase() === clean) ?? options.find(item => squeeze(item.label, 200).toLowerCase().includes(clean));
      if (!option || option.disabled) return false;
      element.value = option.value;
      element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    mark(ref) {
      const element = find(ref);
      if (!element) return false;
      unmark();
      marked = { element, outline: element.style.outline, offset: element.style.outlineOffset };
      element.style.outline = '3px solid #2f6fd8'; element.style.outlineOffset = '3px';
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return true;
    },
  };
})()`;

export interface PageElement { ref: string; kind: string; name: string; value?: string; checked?: boolean; disabled?: boolean; options?: string[] }
export interface PageLook { text: string; textLength: number; elements: PageElement[]; total: number }
export interface ElementFacts {
  kind: string; name: string; words: string; x: number; y: number; reachable: boolean; disabled: boolean; link: string; linkAction: boolean;
  submit: boolean; search: boolean; toggle: boolean; text: boolean; select: boolean; secret: boolean;
  /** Money, a card or a password is involved around this control. */
  sensitive: boolean;
}
