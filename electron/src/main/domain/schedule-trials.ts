import type { ChatCronCapability, ChatCronSchedule } from '../../shared/chat-cron';
import type { OwnerControls } from '../owner-controls';

/** A task that only reads and reports has shown what it does after this many results. */
export const TRIAL_RESULTS = 3;
const ANSWER_MS = 3 * 86_400_000;
const writes = (schedule: ChatCronSchedule): boolean => schedule.allowedCapabilities.includes('workspace.write');

const NOTE = /\n\n((?:（这是新任务的|（试做，|\(First result of|\(Trial run;)[^\n]*[）)])$/u;
/** The result and the app's own note under it, so a shortened message can still end with the note. */
export const splitTrialNote = (content: string): { result: string; note: string | null } => {
  const match = NOTE.exec(content);
  return match ? { result: content.slice(0, match.index), note: match[1]! } : { result: content, note: null };
};

/** A new recurring task first shows the owner what it would do. Files are written only after the owner says so. */
export class ScheduleTrials {
  constructor(private readonly controls: OwnerControls, private readonly schedules: () => readonly ChatCronSchedule[],
    private readonly cancel: (schedule: ChatCronSchedule) => Promise<unknown>, private readonly now = () => Date.now()) {}

  /** A QQ task already needed a code from the owner for its exact text. */
  async begin(schedule: ChatCronSchedule): Promise<void> {
    if (!schedule.channel) await this.controls.update(draft => { draft.trials[schedule.id] ??= { shown: 0, shownAt: null }; });
  }

  active(schedule: Pick<ChatCronSchedule, 'id'>): boolean { return this.controls.get().trials[schedule.id] !== undefined; }

  allowed(schedule: ChatCronSchedule): readonly ChatCronCapability[] {
    return this.active(schedule) ? schedule.allowedCapabilities.filter(id => id !== 'workspace.write') : schedule.allowedCapabilities;
  }

  /** Told to the model, so it does not promise a file that was never written. */
  prompt(schedule: ChatCronSchedule): string {
    return this.active(schedule) && writes(schedule)
      ? ' This is a trial run the owner will look at first: saving files is off, so put the full result in the reply and do not say anything was saved.' : '';
  }

  /** Added under the result by the app itself. */
  note(schedule: ChatCronSchedule, zh: boolean): string | null {
    const trial = this.controls.get().trials[schedule.id];
    if (!trial) return null;
    // QQ and Telegram may not decide this, so a result that also goes there says where the answer counts.
    const elsewhere = schedule.qqDelivery || schedule.telegramDelivery, where = !elsewhere ? '' : zh ? '在桌面或微信里' : ' on the desktop or in WeChat';
    if (!writes(schedule)) {
      return trial.shown > 0 ? null : zh ? `（这是新任务的第一次结果。不想要了就${where}说「停掉」。）` : `(First result of a new task. Say “stop this task”${where} if you do not want it.)`;
    }
    return zh ? `（试做，没有保存文件。满意就${where}说「以后直接做」，不要了就说「停掉」。）` : `(Trial run; no file was saved. Say “do it automatically”${where} to let it save, or “stop this task”.)`;
  }

  async shown(schedule: ChatCronSchedule): Promise<void> {
    if (!this.active(schedule)) return;
    await this.controls.update(draft => {
      const trial = draft.trials[schedule.id];
      if (!trial) return;
      trial.shown++; trial.shownAt = new Date(this.now()).toISOString();
      if (!writes(schedule) && trial.shown >= TRIAL_RESULTS) delete draft.trials[schedule.id];
    });
  }

  /** Tasks with a result the owner has seen recently and not answered, newest first. */
  waiting(): ChatCronSchedule[] {
    const { trials } = this.controls.get();
    return this.schedules().filter(item => !item.cancelledAt && trials[item.id]?.shownAt && this.now() - Date.parse(trials[item.id]!.shownAt!) < ANSWER_MS)
      .sort((left, right) => trials[right.id]!.shownAt!.localeCompare(trials[left.id]!.shownAt!));
  }

  async keep(id: string): Promise<void> { await this.controls.update(draft => { delete draft.trials[id]; }); }

  /** The owner's answer. Null when no result waits for one, so the words stay an ordinary message. */
  async answer(keep: boolean, name: string, sessionId: string | null, zh: boolean): Promise<string | null> {
    const waiting = this.waiting();
    const matches = name ? waiting.filter(item => item.title.toLowerCase().includes(name.toLowerCase()))
      : waiting.some(item => item.sessionId === sessionId) ? waiting.filter(item => item.sessionId === sessionId) : waiting;
    if (!matches.length) return null;
    if (matches.length > 1) {
      const names = matches.slice(0, 5).map(item => `「${item.title}」`).join('、');
      return zh ? `有几个任务在等你决定：${names}。请带上名字，比如「${keep ? '以后直接做' : '停掉'} ${matches[0]!.title}」。`
        : `Several tasks are waiting: ${names}. Add the name, such as “${keep ? 'do it automatically' : 'stop this task'} ${matches[0]!.title}”.`;
    }
    const task = matches[0]!;
    if (keep) {
      await this.keep(task.id);
      return zh ? `好，「${task.title}」以后直接做。` : `“${task.title}” will run by itself from now on.`;
    }
    await this.cancel(task);
    await this.keep(task.id);
    return zh ? `已停掉「${task.title}」。` : `Stopped “${task.title}”.`;
  }
}
