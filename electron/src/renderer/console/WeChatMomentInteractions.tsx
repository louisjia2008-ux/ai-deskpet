import { useEffect, useId, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { ResolvedLocale } from '../../shared';
import { wechatMomentCommentSchema } from '../../shared/wechat-social';
import type { WeChatMomentInteraction, WeChatMomentInteractionResult, WeChatSocialAPI, WeChatSocialMoment } from '../../shared/wechat-social';

const copy = {
  'zh-CN': {
    title: '好友朋友圈', automation: '自动互动', likes: '自动点赞', comments: '自动评论',
    limits: '桌宠用自己的微信号互动，只看开启后出现的好友动态。每 30 分钟最多选一条，每天最多三条，免打扰时段暂停。',
    commentModel: '自动评论由微信回复设置中的本机模型撰写。', save: '保存自动互动设置', saving: '正在保存…', saved: '自动互动设置已保存。',
    settingsLoading: '正在读取自动互动设置…', settingsLoadError: '未能读取自动互动设置。', settingsRetry: '重新读取设置',
    refreshAuto: '刷新自动互动状态', lastAttempt: '上次自动互动', likeResult: '点赞', commentResult: '评论',
    outcomes: { sent: '已完成', already: '此前已完成', unavailable: '未能核对动态', uncertain: '结果待确认', skipped: '已跳过', 'model-error': '模型未生成评论' },
    settingsUnavailable: '自动互动服务暂不可用。已开启的项目仍可关闭。', saveError: '未能保存。请刷新自动互动状态，核对设置后重试。',
    manual: '手动互动', scope: '可选择近 24 小时内已同步、带文字的好友动态。点赞和评论会以桌宠的微信号发出。',
    load: '读取好友动态', refresh: '刷新动态', loading: '正在读取…', empty: '近 24 小时没有可互动的文字动态。',
    loadError: '未能读取朋友圈。请确认虚拟机中的微信已登录，再刷新动态。', truncated: '这里只显示部分近期动态。',
    select: '选择要互动的动态', images: (n: number) => `${n} 张图片`,
    like: '点赞', liked: '已点赞', comment: '评论内容', send: '发表评论', working: '正在核对微信中的动态…',
    likeSent: '已为这条动态点赞。', likeAlready: '这条动态已经点过赞。',
    commentSent: '评论已发表。', commentAlready: '这条评论已经发表过了。',
    unavailable: '未能核对这条动态。请刷新列表并重新选择。',
    uncertain: '微信中的操作结果待确认。请先在虚拟机中查看这条动态。',
  },
  en: {
    title: 'Friends’ Moments', automation: 'Automatic interactions', likes: 'Automatically like posts', comments: 'Automatically comment',
    limits: 'DeskPet uses its own WeChat account for new posts after you enable interactions. It selects at most one post every 30 minutes and up to three a day. Quiet hours pause automatic interactions.',
    commentModel: 'The local model selected for WeChat replies writes automatic comments.', save: 'Save automatic interactions', saving: 'Saving…', saved: 'Automatic interactions saved.',
    settingsLoading: 'Reading automatic interaction settings…', settingsLoadError: 'Could not read automatic interaction settings.', settingsRetry: 'Reload settings',
    refreshAuto: 'Refresh automation status', lastAttempt: 'Last automatic interaction', likeResult: 'Like', commentResult: 'Comment',
    outcomes: { sent: 'completed', already: 'already completed', unavailable: 'post unavailable', uncertain: 'outcome unconfirmed', skipped: 'skipped', 'model-error': 'model could not write a comment' },
    settingsUnavailable: 'Automatic interactions are unavailable. You can still switch them off.', saveError: 'Could not save. Refresh the automation status and check the settings before trying again.',
    manual: 'Manual interactions', scope: 'Select a synced post with text from the past 24 hours. Likes and comments use DeskPet’s WeChat account.',
    load: 'Load posts', refresh: 'Refresh posts', loading: 'Loading…', empty: 'No recent text posts are available to interact with.',
    loadError: 'Could not read Moments. Check that WeChat is signed in inside the virtual machine, then refresh the posts.', truncated: 'Only some recent posts are shown.',
    select: 'Choose a post', images: (n: number) => `${n} ${n === 1 ? 'image' : 'images'}`,
    like: 'Like', liked: 'Liked', comment: 'Comment text', send: 'Post comment', working: 'Checking the post in WeChat…',
    likeSent: 'You liked this post.', likeAlready: 'You already liked this post.',
    commentSent: 'Comment posted.', commentAlready: 'This comment was already posted.',
    unavailable: 'Could not verify this post. Refresh the list and select it again.',
    uncertain: 'The outcome is unconfirmed. Check the post in the WeChat virtual machine.',
  },
};

type Interaction = (input: WeChatMomentInteraction) => Promise<WeChatMomentInteractionResult | null>;

export function MomentAutomation({ api, locale, disabled }: { api: WeChatSocialAPI; locale: ResolvedLocale; disabled: boolean }): JSX.Element {
  const t = copy[locale];
  const id = useId();
  const [settings, setSettings] = useState<Awaited<ReturnType<WeChatSocialAPI['getMomentAutomation']>> | null>(null);
  const [draft, setDraft] = useState({ likes: false, comments: false });
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<'settingsLoading' | 'settingsLoadError' | 'saving' | 'saveError' | 'saved' | null>('settingsLoading');
  useEffect(() => {
    let current = true;
    setStatus('settingsLoading');
    void api.getMomentAutomation().then(value => {
      if (current) {
        setSettings(value);
        setDraft({ likes: value.likes, comments: value.comments });
        setStatus(null);
      }
    }).catch(() => { if (current) { setSettings(null); setStatus('settingsLoadError'); } });
    return () => { current = false; };
  }, [api, revision]);

  const locked = disabled || status === 'saving' || status === 'settingsLoading' || settings === null;
  const changed = settings && (draft.likes !== settings.likes || draft.comments !== settings.comments);
  const save = async (): Promise<void> => {
    if (locked || !settings) return;
    setStatus('saving');
    try {
      await api.setMomentAutomation({ ...draft, editToken: settings.editToken });
      setSettings({ ...settings, ...draft });
      setStatus('saved');
    } catch {
      setStatus('saveError');
    }
  };

  return <section className="wechat-cloud-route" aria-labelledby={id}>
    <h4 id={id}>{t.automation}</h4>
    <p>{t.limits}</p>
    {settings && <>
      {!settings.available && <p className="muted">{t.settingsUnavailable}</p>}
      {(['likes', 'comments'] as const).map(key => <label key={key} className="wechat-option">
        <input type="checkbox" checked={draft[key]} disabled={locked || (!settings.available && !settings[key])}
          aria-describedby={key === 'comments' ? `${id}-model` : undefined}
          onChange={event => { setDraft({ ...draft, [key]: event.target.checked }); setStatus(null); }} />{t[key]}
      </label>)}
      <small id={`${id}-model`} className="muted">{t.commentModel}</small>
      <div className="button-row">
        <button type="button" disabled={locked || !changed} onClick={() => void save()}>{status === 'saving' ? t.saving : t.save}</button>
        <button type="button" className="secondary" disabled={locked || (!!changed && status !== 'saveError')} onClick={() => setRevision(value => value + 1)}>{t.refreshAuto}</button>
      </div>
      {settings.lastAttempt && <p className="muted">{t.lastAttempt} · {new Date(settings.lastAttempt.at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
        {settings.lastAttempt.like && <> · {t.likeResult} {t.outcomes[settings.lastAttempt.like]}</>}
        {settings.lastAttempt.comment && <> · {t.commentResult} {t.outcomes[settings.lastAttempt.comment]}</>}
      </p>}
    </>}
    {status === 'settingsLoadError' && <button type="button" className="secondary" disabled={disabled} onClick={() => setRevision(value => value + 1)}>{t.settingsRetry}</button>}
    {status && status !== 'saving' && <p role={status === 'settingsLoadError' || status === 'saveError' ? 'alert' : 'status'}>{t[status]}</p>}
  </section>;
}

function MomentCard({ post, locale, name, selected, select, disabled, interact }: {
  post: WeChatSocialMoment; locale: ResolvedLocale; name: string; selected: boolean; select(): void; disabled: boolean; interact: Interaction;
}): JSX.Element {
  const t = copy[locale];
  const [comment, setComment] = useState('');
  const [liked, setLiked] = useState(false);
  const [feedback, setFeedback] = useState<'likeSent' | 'likeAlready' | 'commentSent' | 'commentAlready' | 'unavailable' | 'uncertain' | 'working' | null>(null);
  const blocked = feedback === 'unavailable' || feedback === 'uncertain';
  const locked = disabled || blocked;
  const parsed = wechatMomentCommentSchema.safeParse(comment);
  const act = async (input: WeChatMomentInteraction): Promise<void> => {
    if (!selected || locked) return;
    setFeedback('working');
    const result = await interact(input);
    if (!result) { setFeedback(null); return; }
    if (result.status === 'unavailable' || result.status === 'uncertain') { setFeedback(result.status); return; }
    if (input.action === 'like') {
      setLiked(true);
      setFeedback(result.status === 'sent' ? 'likeSent' : 'likeAlready');
    } else {
      setComment('');
      setFeedback(result.status === 'sent' ? 'commentSent' : 'commentAlready');
    }
  };

  return <article className="wechat-group wechat-moment">
    <label className="wechat-moment-choice">
      <input type="radio" name={name} checked={selected} disabled={disabled} onChange={select} />
      <span>
        <strong>{post.author}</strong>
        <time dateTime={new Date(post.at).toISOString()}>{new Date(post.at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}</time>
        <span className="wechat-moment-text">{post.text}</span>
        {post.images > 0 && <small className="muted">{t.images(post.images)}</small>}
      </span>
    </label>
    {selected && <div className="stack-form">
      <button type="button" className="secondary" disabled={locked || liked} onClick={() => void act({ id: post.id, action: 'like' })}>
        {liked ? t.liked : t.like}
      </button>
      <label>{t.comment}<input type="text" maxLength={120} value={comment} disabled={locked} onChange={event => {
        setComment(event.target.value);
        setFeedback(null);
      }} /></label>
      <button type="button" disabled={locked || !parsed.success} onClick={() => {
        if (parsed.success) void act({ id: post.id, action: 'comment', comment: parsed.data });
      }}>{t.send}</button>
      {feedback && <p role={blocked ? 'alert' : 'status'} className={blocked ? 'error-banner' : 'muted'}>{t[feedback]}</p>}
    </div>}
  </article>;
}

export function WeChatMomentInteractions({ api, locale, disabled }: {
  api: WeChatSocialAPI; locale: ResolvedLocale; disabled: boolean;
}): JSX.Element {
  const t = copy[locale];
  const id = useId();
  const active = useRef(false);
  const [busy, setBusy] = useState<'load' | 'interact' | null>(null);
  const [feed, setFeed] = useState<Awaited<ReturnType<WeChatSocialAPI['listSocialMoments']>> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const locked = disabled || busy !== null;

  const load = async (): Promise<void> => {
    if (disabled || active.current) return;
    active.current = true;
    setBusy('load');
    setFeed(null);
    setSelected(null);
    setLoadError(false);
    try {
      setFeed(await api.listSocialMoments());
    } catch {
      setLoadError(true);
    } finally {
      active.current = false;
      setBusy(null);
    }
  };
  const interact: Interaction = async input => {
    if (disabled || active.current || selected !== input.id) return null;
    active.current = true;
    setBusy('interact');
    try {
      return await api.interactMoment(input);
    } catch {
      return { status: 'uncertain' };
    } finally {
      active.current = false;
      setBusy(null);
    }
  };

  return <section className="wechat-policy wechat-groups" aria-labelledby={id}>
    <h3 id={id}>{t.title}</h3>
    <MomentAutomation api={api} locale={locale} disabled={locked} />
    <h4>{t.manual}</h4>
    <p>{t.scope}</p>
    <button type="button" className="secondary" disabled={locked} onClick={() => void load()}>
      {busy === 'load' ? t.loading : feed || loadError ? t.refresh : t.load}
    </button>
    {loadError && <p role="alert" className="error-banner">{t.loadError}</p>}
    {feed?.posts.length === 0 && <p role="status">{t.empty}</p>}
    {feed && feed.posts.length > 0 && <div className="wechat-groups" role="group" aria-label={t.select}>
      {feed.posts.map(post => <MomentCard key={post.id} name={id} post={post} selected={selected === post.id} select={() => setSelected(post.id)}
        disabled={locked} interact={interact} locale={locale} />)}
    </div>}
    {feed?.truncated && <small className="muted">{t.truncated}</small>}
  </section>;
}
