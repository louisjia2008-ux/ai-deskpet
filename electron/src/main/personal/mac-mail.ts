import { execFile } from 'node:child_process';
import { ToolFailure } from '../runtime/tool-failure';

export interface MailHeader { id: string; from: string; subject: string; receivedAt: string; unread: boolean; account: string }
export interface MailMessage extends MailHeader { text: string; truncated: boolean; attachments: string[] }
export type RunProgram = (file: string, args: string[], options: { timeout: number; signal?: AbortSignal | undefined }) => Promise<string>;

const FIELD = '\u001f', RECORD = '\u001e';
const SCAN = 80;
const BODY_LIMIT = 12_000;

/* The script only ever reads. It takes numbers as arguments, so nothing the model or a sender wrote becomes script text.
 * Mail keeps one inbox per account under the shared one; both ends of each are compared because the order is not promised. */
const HANDLERS = `
on inboxes()
  tell application "Mail"
    set theBoxes to {}
    try
      set theBoxes to every mailbox of inbox
    end try
    if (count of theBoxes) is 0 then set theBoxes to {inbox}
    return theBoxes
  end tell
end inboxes
on newest(box, theWanted)
  tell application "Mail"
    set theTotal to count of messages of box
    if theTotal is 0 then return {0, 0}
    if theTotal is less than or equal to theWanted then return {1, theTotal}
    if (date received of message 1 of box) is greater than or equal to (date received of message theTotal of box) then return {1, theWanted}
    return {theTotal - theWanted + 1, theTotal}
  end tell
end newest
on accountName(box)
  try
    tell application "Mail" to return name of account of box
  end try
  return ""
end accountName
on asPlain(value)
  if value is missing value then return ""
  return value as text
end asPlain
on clip(value, theMost)
  if (length of value) is greater than theMost then return text 1 thru theMost of value
  return value
end clip
`;
export const LIST_SCRIPT = `${HANDLERS}
on run argv
  set theWanted to (item 1 of argv) as integer
  set fieldMark to character id 31
  set recordMark to character id 30
  set output to ""
  set rightNow to current date
  with timeout of 60 seconds
    repeat with box in my inboxes()
      set box to contents of box
      set {firstOne, lastOne} to my newest(box, theWanted)
      if lastOne is greater than 0 then
        set theAccount to my accountName(box)
        tell application "Mail"
          set theIds to id of messages firstOne thru lastOne of box
          set theSenders to sender of messages firstOne thru lastOne of box
          set theSubjects to subject of messages firstOne thru lastOne of box
          set theDates to date received of messages firstOne thru lastOne of box
          set theReads to read status of messages firstOne thru lastOne of box
          set theDeleted to deleted status of messages firstOne thru lastOne of box
        end tell
        repeat with i from 1 to count of theIds
          if not (item i of theDeleted) then set output to output & (item i of theIds) & fieldMark & (rightNow - (item i of theDates)) & fieldMark & (item i of theReads) & fieldMark & my asPlain(item i of theSenders) & fieldMark & my asPlain(item i of theSubjects) & fieldMark & theAccount & recordMark
        end repeat
      end if
    end repeat
  end timeout
  return output
end run`;
export const READ_SCRIPT = `${HANDLERS}
on run argv
  set wantedId to (item 1 of argv) as integer
  set theWanted to (item 2 of argv) as integer
  set theMost to (item 3 of argv) as integer
  set fieldMark to character id 31
  set rightNow to current date
  with timeout of 60 seconds
    repeat with box in my inboxes()
      set box to contents of box
      set {firstOne, lastOne} to my newest(box, theWanted)
      if lastOne is greater than 0 then
        set theAccount to my accountName(box)
        set place to 0
        tell application "Mail" to set theIds to id of messages firstOne thru lastOne of box
        repeat with i from 1 to count of theIds
          if (item i of theIds) is wantedId then
            set place to firstOne + i - 1
            exit repeat
          end if
        end repeat
        if place is greater than 0 then
          set theNames to {}
          tell application "Mail"
            set theMail to message place of box
            set {theId, theDate, theRead, theSender, theSubject, theContent} to {id of theMail, date received of theMail, read status of theMail, sender of theMail, subject of theMail, content of theMail}
            try
              set theNames to name of mail attachments of theMail
            end try
          end tell
          set theFiles to ""
          repeat with fileName in theNames
            set theFiles to theFiles & fileName & "/"
          end repeat
          set theText to my asPlain(theContent)
          return (theId as text) & fieldMark & (rightNow - theDate) & fieldMark & theRead & fieldMark & my asPlain(theSender) & fieldMark & my asPlain(theSubject) & fieldMark & theAccount & fieldMark & (length of theText) & fieldMark & theFiles & fieldMark & my clip(theText, theMost)
        end if
      end if
    end repeat
  end timeout
  return ""
end run`;

