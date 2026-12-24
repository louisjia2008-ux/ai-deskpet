import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ConfirmButton } from './ConfirmButton';
import { DiaryCalendar } from './DiaryCalendar';
import type { CompanionPreferences, DiaryEntry, DiaryFailure, DiaryWriteOutcome } from '../../shared/companion-journal';
import './companion-diary.css';

type Draft = { original: string; text: string; revision: number };
const localDate = (): string => {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
};

export const CompanionJournalSettings = ({ zh, part }: { zh: boolean; part: 'delivery' | 'diary' }): JSX.Element | null => {
  const api = window.deskpet.journal;
  const [preferences, setPreferences] = useState<CompanionPreferences | null>(null);
  const [entries, setEntries] = useState<DiaryEntry[]>([]), [failures, setFailures] = useState<DiaryFailure[]>([]);
  const [requested, setRequested] = useState<string | null>(null), [settings, setSettings] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notice, setNotice] = useState<DiaryWriteOutcome | null>(null);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const page = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!api) return;
    let current = true;
    void Promise.all([api.preferences(), part === 'diary' ? api.list() : [], part === 'diary' ? api.failures() : []])
      .then(([prefs, diaries, missing]) => { if (current) { setPreferences(prefs); setEntries(diaries); setFailures(missing); } })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [api, part]);
  const dirty = Object.values(drafts).some(draft => draft.text !== draft.original);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: globalThis.BeforeUnloadEvent): void => { event.preventDefault(); };
    const leave = (event: globalThis.MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Element) || page.current?.contains(target) || target.closest('[role=tab][aria-selected=true]') || !target.closest('nav button, [role="tab"]')) return;
      if (!window.confirm(zh ? '离开日记页会放弃未保存的修改，继续离开？' : 'Leave the diary and discard unsaved changes?')) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', leave, true);
    return () => { window.removeEventListener('beforeunload', warn); document.removeEventListener('click', leave, true); };
  }, [dirty, zh]);

  const available = useMemo(() => new Set(entries.map(entry => entry.date)), [entries]);
  const missing = useMemo(() => new Set(failures.map(item => item.date)), [failures]);
  const today = localDate();
  const date = requested ?? entries[0]?.date ?? failures[0]?.date ?? today;
  const year = date.slice(0, 4);
  const currentYear = Number(today.slice(0, 4));
  const observedYears = [Number(year), ...[...available, ...missing].map(day => Number(day.slice(0, 4)))];
  const firstYear = Math.min(currentYear - 1, ...observedYears), lastYear = Math.max(currentYear, ...observedYears);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => String(lastYear - index).padStart(4, '0'));
  const entry = entries.find(item => item.date === date), failure = failures.find(item => item.date === date);
  const draft = drafts[date];
  const choose = (day: string): void => { setRequested(day); setSettings(false); setNotice(null); setFailed(false); };
  const chooseYear = (value: string): void => choose(entries.find(item => item.date.startsWith(value))?.date
    ?? failures.find(item => item.date.startsWith(value))?.date ?? (value === today.slice(0, 4) ? today : value + '-01-01'));
  const clearDraft = (day: string): void => setDrafts(previous => {
    const next = { ...previous }; delete next[day]; return next;
  });
  const act = async (work: () => Promise<unknown>): Promise<void> => {
    if (!api || busy) return;
    setBusy(true); setFailed(false);
    try {
      await work();
      if (part === 'diary') {
        const [diaries, recoverable] = await Promise.all([api.list(), api.failures()]);
        setEntries(diaries); setFailures(recoverable);
      }
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const configure = (patch: Partial<CompanionPreferences>): void => {
    if (preferences && api) void act(async () => setPreferences(await api.configure({ ...preferences, ...patch })));
  };
  const resultText: Record<DiaryWriteOutcome, string> = zh ? {
    full: '已存满 366 篇日记，补写需要一个空位。', written: '日记已补写。', busy: '另一篇日记正在写，请稍后再试。', unavailable: '现在无法写日记，请开启每晚写日记并在桌宠空闲时再试。',
    stale: '这次操作已过期，日期列表已刷新。', 'no-material': '这天没有仍允许云端处理的主人私聊。', failed: '补写失败，日期和原因已更新。',
  } : {
    full: 'All 366 diary slots are in use. A retry needs a free slot.', written: 'Diary written.', busy: 'Another diary is being written. Try again later.', unavailable: 'Enable the nightly diary and try again when the app is idle.',
    stale: 'This action has expired. The dates have been refreshed.', 'no-material': 'No owner chats from that day are currently allowed in the cloud.', failed: 'The retry failed. The date and reason have been updated.',
  };
  const reason = (code: string): string => {
    switch (code) {
      case 'diary.timeout': return zh ? '等待模型超时' : 'Model timed out';
      case 'diary.noCloud': return zh ? '未选中云端模型' : 'No cloud model selected';
      case 'diary.noMaterial': return zh ? '没有可用的主人私聊' : 'No eligible owner chats';
      case 'provider.modelUnavailable': return zh ? '当前模型不可用' : 'Selected model is unavailable';
      case 'provider.authentication': return zh ? '模型服务认证失败' : 'Model authentication failed';
      case 'provider.quota': return zh ? '模型服务额度不足' : 'Model quota exhausted';
      case 'provider.rateLimit': return zh ? '模型服务限流' : 'Model service rate limit reached';
      case 'diary.invalid':
      case 'diary.incomplete': return zh ? '模型未返回完整日记' : 'The model did not return a complete diary';
      case 'diary.interrupted': return zh ? '上次写入中断' : 'Writing was interrupted';
      case 'diary.contextChanged': return zh ? '素材或设置已更改' : 'Materials or settings changed';
      default: return zh ? '上次写入失败' : 'Writing failed';
    }
  };
  if (!api) return null;
  const error = failed && <p role="alert">{zh ? '操作失败，可能已在其他窗口修改。请重新打开后重试。' : 'Could not complete this operation. Reopen to refresh changes made elsewhere.'}</p>;
  if (part === 'delivery') return <section className="panel persona-settings" aria-label={zh ? '主动消息' : 'Check-in delivery'}>
    {preferences && <><label>{zh ? '主动消息发到哪里' : 'Where to send check-ins'}<select disabled={busy} value={preferences.destination} onChange={e => configure({ destination: e.target.value as CompanionPreferences['destination'] })}>
        <option value="desktop">{zh ? '桌面' : 'Desktop'}</option><option value="wechat">{zh ? '已绑定的微信私聊' : 'Bound WeChat private chat'}</option><option value="both">{zh ? '桌面和微信' : 'Desktop and WeChat'}</option></select></label>
        {preferences.destination !== 'desktop' && <label className="check-row"><input type="checkbox" disabled={busy} checked={preferences.wechatVoice} onChange={e => configure({ wechatVoice: e.target.checked })} />{zh ? '发到微信时优先用语音条（确认还没发出时才改发文字）' : 'Prefer a voice note in WeChat (text only if the voice was certainly not sent)'}</label>}</>}{error}
  </section>;
  if (!preferences) return <section className="diary-page">{error}</section>;
  const yearCount = entries.filter(item => item.date.startsWith(year)).length;
  const weekday = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { weekday: 'long', timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z'));
  return <section className="diary-page" aria-label={zh ? '日记' : 'Diary'} ref={page}>
    <section className="diary-almanac">
      <header className="diary-bar">
        <label className="diary-year">{zh ? '年份' : 'Year'}<select value={year} disabled={busy} onChange={event => chooseYear(event.target.value)}>
          {years.map(value => <option key={value}>{value}</option>)}</select></label>
        <span className="diary-legend">{zh ? `已写 ${yearCount} 天` : `${yearCount} ${yearCount === 1 ? 'day' : 'days'} with a diary`}</span>
        <button className="secondary" type="button" aria-expanded={settings} aria-controls="diary-options" onClick={() => setSettings(!settings)}>
          {zh ? '日记设置' : 'Diary settings'}{failures.length > 0 && (zh ? ` · ${failures.length} 天可补写` : ` · ${failures.length} to retry`)}</button>
      </header>
      <DiaryCalendar date={date} dates={available} failedDates={missing} zh={zh} disabled={busy} onSelect={choose} />
    </section>
    <section id="diary-options" hidden={!settings} aria-label={zh ? '日记设置' : 'Diary settings'} className="diary-options">
      <div className="diary-options-body">
        <label className="check-row"><input type="checkbox" disabled={busy} checked={preferences.diaryEnabled} onChange={event => configure({ diaryEnabled: event.target.checked })} />{zh ? '每晚写日记' : 'Write a nightly diary'}</label>
        <p>{zh ? '当前云端模型每晚用允许云端处理的主人私聊、记忆和本机 Minecraft 世界里当天的要事写日记。如果写作超时，下一晚会自动补写一次。日记加密保存在本机。编辑后的日记只用于本地模型。' : 'The current cloud model writes each night using cloud-allowed owner chats, memories and the day’s events in her local Minecraft world. If writing times out, it retries once the following night. Diaries are encrypted locally. Edited diaries are used only by local models.'}</p>
        {failures.length > 0 && <ul className="diary-failures">{failures.map(item => <li key={item.date}>
          <button type="button" className="text-button" disabled={busy} onClick={() => choose(item.date)}>{item.date}</button><span>{reason(item.code)}</span>
        </li>)}</ul>}
      </div>
    </section>
    <article className="diary-reader" aria-labelledby="diary-reading-date">
      <header className="diary-reader-heading">
        <div><h2 id="diary-reading-date">{date}</h2><span className="diary-weekday-name">{weekday}</span></div>
        {entry && !draft && <div className="diary-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => setDrafts(previous => ({ ...previous, [date]: { original: entry.text, text: entry.text, revision: entry.revision } }))}>{zh ? '编辑日记' : 'Edit diary'}</button>
          <ConfirmButton key={date + ':' + entry.revision} label={zh ? '删除日记' : 'Delete diary'} confirmLabel={zh ? `确认删除 ${date} 的日记` : `Delete the ${date} diary`} cancelLabel={zh ? '取消' : 'Cancel'} disabled={busy}
            onConfirm={() => void act(async () => { await api.remove({ date, revision: entry.revision }); setRequested(date); clearDraft(date); })} />
        </div>}
      </header>
      {entry && draft ? <>
        <textarea className="diary-editor" aria-label={zh ? '日记正文' : 'Diary text'} maxLength={6000} disabled={busy} value={draft.text}
          onChange={event => { const text = event.target.value; setDrafts(previous => ({ ...previous, [date]: { ...draft, text } })); }} />
        <div className="diary-actions"><button type="button" disabled={busy || !draft.text.trim()} onClick={() => void act(async () => {
          await api.edit({ date, revision: draft.revision, text: draft.text }); clearDraft(date);
        })}>{zh ? '保存日记' : 'Save diary'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => clearDraft(date)}>{zh ? '取消编辑' : 'Cancel editing'}</button></div>
      </> : entry ? <p className="diary-prose">{entry.text}</p> : <p className="diary-empty">{zh ? '这一天没有日记。' : 'No diary for this day.'}</p>}
      {failure && <div className="diary-recovery">
        <p>{reason(failure.code)}</p>
        <p>{zh ? '补写会用当前云端模型重新处理该日期仍获准使用的私聊和记忆。' : 'A retry sends the chats and memories still allowed for that date to the current cloud model.'}</p>
        <button className="secondary" type="button" disabled={busy || !preferences.diaryEnabled} onClick={() => void act(async () => {
          setNotice(null); setRequested(date); setNotice(await api.retry({ date, revision: failure.revision }));
        })}>{zh ? `补写 ${date}` : `Retry ${date}`}</button>
      </div>}
      {notice && <p role="status">{resultText[notice]}</p>}
      {error}
    </article>
  </section>;
};
