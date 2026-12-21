import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { ResolvedLocale } from '../../shared/contracts';
import type { DesktopExtensionsAPI } from '../../shared/desktop-extensions';
import type { MethodDraft, MethodProposal, MethodProposalApi } from '../../shared/method-proposals';

type OfferApi = MethodProposalApi & { onChanged(listener: () => void): () => void };

/** Her pending offers in this conversation, kept current as work changes. */
export function useMethodOffers(api: OfferApi | undefined, sessionId: string): MethodProposal[] {
  const [offers, setOffers] = useState<MethodProposal[]>([]);
  useEffect(() => {
    setOffers([]);
    if (!api?.methodProposals || !sessionId) return;
    let live = true;
    const read = () => { void api.methodProposals!(sessionId).then(items => { if (live) setOffers(items); }).catch(() => undefined); };
    read();
    const stop = api.onChanged(read);
    return () => { live = false; stop(); };
  }, [api, sessionId]);
  return offers;
}

const question = (offer: MethodProposal, zh: boolean): string => {
  if (offer.reason === 'correction') return offer.skillId
    ? (zh ? '要不要把你刚才的纠正记进我的方法里？下次就照改过的做。' : 'Shall I fold your correction into my method, so next time I do it the corrected way?')
    : (zh ? '要不要把你刚才教我的做法记下来？下次我就照着做。' : 'Shall I keep the way you just showed me, so I do it that way next time?');
  if (offer.reason === 'repeat') return zh ? '你之前也让我做过差不多的事。要不要把做法固定下来，下次直接照着做？' : 'You have asked for something like this before. Shall I keep how I do it, and follow that next time?';
  return zh ? '这件事步骤挺多的。要我把这次的做法记下来吗？下次类似的事我就照着做。' : 'That took several steps. Shall I keep how I did it, so I follow the same way next time?';
};

/** She asks once under her reply. Nothing is drafted until the owner says yes, and nothing is saved until they read and save it. */
export function MethodOffer({ offer, api, extensions, locale }: {
  offer: MethodProposal; api: MethodProposalApi; extensions: Pick<DesktopExtensionsAPI, 'saveMethod'>; locale: ResolvedLocale;
}): JSX.Element {
  const zh = locale === 'zh-CN';
  const [phase, setPhase] = useState<'ask' | 'drafting' | 'edit' | 'saving' | 'saved'>('ask');
  const [draft, setDraft] = useState<MethodDraft | null>(null), [name, setName] = useState(''), [text, setText] = useState('');
  const [cloud, setCloud] = useState(false), [error, setError] = useState<string | null>(null);
  const dismiss = () => { setError(null); void api.dismissMethod?.(offer.id).catch(() => setError(zh ? '没能确认，请稍后再试。' : 'Not confirmed; try again shortly.')); };
  const start = () => {
    if (!api.draftMethod) return;
    setPhase('drafting'); setError(null);
    void api.draftMethod(offer.id).then(value => {
      setDraft(value); setName(value.name); setText(value.text); setCloud(value.cloudAllowed); setPhase('edit');
    }).catch(() => { setPhase('ask'); setError(zh ? '这条提议已经变了，刷新一下再看。' : 'This offer changed; refresh to see it again.'); });
  };
  const save = () => {
    if (!extensions.saveMethod || !draft || !name.trim() || !text.trim()) return;
    setPhase('saving'); setError(null);
    void extensions.saveMethod({ name: name.trim(), text: text.trim(), proposalId: offer.id, enable: true, cloud: cloud && draft.cloudAllowed,
      ...(offer.taskId ? { sourceTaskId: offer.taskId } : {}),
      ...(draft.revises ? { id: draft.revises.id, expectedDigest: draft.revises.digest, expectedRevision: draft.revises.revision } : {}),
    }).then(() => setPhase('saved')).catch(() => { setPhase('edit'); setError(zh ? '没能保存。可能已有一模一样的方法，或者原方法刚被改过。' : 'Not saved. An identical method may exist, or the original just changed.'); });
  };
  if (phase === 'saved') return <div className="memory-receipt method-offer" role="status">
    <strong>{zh ? `记好了：${name.trim()}` : `Kept: ${name.trim()}`}</strong>
    <p>{zh ? '下次遇到类似的事，我会先照着它做。想改的话在 设置 → 技能。' : 'Next time something like this comes up, I will follow it. Edit it in Settings → Skills.'}</p>
  </div>;
  if (phase === 'edit' || phase === 'saving') return <form className="memory-receipt method-offer" aria-label={zh ? '记成方法' : 'Keep as a method'} onSubmit={event => { event.preventDefault(); save(); }}>
    <p>{draft?.source === 'template'
      ? (zh ? '没能自动整理好，下面是提纲。改成你想要的样子再保存。' : 'I could not draft it, so here is an outline. Edit it, then save.')
      : (zh ? '我整理成了下面这样。看看有没有不对或太私人的地方，改好再保存。' : 'Here is my draft. Check for anything wrong or too personal, then save.')}</p>
    {draft?.revises && <p>{zh ? `会更新「${draft.revises.name}」。` : `This updates "${draft.revises.name}".`}</p>}
    <label>{zh ? '名称' : 'Name'}<input required maxLength={160} value={name} disabled={phase === 'saving'} onChange={event => setName(event.target.value)} /></label>
    <label>{zh ? '做法' : 'Method'}<textarea required rows={12} maxLength={32_000} value={text} disabled={phase === 'saving'} onChange={event => setText(event.target.value)} /></label>
    {draft?.cloudAllowed
      ? <label className="check-row"><input type="checkbox" checked={cloud} disabled={phase === 'saving'} onChange={event => setCloud(event.target.checked)} />
        {zh ? '用云端模型聊天时也照着做（内容会发给那个模型）' : 'Also follow it with cloud models (the text is sent to that model)'}</label>
      : <p>{zh ? '这段对话是私密的，这个方法只给本机模型用。' : 'This conversation is private, so the method is only for models on this Mac.'}</p>}
    <div className="button-row">
      <button type="submit" disabled={phase === 'saving' || !name.trim() || !text.trim()}>{phase === 'saving' ? (zh ? '正在保存…' : 'Saving…') : (zh ? '保存' : 'Save')}</button>
      <button type="button" className="secondary" disabled={phase === 'saving'} onClick={dismiss}>{zh ? '不用了' : 'No thanks'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
  return <div className="memory-receipt method-offer" aria-label={zh ? '记成方法' : 'Keep as a method'}>
    <p>{question(offer, zh)}</p>
    <div className="button-row">
      <button type="button" disabled={phase === 'drafting' || !api.draftMethod} onClick={start}>{phase === 'drafting' ? (zh ? '正在整理…' : 'Drafting…') : (zh ? '记下来' : 'Keep it')}</button>
      <button type="button" className="secondary" disabled={phase === 'drafting'} onClick={dismiss}>{zh ? '不用了' : 'No thanks'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
