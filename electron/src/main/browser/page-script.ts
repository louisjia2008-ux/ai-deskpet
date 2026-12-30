/** Runs in its own world inside the page she has open: the site's scripts cannot see or change it, and it reads the page
 * without calling anything the site defined. Kept as text because it is evaluated there, not here. */
export const PAGE_SCRIPT = String.raw`
(() => {
  if (globalThis.deskpetPage) return;
  const refs = new Map(), known = new WeakMap(), traits = new Map();
  let next = 1, marked = null, edits = 0, pointer = null, located = { words: '', node: null };
  new MutationObserver(records => { if (records.some(record => record.target !== pointer && ![...record.addedNodes, ...record.removedNodes].includes(pointer))) edits++; })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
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
  // Many sites hide the real tick box and draw their own; its label is what people see and press.
  const seat = element => {
    if (visible(element) || !element.matches('input[type=checkbox],input[type=radio]')) return element;
    return [...element.labels ?? []].find(visible) ?? element;
  };
  const shown = element => visible(seat(element));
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
  // Sites redraw parts of a page all the time. A control that comes back the same, in the same surroundings, keeps its number.
  const trait = element => [kind(element), squeeze(labels(element)[0], 60), element.id, element.getAttribute('href') ?? '', squeeze(element.parentElement?.innerText, 60), squeeze(element.parentElement?.parentElement?.innerText, 60)].join('|');
  const refOf = element => {
    let ref = known.get(element);
    if (ref) return ref;
    const mine = trait(element), before = (traits.get(mine) ?? []).filter(item => !refs.get(item)?.deref()?.isConnected);
    if (before.length === 1 && labels(element).length) ref = before[0];
    else { ref = 'e' + next++; traits.set(mine, [...traits.get(mine) ?? [], ref]); }
    known.set(element, ref); refs.set(ref, new WeakRef(element));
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
  // Plenty of search boxes stand on their own, without a form.
  const searches = (element, form) => element.matches('input[type=search],[role=searchbox]') || (form ? searchForm(form) : element.localName === 'input' && says(element));
  const money = /付款|支付|收银|应付|实付|合计|总价|总计|金额|订单|信用卡|银行卡|余额|\b(?:check\s?out|payments?|billing|subtotal|total due|amount due|credit card|debit card|card number)\b|[$€£¥￥₩]\s?\d|\d\s?(?:元|美元|港币|港元|usd|eur|gbp|cny|rmb|hkd)(?![a-z])/iu;
  const total = /应付|实付|待支付|待付款|合计|总价|总计|订单金额|\b(?:subtotal|total due|amount due|order total)\b|\btotal\b\s*:?\s*[$€£¥￥₩]\s?\d/iu;
  // Whether a control sits where money or a sign-in is involved. A bare “confirm” says nothing about that; what surrounds it does.
  const floating = element => { for (let item = element; item && item !== document.body; item = item.parentElement) if (getComputedStyle(item).position === 'fixed') return item; return null; };
  const sensitive = element => {
    if (/(?:^|[/_.-])(?:pay|payments?|checkout|billing|cashier)(?=$|[/_.-])/iu.test(location.hostname + location.pathname)) return 'money';
    if (total.test(String(document.body?.innerText ?? '').slice(0, 200000))) return 'money';
    const near = element.closest('form,dialog,[role=dialog],[role=alertdialog],[aria-modal=true]') ?? floating(element) ?? element.closest('section,article,main') ?? document.body;
    if (money.test(String(near.innerText ?? '').slice(0, 20000))) return 'money';
    if (/(?:^|[/_.-])(?:log-?in|sign-?in|auth|oauth2?|passport)(?=$|[/_.-])/iu.test(location.hostname + location.pathname)) return 'login';
    for (const field of everything(document)) if (field.matches('input') && secret(field) && field.type !== 'file' && visible(field)) return 'login';
    return '';
  };
  const unmark = () => { if (marked) { marked.element.style.outline = marked.outline; marked.element.style.outlineOffset = marked.offset; marked = null; } };
  globalThis.deskpetPage = {
    look({ offset = 0, limit = 6000, find: wanted = '' }) {
      unmark();
      const text = (document.body?.innerText ?? '').replace(/[^\S\n]+/gu, ' ').replace(/\n\s*\n+/gu, '\n').trim();
      const elements = [];
      let total = 0;
      for (const element of everything(document)) {
        if (!element.matches(interactive) || !shown(element)) continue;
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
    facts(ref, still = false) {
      const element = find(ref);
      if (!element) return null;
      unmark();
      const place = seat(element), before = place.getBoundingClientRect();
      if (!still || before.top < 0 || before.left < 0 || before.bottom > innerHeight || before.right > innerWidth) place.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box = place.getBoundingClientRect();
      const x = Math.min(Math.max(box.left + box.width / 2, 1), innerWidth - 1), y = Math.min(Math.max(box.top + box.height / 2, 1), innerHeight - 1);
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
      const label = hit?.closest?.('label');
      const form = element.form ?? element.closest('form'), link = element.closest('a[href]');
      const names = labels(element), around = sensitive(element);
      return { kind: kind(element), name: squeeze(names[0], 80), words: names.join(' '), x, y,
        reachable: Boolean(hit) && (element === hit || element.contains(hit) || hit.contains(element) && !hit.matches('iframe,html,body') || label?.control === element),
        disabled: element.disabled === true || element.getAttribute('aria-disabled') === 'true',
        link: link && link.contains(element) ? link.href : '', linkAction: Boolean(link && (link.getAttribute('role') === 'button' || (link.getAttribute('href') ?? '').match(/^(?:#|javascript:)/iu))),
        submit: Boolean(form) && element.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]'),
        search: searches(element, form),
        toggle: element.matches('input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],summary,select'),
        text: textField(element), select: element.localName === 'select', secret: secret(element), sensitive: around !== '', login: around === 'login' };
    },
    outline({ limit }) {
      unmark();
      const lines = [], numbers = [], texts = [], seeks = [], picks = [], icons = [], reach = innerHeight * 2;
      let line = [], size = 0, cut = false, on = null;
      const end = () => {
        const text = line.join(' ').replace(/\s+/gu, ' ').trim();
        line = [];
        if (!text || text === '｜') return;
        if (size + text.length > limit) { cut = true; return; }
        lines.push(text); size += text.length;
      };
      const near = box => box.bottom > -innerHeight / 4 && box.top < reach && box.right > 0 && box.left < innerWidth;
      const state = element => {
        const on = name => element.getAttribute(name) === 'true';
        return (on('aria-selected') || on('aria-pressed') || on('aria-checked') || (element.hasAttribute('aria-current') && element.getAttribute('aria-current') !== 'false') ? '（已选）' : '')
          + (on('aria-expanded') ? '（已展开）' : '') + (element.disabled || on('aria-disabled') ? '（现在不能用）' : '');
      };
      const control = element => {
        const ref = Number(refOf(element).slice(1)), name = squeeze(labels(element)[0], 90), mark = '[' + ref + ']';
        numbers.push(ref);
        if (secret(element)) return mark + (name || '密码') + '＝（只有主人能填）';
        if (element.localName === 'select') {
          const options = [...element.options].filter(option => !option.disabled).slice(0, 30).map(option => squeeze(option.label, 60)).filter(Boolean);
          picks.push({ ref, options });
          return mark + name + '＝' + (squeeze(element.selectedOptions[0]?.label, 60) || '（空）') + '（可选：' + options.join('／') + '）' + state(element);
        }
        if (textField(element)) {
          texts.push(ref); if (searches(element, element.form ?? element.closest('form'))) seeks.push(ref);
          const value = squeeze(element.value ?? element.innerText, 80), form = { date: '2027-01-31', time: '08:30', month: '2027-01', 'datetime-local': '2027-01-31T08:30' }[element.type];
          return mark + (name || '输入框') + '＝' + (/^\d[\d\s-]{10,21}\d$/u.test(value) ? '（一串长数字）' : value || '（空）') + (form ? '（写成 ' + form + ' 这样）' : '') + state(element);
        }
        if (element.matches('input[type=checkbox],input[type=radio]')) return mark + (element.checked ? '☑' : '☐') + name + state(element);
        if (!name) {
          icons.push(ref);
          let to = '';
          try { const url = new URL(element.href); if (/^https?:$/u.test(url.protocol)) to = '，通向 ' + squeeze(decodeURIComponent((url.host === location.host ? '' : url.host) + url.pathname + url.search), 60); } catch { /* Not a link. */ }
          // The corner of a pop-up is where people look for the way out of it.
          const box = seat(element).getBoundingClientRect(), corner = on && box.top < on.top + Math.min(90, on.height / 4) && box.right > on.right - Math.min(110, on.width / 4);
          return mark + '〔图标，没有文字' + to + (corner ? '，在右上角' : '') + '〕' + state(element);
        }
        return mark + name + state(element);
      };
      // Plenty of sites make a button out of anything and never say so. The hand over it gives it away.
      const pressable = (node, style) => node.matches(interactive) || style.cursor === 'pointer' && node.localName !== 'label' && node.parentElement && getComputedStyle(node.parentElement).cursor !== 'pointer'
        && !node.closest(interactive) && !node.querySelector(interactive) && String(node.innerText ?? '').length < 400;
      const inside = node => node.shadowRoot ? node.shadowRoot.childNodes : node.localName === 'slot' && node.assignedNodes().length ? node.assignedNodes({ flatten: true }) : node.childNodes;
      const walk = node => {
        if (cut || overlays.has(node)) return;
        if (node.nodeType === 3) {
          const text = squeeze(node.data, 700);
          if (!text || !node.parentElement || getComputedStyle(node.parentElement).visibility !== 'visible') return;
          const range = document.createRange(); range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          if (box.width > 1 && box.height > 1 && near(box)) line.push(text);
          return;
        }
        if (node.nodeType !== 1 || node === pointer || /^(?:script|style|noscript|template|head|title)$/u.test(node.localName)) return;
        // The words of a label are already behind the number of what it belongs to.
        if (node.localName === 'label' && node.control && node.control !== node && !node.contains(node.control) && shown(node.control)) return;
        const style = getComputedStyle(node);
        if (style.display === 'none') return;
        const press = pressable(node, style);
        if ((Number(style.opacity) < 0.05 || node.getAttribute('aria-hidden') === 'true') && !press) return;
        // “2 weeks ago” also says which day that was.
        if (/^(?:time|relative-time|time-ago)$/u.test(node.localName) && visible(node) && near(node.getBoundingClientRect())) {
          const words = squeeze(node.shadowRoot?.textContent || node.textContent, 80), stamp = node.getAttribute('datetime') ?? '', when = new Date(stamp);
          const day = /^\d{4}-\d\d-\d\d/u.test(stamp) && !Number.isNaN(when.getTime()) ? when.getFullYear() + '-' + String(when.getMonth() + 1).padStart(2, '0') + '-' + String(when.getDate()).padStart(2, '0') : '';
          if (words || day) line.push(words + (day && !words.includes(day) ? '（' + day + '）' : ''));
          return;
        }
        const block = !/^(?:inline|contents|table-cell)/u.test(style.display) || node.localName === 'br';
        if (block) end();
        if (style.display === 'table-cell') line.push('｜');
        if (press) {
          if (shown(node) && near(seat(node).getBoundingClientRect())) {
            const text = textField(node) ? '' : String(node.innerText ?? '').trim(), inner = textField(node) ? [] : [...node.querySelectorAll(interactive)];
            // A whole card that is one link: its number first, then what it says.
            if (text.length > 90) { line.push('[' + refOf(node).slice(1) + ']'); numbers.push(Number(refOf(node).slice(1))); for (const child of inside(node)) walk(child); }
            else { line.push(control(node)); for (const child of inner) walk(child); }
          }
        } else if (node.localName === 'iframe') { const box = node.getBoundingClientRect(); if (box.width > 120 && box.height > 80 && visible(node) && near(box)) line.push('〔这里嵌着另一个网页，文字读不到〕'); }
        else if (/^(?:img|canvas|video|svg)$/u.test(node.localName)) {
          const box = node.getBoundingClientRect(), alt = squeeze(node.getAttribute('alt') ?? node.getAttribute('aria-label'), 80);
          if (visible(node) && near(box) && (alt || box.width > 160 && box.height > 90)) line.push(alt ? '〔图：' + alt + '〕' : '〔一张图，没有文字说明〕');
        } else for (const child of inside(node)) walk(child);
        if (block) end();
      };
      // What lies on top of the page comes first: until it is dealt with, nothing underneath can be used.
      const overlays = new Set(), over = [];
      const add = element => { if (element && element !== document.body && element !== document.documentElement && visible(element) && ![...overlays].some(item => item.contains(element))) { overlays.add(element); over.push(element); } };
      document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]').forEach(add);
      for (const [x, y] of [[0.5, 0.5], [0.5, 0.9], [0.85, 0.85], [0.15, 0.85]]) {
        for (let item = document.elementFromPoint(innerWidth * x, innerHeight * y); item && item !== document.body; item = item.parentElement) if (getComputedStyle(item).position === 'fixed') { add(item); break; }
      }
      // The layer often spans the whole window while the box people see is a child of it.
      const frame = item => {
        const all = item.getBoundingClientRect();
        if (all.width < innerWidth * 0.95 || all.height < innerHeight * 0.95) return all;
        let hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2), best = all;
        for (; hit && hit !== item && item.contains(hit); hit = hit.parentElement) { const box = hit.getBoundingClientRect(); if (box.width < innerWidth * 0.95 && box.width > 160 && box.height > 80) best = box; }
        return best;
      };
      for (const item of over) { overlays.delete(item); end(); const at = lines.length; on = frame(item); walk(item); end(); on = null; if (lines.length > at) lines.splice(at, 0, '〔盖在页面上面的一块〕'); overlays.add(item); }
      if (over.length && lines.length) lines.push('〔页面本身〕');
      if (document.body) walk(document.body);
      end();
      const scroller = this.scroller(), below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      const alive = [...refs].filter(([, item]) => { const element = item.deref(); return element?.isConnected && shown(element); }).map(([ref]) => Number(ref.slice(1)));
      const plain = !icons.length && !lines.some(text => /〔(?:一张图|图：|这里嵌着)/u.test(text));
      return { lines, numbers, texts, seeks, picks, icons, alive, cut, plain, edits, top: Math.round(scroller.scrollTop), below: Math.max(0, Math.round(below / Math.max(1, scroller.clientHeight) * 10) / 10) };
    },
    scroller() {
      for (let item = document.elementFromPoint(innerWidth / 2, innerHeight / 2); item && item !== document.body; item = item.parentElement) {
        if (item.scrollHeight > item.clientHeight + 40 && item.clientHeight > innerHeight / 3 && /auto|scroll|overlay/u.test(getComputedStyle(item).overflowY)) return item;
      }
      return document.scrollingElement ?? document.documentElement;
    },
    scroll(screens) {
      const item = this.scroller(), before = item.scrollTop;
      item.scrollBy({ top: item.clientHeight * screens, behavior: 'instant' });
      return Math.abs(item.scrollTop - before) > 4;
    },
    /** Jumps to words anywhere on the page, and from there to the next place that says them. */
    locate(words) {
      const wanted = squeeze(words, 80).toLowerCase(), hits = [];
      const search = node => {
        if (hits.length >= 200) return;
        if (node.nodeType === 3) { if (squeeze(node.data, 4000).toLowerCase().includes(wanted) && node.parentElement?.checkVisibility({ visibilityProperty: true })) hits.push(node); return; }
        if (node.nodeType !== 1 && node.nodeType !== 11 || /^(?:script|style|noscript|template)$/u.test(node.localName ?? '')) return;
        if (node.shadowRoot) search(node.shadowRoot);
        for (const child of node.childNodes) search(child);
      };
      if (wanted && document.body) search(document.body);
      if (!hits.length) return { hits: 0, at: 0 };
      const last = located.words === wanted ? hits.indexOf(located.node) : -1, index = (last + 1) % hits.length;
      located = { words: wanted, node: hits[index] };
      hits[index].parentElement.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      return { hits: hits.length, at: index + 1 };
    },
    edits: () => edits,
    /** Where the listed controls sit in the window, for numbers on a picture. */
    seats: wanted => wanted.flatMap(number => {
      const element = find('e' + number);
      if (!element) return [];
      const box = seat(element).getBoundingClientRect();
      return box.width > 1 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth ? [{ number, x: box.left, y: box.top, width: box.width, height: box.height }] : [];
    }),
    /** Shows the owner where she is about to press. The page's own scripts have no part in it. */
    point(x, y) {
      pointer?.remove();
      pointer = document.createElement('div');
      pointer.setAttribute('aria-hidden', 'true');
      pointer.style.cssText = 'all:initial;position:fixed;z-index:2147483647;pointer-events:none;width:26px;height:26px;border-radius:50%;border:3px solid #2f6fd8;background:#2f6fd833;box-sizing:border-box;left:' + (x - 13) + 'px;top:' + (y - 13) + 'px';
      const mine = pointer;
      document.documentElement.append(mine);
      setTimeout(() => mine.remove(), 700);
    },
    clear(ref) {
      const element = find(ref);
      if (!element) return false;
      element.focus();
      if (element.isContentEditable) { const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
      else element.select?.();
      return element.getRootNode().activeElement === element || element.contains(document.activeElement);
    },
    /** Date and time boxes take a value, not typing. */
    dated(ref, text) {
      const element = find(ref);
      if (!element?.matches('input[type=date],input[type=time],input[type=month],input[type=week],input[type=datetime-local]')) return null;
      const before = element.value;
      element.value = text;
      if (!element.value) { element.value = before; return false; }
      element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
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
/** The part of the page around the window, top to bottom, with a number in front of everything that can be used. */
export interface PageOutline {
  lines: string[]; numbers: number[]; texts: number[];
  /** Those of the text boxes in which Enter only searches. */
  seeks: number[]; picks: Array<{ ref: number; options: string[] }>;
  /** Controls without any words of their own. */
  icons: number[];
  /** Every number given out so far that is still there. */
  alive: number[];
  cut: boolean;
  /** Changes until this reading. */
  edits: number;
  /** Words say everything there is: no pictures, unnamed buttons or embedded pages. */
  plain: boolean;
  /** How far the page is scrolled. */
  top: number;
  /** How many screens lie further down. */
  below: number;
}
export interface PageLook { text: string; textLength: number; elements: PageElement[]; total: number }
export interface ElementFacts {
  kind: string; name: string; words: string; x: number; y: number; reachable: boolean; disabled: boolean; link: string; linkAction: boolean;
  submit: boolean; search: boolean; toggle: boolean; text: boolean; select: boolean; secret: boolean;
  /** Money, a card or a password is involved around this control. */
  sensitive: boolean;
  /** Of these, only a sign-in; no money in sight. */
  login?: boolean;
}
