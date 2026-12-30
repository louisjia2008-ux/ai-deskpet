import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { LocalEngineProblem, LocalEngineStatus } from '../../shared/local-engine';
import './persona-settings.css';

const copy = {
  en: {
    title: 'Her own local model', intro: 'A model that runs inside DeskPet, on this Mac only. It wakes when you write to her and gives its memory back afterwards: within seconds in WeChat, after a minute here.',
    folder: 'Model folder', none: 'No folder chosen', choose: 'Choose folder',
    help: 'The folder holds engine/llama-server (llama.cpp) and one GGUF model in model/. To use it in WeChat, pick it under Settings → WeChat → Reply service.',
    browser: 'Let it work in her browser', browserHelp: 'She reads pages and takes each step with this model, so the pages stay on this Mac. When this is off, your chat model reads them. ',
    eyes: 'This model can also look at pictures.', noEyes: 'This model cannot look at pictures yet. For that, put the model’s mmproj file into model/ as well and choose the folder again.',
    model: 'Model', failed: 'That did not work. Try again.', setup: 'Model folder',
    state: { missing: 'The folder is not ready.', asleep: 'Ready, using no memory. It wakes with your next message.', waking: 'Waking up…', awake: 'Awake.', error: '' }, light: 'Memory is short, so she keeps only the busiest part of the model in it and answers a little slower.',
    problem: { folder: 'Choose the folder, or connect the disk it is on.', engine: 'Missing engine/llama-server.', model: 'model/ needs exactly one complete GGUF model.', start: 'The engine did not start last time. She tries again with your next message.' } satisfies Record<LocalEngineProblem, string>,
  },
  'zh-CN': {
    title: '她自己的本机模型', intro: '直接在桌宠里运行的模型，只在这台 Mac 上。你找她时才醒，用完就把内存还回来：微信里几秒后，这里是一分钟后。',
    folder: '模型文件夹', none: '还没有选择文件夹', choose: '选择文件夹',
    help: '文件夹里要有 engine/llama-server（llama.cpp），以及 model 里的一个 GGUF 模型。想在微信里用它，到“设置 → 微信通道 → 回复服务”里选。',
    browser: '让它操作她的浏览器', browserHelp: '她用这个模型看网页、一步步操作，网页内容不离开这台 Mac。关掉以后，网页由你的聊天模型来看。',
    eyes: '这个模型也能看图。', noEyes: '这个模型还看不了图。想让它看图，把这个模型的 mmproj 文件也放进 model，再选一次文件夹。',
    model: '模型', failed: '操作失败，请重试。', setup: '模型文件夹',
    state: { missing: '文件夹还没准备好。', asleep: '准备好了，现在不占内存，你下次找她时会醒。', waking: '正在醒来…', awake: '醒着。', error: '' }, light: '现在内存不宽裕，只放了模型最常用的部分，会慢一点。',
    problem: { folder: '请选择文件夹，或接上它所在的硬盘。', engine: '缺少 engine/llama-server。', model: 'model 里需要正好一个完整的 GGUF 模型。', start: '上次没能启动，你下次找她时会再试。' } satisfies Record<LocalEngineProblem, string>,
  },
} as const;

export const LocalEngineSettings = ({ locale, refresh }: { locale: 'en' | 'zh-CN'; refresh(): Promise<void> }): JSX.Element => {
  const t = copy[locale];
  const api = window.deskpet.character;
  const [status, setStatus] = useState<LocalEngineStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    // She wakes and sleeps on her own while this page is open.
    const read = (): void => { void api.getLocalEngine().then(value => { if (live) setStatus(value); }, () => { if (live) setFailed(true); }); };
    read();
    const timer = window.setInterval(read, 2_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [api]);
  const choose = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try { setStatus(await api.chooseLocalEngineFolder()); await refresh(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const setBrowser = async (on: boolean): Promise<void> => {
    setBusy(true); setFailed(false);
    try { setStatus(await api.setLocalEngineBrowser(on)); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const ready = status !== null && status.model !== null;
  const setup = <>
    <div className="persona-row">
      <label>{t.folder}<input type="text" readOnly value={status?.dir ?? ''} placeholder={t.none} /></label>
      <div className="persona-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void choose()}>{t.choose}</button></div>
    </div>
    <small>{t.help}</small>
  </>;
  return <section className="panel persona-settings" aria-label={t.title}>
    <header><div><h2>{t.title}</h2><p>{t.intro}</p></div></header>
    {status?.dir && <p role="status">{[t.state[status.state], status.light ? t.light : '', status.problem ? t.problem[status.problem] : ''].filter(Boolean).join(' ')}</p>}
    {ready && <p className="muted">{t.model}: {status.model}</p>}
    {ready && <div className="setting-row">
      <div className="setting-label"><label htmlFor="engine-browser">{t.browser}</label><p className="muted">{t.browserHelp}{status.eyes ? t.eyes : t.noEyes}</p></div>
      <span className="switch-row"><input id="engine-browser" type="checkbox" checked={status.browser} disabled={busy} onChange={event => void setBrowser(event.currentTarget.checked)} /></span>
    </div>}
    {ready ? <details className="settings-more"><summary>{t.setup}</summary>{setup}</details> : setup}
    {failed && <p role="alert">{t.failed}</p>}
  </section>;
};
