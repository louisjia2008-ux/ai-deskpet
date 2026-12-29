import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { OwnerControlsAPI, OwnerControlsView } from '../../shared/owner-controls';

const copy = {
  en: {
    title: 'Settings by chat', hint: 'Just tell her, for example “don’t message me after 11 pm”, or type / in a chat for commands. Passwords, permissions and payments can only be changed here.',
    summary: 'Daily summary', summaryHint: 'What she did today, what failed and what waits for you. Sent to your WeChat, or shown on this Mac. Nothing is sent on a day without news.', time: 'Summary time',
    web: 'Ask before looking things up', webHint: 'Off: searching and reading public pages needs no approval.',
    recent: 'Recent changes', none: 'Nothing has been changed by chat yet.', undo: 'Undo', undone: 'Undone', failed: 'That did not work. Try again.',
  },
  'zh-CN': {
    title: '在聊天里改设置', hint: '直接跟她说就行，比如“晚上十一点后别找我”；也可以在聊天里打 / 看指令。密码、权限和付款只能在这里改。',
    summary: '每日小结', summaryHint: '她今天做了什么、什么没做成、什么等你决定。发到你的微信；没连微信就在这台 Mac 上提示。没事的日子不发。', time: '小结时间',
    web: '查资料前先问我', webHint: '关着时，搜索和读公开网页不用你点同意。',
    recent: '最近的改动', none: '还没有在聊天里改过设置。', undo: '撤销', undone: '已撤销', failed: '没有成功，请再试一次。',
  },
};

export const OwnerControlsSettings = ({ api, locale }: { api: OwnerControlsAPI; locale: 'en' | 'zh-CN' }): JSX.Element | null => {
  const text = copy[locale];
  const [view, setView] = useState<OwnerControlsView | null>(null), [busy, setBusy] = useState(false), [note, setNote] = useState(''), [failed, setFailed] = useState(false);
  const refresh = useCallback(() => { void api.get().then(setView).catch(() => undefined); }, [api]);
  useEffect(refresh, [refresh]);
  const act = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true); setFailed(false); setNote('');
    try { await operation(); } catch { setFailed(true); } finally { setBusy(false); }
  };
  if (view === null) return null;
  const { summary } = view;
  return <section className="owner-controls" aria-label={text.title}><h2>{text.title}</h2><p className="muted">{text.hint}</p>
    <div className="setting-row"><div className="setting-label"><label htmlFor="daily-summary">{text.summary}</label><p className="muted">{text.summaryHint}</p></div>
      <span className="switch-row">{summary.enabled && <input type="time" aria-label={text.time} value={summary.time} disabled={busy} onChange={event => {
        const { value } = event.currentTarget;
        if (/^\d{2}:\d{2}$/u.test(value)) void act(async () => setView(await api.set({ setting: 'daily-summary', value })));
      }} />}<input id="daily-summary" type="checkbox" checked={summary.enabled} disabled={busy} onChange={event => {
        const value = event.currentTarget.checked ? summary.time : 'off';
        void act(async () => setView(await api.set({ setting: 'daily-summary', value })));
      }} /></span></div>
    <div className="setting-row"><div className="setting-label"><label htmlFor="ask-before-web">{text.web}</label><p className="muted">{text.webHint}</p></div>
      <span className="switch-row"><input id="ask-before-web" type="checkbox" checked={view.askBeforeWeb} disabled={busy} onChange={event => {
        const value = event.currentTarget.checked ? 'on' : 'off';
        void act(async () => setView(await api.set({ setting: 'ask-before-web', value })));
      }} /></span></div>
    <h3>{text.recent}</h3>
    {view.changes.length === 0 ? <p className="muted">{text.none}</p> : <ul className="owner-changes">{view.changes.slice(0, 8).map(change => <li key={change.id}>
      <div><strong>{change.name}</strong><span>{change.before} → {change.after}</span>
        <time dateTime={change.at}>{new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(change.at))}</time></div>
      {change.undone ? <span className="muted">{text.undone}</span> : <button type="button" className="secondary" disabled={busy} aria-label={`${text.undo} ${change.name}`}
        onClick={() => void act(async () => { const result = await api.undo(change.id); setView(result.view); setNote(result.text); })}>{text.undo}</button>}
    </li>)}</ul>}
    {note && <p role="status" className="muted">{note}</p>}{failed && <p role="alert" className="error-banner">{text.failed}</p>}
  </section>;
};
