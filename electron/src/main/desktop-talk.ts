import type { ChatEvent, CompanionTalk } from '../shared';

const PAINT_MS = 60;

/** What the owner sees over her head while she answers something typed on the desktop. It repeats the chat's own
 * events for that one reply and decides nothing. */
export class DesktopTalk {
  #talk: CompanionTalk | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly runId: string, sessionId: string, private readonly show: (talk: CompanionTalk | null) => void) {
    this.#set({ sessionId, stage: 'thinking', text: '' });
  }

  observe(event: ChatEvent): void {
    const talk = this.#talk;
    if (talk === null) return;
    if (event.type === 'interaction') {
      if (event.state.runId !== this.runId) return;
      if (event.state.approval) this.#set({ ...talk, stage: 'approval' });
      else if (talk.stage === 'approval') this.#set({ ...talk, stage: 'working' });
      return;
    }
    if (!('runId' in event) || event.runId !== this.runId) return;
    if (event.type === 'progress') {
      if (event.progress.phase === 'tool' || event.progress.phase === 'recovering') this.#set({ ...talk, stage: 'working' });
      else if (event.progress.phase === 'thinking' && talk.stage === 'working') this.#set({ ...talk, stage: 'thinking' });
    } else if (event.type === 'delta' && event.text) {
      this.#talk = { ...talk, stage: 'answering', text: talk.text + event.text };
      // A provider can send a hundred pieces a second; the bubble needs to repaint only as fast as she is drawn.
      this.#timer ??= setTimeout(() => { this.#timer = null; this.show(this.#talk); }, talk.stage === 'answering' ? PAINT_MS : 0);
    }
  }

  end(): void {
    if (this.#talk === null) return;
    this.#talk = null;
    this.#clear();
    this.show(null);
  }

  #set(talk: CompanionTalk): void { this.#talk = talk; this.#clear(); this.show(talk); }
  #clear(): void { if (this.#timer !== null) clearTimeout(this.#timer); this.#timer = null; }
}
