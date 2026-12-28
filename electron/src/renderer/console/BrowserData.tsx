import { useState } from 'react';
import type { JSX } from 'react';
import type { ResolvedLocale } from '../../shared/contracts';

/** Her browser keeps its own sign-ins. This is where the owner makes it forget them. */
export const BrowserData = ({ clear, locale }: { clear(): Promise<void>; locale: ResolvedLocale }): JSX.Element => {
  const zh = locale === 'zh-CN';
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const run = async (): Promise<void> => {
    setState('busy');
    try { await clear(); setState('done'); } catch { setState('failed'); }
  };
  return <section className="browser-data"><h3>{zh ? '她的浏览器' : 'Her browser'}</h3>
    <p className="muted">{zh ? '你在她的浏览器里登录过的网站会留在那里，方便下次接着用，和 Safari、Chrome 是分开的。' : 'Sites you sign in to in her browser stay signed in there for next time, apart from Safari and Chrome.'}</p>
    <button type="button" className="secondary" disabled={state === 'busy'} onClick={() => void run()}>{zh ? '退出所有网站并清除记录' : 'Sign out everywhere and clear its data'}</button>
    {state === 'done' && <p role="status">{zh ? '已清除。' : 'Cleared.'}</p>}
    {state === 'failed' && <p role="alert">{zh ? '没清掉，再试一次。' : 'Could not clear it. Try again.'}</p>}
  </section>;
};