const run: RunProgram = (file, args, { timeout, signal }) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout, maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
    // Only the number is kept: the rest of the text can quote a mailbox or a sender.
    if (error) reject(Object.assign(new Error('mail.unavailable'), { number: /\((-\d+)\)\s*$/u.exec(String(stderr))?.[1], exit: error.code }));
    else resolve(stdout);
  });
});

const tidy = (text: string, max: number): string => [...text.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()].slice(0, max).join('');
const header = (fields: string[], now: number): MailHeader | null => {
  const [id = '', age = '', read = '', from = '', subject = '', account = ''] = fields;
  const seconds = Number(age.replace(',', '.'));
  if (!/^\d+$/u.test(id) || !Number.isFinite(seconds)) return null;
  return { id, from: tidy(from, 200), subject: tidy(subject, 300), receivedAt: new Date(now - seconds * 1000).toISOString(), unread: read.trim() !== 'true', account: tidy(account, 100) };
};

export class MacMail {
  constructor(private readonly program: RunProgram = run, private readonly now: () => number = Date.now) {}

  async #script(script: string, args: string[], signal?: AbortSignal, timeout = 75_000): Promise<string> {
    try { return await this.program('/usr/bin/osascript', ['-e', script, ...args], { timeout, signal }); }
    catch (error) {
      signal?.throwIfAborted();
      const number = (error as { number?: string }).number;
      throw new Error(number === '-1743' ? 'mail.denied' : 'mail.unavailable');
    }
  }

  async running(): Promise<boolean> {
    try { return /^\d+/u.test((await this.program('/usr/bin/pgrep', ['-x', 'Mail'], { timeout: 3_000 })).trim()); } catch { return false; }
  }

  /** Opens Mail out of sight when it is closed. True when it had to be opened, so its newest mail may still be on the way. */
  async #open(): Promise<boolean> {
    if (await this.running()) return false;
    await this.program('/usr/bin/open', ['-g', '-j', '-a', 'Mail'], { timeout: 15_000 }).catch(() => { throw new Error('mail.unavailable'); });
    return true;
  }

  /** The first contact makes macOS ask the owner, and they may take a while to answer. */
  async connect(): Promise<void> {
    await this.#open();
    await this.#script(LIST_SCRIPT, ['1'], undefined, 180_000);
  }

  async list(options: { limit?: number; signal?: AbortSignal; openIfClosed?: boolean } = {}): Promise<{ messages: MailHeader[]; justOpened: boolean }> {
    const justOpened = options.openIfClosed === false ? false : await this.#open();
    const output = await this.#script(LIST_SCRIPT, [String(SCAN)], options.signal);
    const now = this.now(), seen = new Set<string>();
    const messages = output.split(RECORD).flatMap(record => {
      const item = header(record.replace(/^\n/u, '').split(FIELD), now);
      if (!item || seen.has(item.id)) return [];
      seen.add(item.id);
      return [item];
    }).sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
    return { messages: messages.slice(0, options.limit ?? SCAN), justOpened };
  }

  async read(id: string, signal?: AbortSignal): Promise<MailMessage> {
    if (!/^\d{1,15}$/u.test(id)) throw new ToolFailure('tool.invalidArguments');
    await this.#open();
    const fields = (await this.#script(READ_SCRIPT, [id, String(SCAN * 2), String(BODY_LIMIT)], signal)).split(FIELD);
    const item = header(fields, this.now());
    if (!item) throw new Error('mail.missing');
    const text = fields.slice(8).join(' ').replace(/\r\n?/gu, '\n').replace(/[^\P{Cc}\n\t]|\p{Bidi_Control}/gu, '').replace(/\n{3,}/gu, '\n\n').trim();
    return { ...item, text, truncated: Number(fields[6]) > BODY_LIMIT, attachments: (fields[7] ?? '').split('/').map(name => tidy(name, 200)).filter(Boolean) };
  }
}
