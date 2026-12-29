import { randomUUID } from 'node:crypto';
import type { ReplyPlace } from '../../shared/reply-effort';
import type { OwnerControls, SettingChange } from '../owner-controls';

type Text = { zh: string; en: string };
export interface OwnerSetting {
  id: string;
  name: Text;
  /** Other words the owner may use for it. */
  words?: readonly string[];
  /** direct: applied at once and easy to undo. confirm: she says what will change and waits for a yes. */
  tier: 'direct' | 'confirm';
  /** What can be written, for a person. */
  options: Text;
  /** The current value in its canonical form, or null while it cannot be read or changed. */
  read(): string | null | Promise<string | null>;
  /** A canonical value for the owner's words, or null when they do not name one. */
  parse(text: string): string | null | Promise<string | null>;
  show?(value: string, zh: boolean): string | Promise<string>;
  /** Worth knowing before saying yes. */
  warning?(value: string, zh: boolean): string;
  apply(value: string): Promise<void>;
}

export type SettingOutcome =
  | { status: 'applied' | 'unchanged' | 'needs-owner-confirmation'; text: string }
  | { status: 'unknown-setting' | 'unknown-value' | 'unavailable'; text: string };

interface Pending { setting: string; before: string; after: string; expiresAt: number }
const CONFIRM_MS = 10 * 60_000;
/** A bare 撤销 means the thing just done, not something from last week. */
const RECENT_UNDO_MS = 10 * 60_000;
const fold = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[\s「」“”"'的]+/gu, '');

/** Settings the owner can change by saying so. Everything here goes through the same functions as the settings pages;
 * secrets, permissions, payments and backups have no entry, so no wording can reach them. */
export class OwnerSettings {
  readonly #pending = new Map<string, Pending>();
  constructor(private readonly controls: OwnerControls, private readonly entries: () => Promise<OwnerSetting[]>, private readonly now = () => Date.now()) {}

  async find(name: string): Promise<OwnerSetting | undefined> { return (await this.#match(name))?.entry; }
  async match(name: string): Promise<{ id: string; exact: boolean } | null> {
    const found = await this.#match(name);
    return found ? { id: found.entry.id, exact: found.exact } : null;
  }

  async #match(name: string): Promise<{ entry: OwnerSetting; exact: boolean } | null> {
    const wanted = fold(name);
    if (!wanted) return null;
    const names = (entry: OwnerSetting) => [entry.id, entry.name.zh, entry.name.en, ...entry.words ?? []].map(fold);
    const entries = await this.entries();
    const exact = entries.find(entry => names(entry).includes(wanted));
    if (exact) return { entry: exact, exact: true };
    const partial = entries.filter(entry => names(entry).some(item => item.includes(wanted) || (item.length > 1 && wanted.includes(item))));
    return partial.length === 1 ? { entry: partial[0]!, exact: false } : null;
  }

  async list(zh: boolean): Promise<Array<{ id: string; name: string; value: string; options: string; asksFirst: boolean }>> {
    const rows = await Promise.all((await this.entries()).map(async entry => {
      const value = await Promise.resolve(entry.read()).catch(() => null);
      return value === null ? null : { id: entry.id, name: entry.name[zh ? 'zh' : 'en'], value: await this.#show(entry, value, zh),
        options: entry.options[zh ? 'zh' : 'en'], asksFirst: entry.tier === 'confirm' };
    }));
    return rows.filter(row => row !== null);
  }

  /** `trusted`: the owner typed the change themself, or nothing but their own words led to it. */
  async change(name: string, words: string, input: { place: ReplyPlace; key: string; zh: boolean; typed: boolean; trusted: boolean; guard?: () => void }): Promise<SettingOutcome> {
    const { zh } = input, entry = await this.find(name);
    if (!entry) return { status: 'unknown-setting', text: zh ? '没有这一项。发送 /set 查看能改的设置。' : 'There is no such setting. Send /set for the list.' };
    const before = await entry.read(), label = entry.name[zh ? 'zh' : 'en'];
    if (before === null) return { status: 'unavailable', text: zh ? `「${label}」现在读不到，没有改。` : `“${label}” cannot be read right now; nothing changed.` };
    const after = await entry.parse(words.trim());
    if (after === null) return { status: 'unknown-value', text: (zh ? `「${label}」可以写：` : `“${label}” accepts: `) + entry.options[zh ? 'zh' : 'en'] };
    if (after === before) return { status: 'unchanged', text: zh ? `「${label}」本来就是${await this.#show(entry, before, zh)}。` : `“${label}” is already ${await this.#show(entry, before, zh)}.` };
    const from = await this.#show(entry, before, zh), to = await this.#show(entry, after, zh);
    if (!input.typed && (entry.tier === 'confirm' || !input.trusted)) {
      this.#pending.set(input.key, { setting: entry.id, before, after, expiresAt: this.now() + CONFIRM_MS });
      return { status: 'needs-owner-confirmation', text: this.#question(entry, after, from, to, zh)
        + (zh ? '还没改，回复「改吧」就改。' : 'Nothing has changed yet; reply “go ahead” to change it.') };
    }
    input.guard?.();
    return { status: 'applied', text: await this.#apply(entry, before, after, input.place, zh) };
  }

  /** A value already in its canonical form, chosen with a command of its own such as /effort or /model. */
  async set(id: string, value: string, place: ReplyPlace): Promise<void> {
    const entry = (await this.entries()).find(item => item.id === id), before = await entry?.read();
    if (!entry || before === null || before === undefined) throw new Error('settings.unavailable');
    if (before !== value) await this.#apply(entry, before, value, place, true);
  }

  /** The question to put on an approval card, or null when the change needs none (or would change nothing). */
  /** Undoing is a change too: her undo of one that matters, or in a turn with someone else's words, is asked about. */
  async undoQuestion(trusted: boolean, zh: boolean): Promise<string | null> {
    const last = this.latest(), entry = last && await this.find(last.setting);
    if (!last || !entry || (trusted && entry.tier === 'direct')) return null;
    const name = entry.name[zh ? 'zh' : 'en'], to = await this.#show(entry, last.before, zh);
    return zh ? `要撤销刚才的改动，把「${name}」改回${to}吗？` : `Undo the last change and set “${name}” back to ${to}?`;
  }

  async question(name: string, words: string, trusted: boolean, zh: boolean): Promise<string | null> {
    const entry = await this.find(name);
    if (!entry || (entry.tier === 'direct' && trusted)) return null;
    const before = await entry.read(), after = before === null ? null : await entry.parse(words.trim());
    if (before === null || after === null || before === after) return null;
    return this.#question(entry, after, await this.#show(entry, before, zh), await this.#show(entry, after, zh), zh).trim();
  }

  pending(key: string): boolean {
    const item = this.#pending.get(key);
    if (item && item.expiresAt <= this.now()) this.#pending.delete(key);
    return this.#pending.has(key);
  }

  /** The owner's yes or no to the last question asked in this place. Null when none is waiting. */
  async answer(key: string, yes: boolean, place: ReplyPlace, zh: boolean): Promise<string | null> {
    if (!this.pending(key)) return null;
    const item = this.#pending.get(key)!;
    this.#pending.delete(key);
    if (!yes) return zh ? '好，不改了。' : 'All right, nothing changed.';
    const entry = (await this.entries()).find(candidate => candidate.id === item.setting);
    // What was agreed to is this exact change. If the setting moved meanwhile, ask again.
    if (!entry || await entry.read() !== item.before) return zh ? '这项设置刚才变过了，没有改。想改的话再跟我说一次。' : 'That setting changed meanwhile, so I left it. Tell me again if you still want it.';
    return this.#apply(entry, item.before, item.after, place, zh);
  }

  latest(): SettingChange | undefined { return this.controls.get().changes.filter(change => !change.undone).at(-1); }
  recentlyChanged(): boolean { const last = this.latest(); return last !== undefined && this.now() - Date.parse(last.at) < RECENT_UNDO_MS; }

  async undo(zh: boolean, id?: string): Promise<string> {
    const change = id === undefined ? this.latest() : this.controls.get().changes.find(item => item.id === id && !item.undone);
    const entry = change && (await this.entries()).find(candidate => candidate.id === change.setting);
    if (!change || !entry) return zh ? '没有可以撤销的设置改动。' : 'There is no setting change to undo.';
    const label = entry.name[zh ? 'zh' : 'en'];
    if (await entry.read() !== change.after) return zh ? `「${label}」后来又改过，没有动它。` : `“${label}” was changed again later, so I left it.`;
    await entry.apply(change.before);
    await this.controls.update(draft => { const item = draft.changes.find(candidate => candidate.id === change.id); if (item) item.undone = true; });
    return zh ? `已撤销：「${label}」改回${await this.#show(entry, change.before, zh)}。` : `Undone: “${label}” is ${await this.#show(entry, change.before, zh)} again.`;
  }

  async changes(zh: boolean): Promise<Array<{ id: string; name: string; before: string; after: string; at: string; undone: boolean }>> {
    const entries = await this.entries();
    return Promise.all([...this.controls.get().changes].reverse().flatMap(change => {
      const entry = entries.find(item => item.id === change.setting);
      return entry ? [(async () => ({ id: change.id, name: entry.name[zh ? 'zh' : 'en'], before: await this.#show(entry, change.before, zh),
        after: await this.#show(entry, change.after, zh), at: change.at, undone: change.undone }))()] : [];
    }));
  }

  #question(entry: OwnerSetting, after: string, from: string, to: string, zh: boolean): string {
    const warning = entry.warning?.(after, zh) ?? '';
    return zh ? `要把「${entry.name.zh}」从${from}改成${to}吗？${warning}` : `Change “${entry.name.en}” from ${from} to ${to}? ${warning}`;
  }

  async #show(entry: OwnerSetting, value: string, zh: boolean): Promise<string> { return entry.show ? await entry.show(value, zh) : value; }

  async #apply(entry: OwnerSetting, before: string, after: string, place: ReplyPlace, zh: boolean): Promise<string> {
    await entry.apply(after);
    await this.controls.update(draft => { draft.changes.push({ id: randomUUID(), setting: entry.id, before, after, at: new Date(this.now()).toISOString(), place, undone: false }); });
    const label = entry.name[zh ? 'zh' : 'en'], from = await this.#show(entry, before, zh), to = await this.#show(entry, after, zh);
    return zh ? `已把「${label}」从${from}改成${to}。说「撤销」可以改回来。` : `“${label}” changed from ${from} to ${to}. Say “undo” to change it back.`;
  }
}

const ON = /^(?:开|开启|打开|启用|恢复|on|yes|true|enable|enabled|1)$/iu, OFF = /^(?:关|关闭|关掉|停|停用|暂停|off|no|false|disable|disabled|0)$/iu;
export const onOff = (text: string): 'on' | 'off' | null => ON.test(text.trim()) ? 'on' : OFF.test(text.trim()) ? 'off' : null;
export const showOnOff = (value: string, zh: boolean): string => zh ? (value === 'on' ? '开' : '关') : value;
export const onOffOptions: Text = { zh: '开 或 关', en: 'on or off' };

const digits = '零一二三四五六七八九';
/** 十一 → 11, 二十三 → 23, 两 → 2 */
const arabic = (text: string): string => text.replace(/[〇零一二两三四五六七八九十]+/gu, word => {
  const plain = word.replace('两', '二').replace(/〇/gu, '零'), [tens, ones] = plain.split('十');
  if (!plain.includes('十')) return [...plain].map(character => digits.indexOf(character)).join('');
  return String((tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0));
});

/** 23:00, 23点, 晚上十一点半, 11pm → HH:MM */
export function clockTime(raw: string): string | null {
  const text = arabic(raw.normalize('NFKC').trim().toLowerCase());
  const match = /^(凌晨|早上|上午|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*(?:[:：点时]\s*(半|\d{1,2})?\s*分?)?\s*(am|pm)?$/u.exec(text);
  if (!match) return null;
  let hour = Number(match[2]);
  const minute = match[3] === '半' ? 30 : Number(match[3] ?? 0);
  const late = match[4] === 'pm' || ['下午', '傍晚', '晚上', '夜里'].includes(match[1] ?? '') || (match[1] === '中午' && hour < 11);
  if (late && hour < 12 && !(match[1] === '夜里' && hour < 6)) hour += 12;
  if ((match[4] === 'am' || match[1] === '凌晨' || (match[1] === '晚上' && Number(match[2]) === 12)) && hour === 12) hour = 0;
  return hour > 23 || minute > 59 ? null : `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function clockRange(raw: string): { start: string; end: string } | null {
  const parts = raw.normalize('NFKC').split(/\s*(?:-|–|—|~|到|至|to)\s*/iu).filter(Boolean);
  if (parts.length !== 2) return null;
  const start = clockTime(parts[0]!), end = clockTime(parts[1]!);
  return start && end && start !== end ? { start, end } : null;
}
