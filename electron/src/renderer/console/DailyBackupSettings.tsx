import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { AttentionAPI } from '../../shared/attention';
import type { DailyBackupAPI, DailyBackupError, DailyBackupStatus } from '../../shared/daily-backup';
import './daily-backup.css';

type Locale = 'en' | 'zh-CN';
const copy = {
  en: {
    title: 'Daily backup', off: 'Once a day she saves an encrypted copy of your chats, memories, diary, persona, settings and character to a place you choose, and keeps at most five. An external disk is best: then nothing is lost if this Mac breaks.',
    choose: 'Choose where', change: 'Change location', run: 'Back up now', running: 'Backing up…', show: 'Show recovery code', hide: 'Hide', copy: 'Copy', copied: 'Copied',
    enabled: 'Back up every day', never: 'No copy yet. The first one is made when the Mac is idle for two minutes.', last: (at: string, n: number, size: string) => `Last copy ${at} · ${n} kept, ${size} in all`,
    code: 'Recovery code', codeHint: 'Another Mac asks for this code to restore a backup. Without it nobody can open them, you included. Keep it on your phone or in a password manager, not only on this Mac.',
    sameDisk: 'This folder is on the same disk as her data, so one broken disk loses both. An external disk is safer.', failed: 'That did not work. Try again.',
    errors: { 'backup.folderMissing': 'The backup folder is missing. Connect the external disk, or change the location.', 'backup.noSpace': 'The backup disk is almost full.', 'backup.noPermission': 'macOS does not let DeskPet write there. Allow removable volumes in System Settings → Privacy & Security → Files and Folders.',
      'backup.tooLarge': 'Her data is larger than a backup can be.', 'backup.verifyFailed': 'The copy failed its check and was discarded. Try again; if it keeps happening, the disk is unreliable.', 'backup.failed': 'The backup did not finish. Try again.' } satisfies Record<DailyBackupError, string>,
    inside: 'Choose a folder outside DeskPet’s own data.',
  },
  'zh-CN': {
    title: '每日自动备份', off: '每天把聊天、记忆、日记、人设、设置和形象加密存一份到你选的地方，最多留 5 份。最好选外接硬盘，这样电脑坏了也能找回来。',
    choose: '选择备份位置', change: '更换位置', run: '立即备份', running: '正在备份…', show: '查看恢复码', hide: '收起', copy: '复制', copied: '已复制',
    enabled: '每天自动备份', never: '还没有备份。电脑闲置两分钟后会存第一份。', last: (at: string, n: number, size: string) => `上次备份 ${at} · 留着 ${n} 份，共 ${size}`,
    code: '恢复码', codeHint: '换电脑恢复备份时要填它。丢了谁也打不开，包括你自己。请存到手机备忘录或密码管理器里，别只存在这台 Mac 上。',
    sameDisk: '这个位置和桌宠的数据在同一块硬盘上，硬盘坏了会一起丢。换到外接硬盘更稳妥。', failed: '没有成功，请再试一次。',
    errors: { 'backup.folderMissing': '找不到备份文件夹。请接上外接硬盘，或更换位置。', 'backup.noSpace': '放备份的硬盘快满了。', 'backup.noPermission': '系统不允许桌宠写入这里。请到「系统设置 → 隐私与安全性 → 文件与文件夹」允许访问可移除的宗卷。',
      'backup.tooLarge': '资料太大，超过了备份上限。', 'backup.verifyFailed': '这份备份校验没通过，已经丢掉。请再试一次；反复出现说明硬盘不可靠。', 'backup.failed': '备份没有做成，请再试一次。' } satisfies Record<DailyBackupError, string>,
    inside: '请选桌宠数据目录以外的文件夹。',
  },
};
const size = (bytes: number): string => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

export const DailyBackupSettings = ({ api, attention, locale }: { api: DailyBackupAPI; attention?: AttentionAPI | undefined; locale: Locale }): JSX.Element | null => {
  const text = copy[locale];
  const [status, setStatus] = useState<DailyBackupStatus | null>(null), [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [code, setCode] = useState<string | null>(null), [copied, setCopied] = useState(false);
  const refresh = useCallback(() => { void api.status().then(setStatus).catch(() => undefined); }, [api]);
  useEffect(() => { refresh(); return attention?.onChanged?.(refresh); }, [attention, refresh]);
  const act = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true); setFailure('');
    try { await operation(); }
    catch (error) { setFailure(error instanceof Error && error.message.includes('backup.error.destination') ? text.inside : text.failed); }
    finally { setBusy(false); }
  };
  const choose = (): Promise<void> => act(async () => {
    const first = !status?.folder, next = await api.choose();
    if (next === null) return;
    setStatus(next);
    // Shown once without being asked for: a copy nobody can open is no backup.
    if (first) { setCode(await api.code()); setCopied(false); }
    setStatus(await api.runNow());
  });
  if (status === null) return null;
  const running = busy || status.running;
  return <section className="daily-backup" aria-label={text.title}><h2>{text.title}</h2>
    {status.folder === null ? <><p className="muted">{text.off}</p>
      <div className="button-row"><button type="button" disabled={running} onClick={() => void choose()}>{text.choose}</button></div></> : <>
      <div className="setting-row"><div className="setting-label"><label htmlFor="daily-backup">{text.enabled}</label>
        <p className="muted" role="status">{status.running ? text.running : status.lastSuccessAt ? text.last(new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(status.lastSuccessAt)), status.copies, size(status.bytes)) : text.never}</p></div>
        <span className="switch-row"><input id="daily-backup" type="checkbox" checked={status.enabled} disabled={running}
          onChange={event => { const enabled = event.currentTarget.checked; void act(async () => setStatus(await api.setEnabled(enabled))); }} /></span></div>
      <code className="path-block">{status.folder}</code>
      {status.errorCode && !status.running && <p role="alert" className="error-banner">{text.errors[status.errorCode]}</p>}
      {status.sameDisk && <p className="notice">{text.sameDisk}</p>}
      <div className="button-row"><button type="button" disabled={running} onClick={() => void act(async () => setStatus(await api.runNow()))}>{status.running ? text.running : text.run}</button>
        <button type="button" className="secondary" disabled={running} onClick={() => void choose()}>{text.change}</button>
        <button type="button" className="secondary" aria-expanded={code !== null} onClick={() => { if (code !== null) setCode(null); else void act(async () => { setCode(await api.code()); setCopied(false); }); }}>{code !== null ? text.hide : text.show}</button></div>
    </>}
    {code !== null && <div className="recovery-code"><strong>{text.code}</strong><div><code>{code}</code>
      <button type="button" className="secondary" onClick={() => void act(async () => { await navigator.clipboard.writeText(code); setCopied(true); })}>{copied ? text.copied : text.copy}</button></div><p>{text.codeHint}</p></div>}
    {failure && <p role="alert" className="error-banner">{failure}</p>}
  </section>;
};
