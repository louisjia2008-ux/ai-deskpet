import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import { CalendarDots, ChatTeardropDots, Desktop, GearSix, Globe, HandPalm, Heart, LockSimple, TelegramLogo, WechatLogo } from '@phosphor-icons/react';
import type { ProviderConfig } from '../../shared';
import { boundaryAbilities, placeAbilities, type BoundaryAbility, type BoundaryLevel, type BoundaryPlace } from '../../shared/chat-boundaries';
import { routingDestination } from '../../shared/model-routing';
import type { QqChannelStatus } from '../../shared/qq-channel';
import type { TelegramChannelStatus } from '../../shared/telegram-channel';
import type { WeChatChannelState, WeChatCloudRoute, WeChatCloudState, WeChatGroupPolicy, WeChatGroupRule, WeChatReplyFriend } from '../../shared/wechat-channel';
import './chat-boundaries.css';

const copy = {
  en: {
    title: 'Who can talk to her', intro: 'Every place she can be reached, and what she may do there.',
    only: 'Answer only me', onlyHint: 'Groups and friends get no answer for now, and what they write is not answered later either.',
    onlyOn: 'Groups and friends get no answer right now.',
    you: 'You', youHint: 'She knows you by the account you bound, not by a name or picture, so nobody can pose as you.',
    groups: 'Groups', groupsHint: 'Even you cannot change her settings or have her act from a group. Write to her privately for that.',
    friends: 'Friends', friendsHint: 'She only chats. She cannot look things up for them, or say anything about you from her memory.',
    who: 'Chat', abilities: { web: 'Looks things up', about: 'Knows about you', plans: 'Calendar and reminders', settings: 'Changes her settings', hands: 'Acts for you' } satisfies Record<BoundaryAbility, string>,
    level: { yes: 'Yes', some: 'What you picked', ask: 'Asks you first', no: 'Never' } satisfies Record<BoundaryLevel, string>,
    locked: 'Fixed in the program. Nothing written in this chat can change it.',
    desktop: 'This Mac', wechat: 'WeChat, private', qq: 'QQ, private', telegram: 'Telegram', qqGroup: (id: string) => `QQ group ${id}`,
    speaks: 'When she speaks', scale: 'How freely', web: 'May look things up',
    modes: { mentions: 'Only when @-mentioned', quiet: 'Like a member, few words', normal: 'Like a member', lively: 'Like a member, talkative', off: 'Never', custom: 'Set on the WeChat page', all: 'Every message', everyone: 'When anyone @-mentions her', owner: 'Only when I @-mention her' },
    scales: { relaxed: 'Relaxed', standard: 'Standard', strict: 'Proper' }, onMac: 'On this Mac', cloud: 'Cloud', noModel: 'No model chosen',
    joining: 'She joins in with her own model on this Mac only; the model shown here answers @-mentions.',
    remove: 'Stop answering', removeAsk: 'Stop answering this friend?', removeYes: 'Stop', cancel: 'Cancel', none: 'None yet.', add: 'Add groups or friends', failed: 'That did not work. Try again.', partial: 'Some chats could not be read just now, so this list may be incomplete.',
  },
  'zh-CN': {
    title: '谁能找她', intro: '能跟她说话的每个地方，和她在那里能做什么。',
    only: '只在和我的私聊里说话', onlyHint: '所有群和好友都先不理。这段时间他们说的话，之后也不会补回。',
    onlyOn: '现在群和好友都得不到她的回复。',
    you: '你', youHint: '她按你绑定的账号认你，不看昵称和头像，别人冒充不了。',
    groups: '群', groupsHint: '就算是你，在群里也不能让她改设置或动手。这些请私聊她。',
    friends: '好友', friendsHint: '她只陪聊，不会替他们查东西，也不会把记得的你的事告诉他们。',
    who: '对话', abilities: { web: '上网查', about: '知道你的事', plans: '日程提醒', settings: '改她的设置', hands: '替你动手' } satisfies Record<BoundaryAbility, string>,
    level: { yes: '可以', some: '只限你挑的', ask: '先问你', no: '不行' } satisfies Record<BoundaryLevel, string>,
    locked: '程序写死的，这个对话里说什么都改不了。',
    desktop: '这台 Mac', wechat: '微信私聊', qq: 'QQ 私聊', telegram: 'Telegram', qqGroup: (id: string) => `QQ 群 ${id}`,
    speaks: '什么时候说话', scale: '说话尺度', web: '可以上网查',
    modes: { mentions: '只回 @ 她的', quiet: '像群友，话少', normal: '像群友，正常', lively: '像群友，活跃', off: '不说话', custom: '在微信设置里自定义', all: '每条都回', everyone: '谁 @ 她都回', owner: '只回我的 @' },
    scales: { relaxed: '宽松', standard: '正常', strict: '正经' }, onMac: '本机', cloud: '云端', noModel: '还没选模型',
    joining: '自己插话时只用她的本机模型；这里写的模型用来回 @ 她的消息。',
    remove: '停止回复', removeAsk: '不再回复这位好友？', removeYes: '停止回复', cancel: '取消', none: '还没有。', add: '去添加群或好友', failed: '没有成功，请再试一次。', partial: '有的对话暂时读不到，这个列表可能不全。',
  },
};
type Copy = typeof copy.en;
const abilityIcons: Record<BoundaryAbility, JSX.Element> = {
  web: <Globe weight="fill" />, about: <Heart weight="fill" />, plans: <CalendarDots weight="fill" />, settings: <GearSix weight="fill" />, hands: <HandPalm weight="fill" />,
};
const channelIcons = { desktop: <Desktop weight="fill" />, wechat: <WechatLogo weight="fill" />, qq: <ChatTeardropDots weight="fill" />, telegram: <TelegramLogo weight="fill" /> };

interface View {
  wechat: WeChatChannelState | null; cloud: WeChatCloudState | null; friends: WeChatReplyFriend[];
  qq: QqChannelStatus | null; telegram: TelegramChannelStatus | null; only: boolean; partial: boolean;
}
type Model = { local: boolean; name: string } | null;

const groupMode = (policy: WeChatGroupPolicy): keyof Copy['modes'] => policy.mode === 'room' ? policy.level : ['mentions', 'off', 'all'].includes(policy.mode) ? policy.mode as 'mentions' : 'custom';
const groupPolicy = (mode: string): WeChatGroupPolicy => mode === 'quiet' || mode === 'normal' || mode === 'lively'
  ? { mode: 'room', sender: null, level: mode } : { mode: mode as 'mentions' | 'off', sender: null };

const Lights = ({ place, options, text }: { place: BoundaryPlace; options?: Parameters<typeof placeAbilities>[1]; text: Copy }): JSX.Element => {
  const abilities = placeAbilities(place, options);
  return <>{boundaryAbilities.map(ability => {
    // Looking things up in a WeChat group is the owner's choice, one line below; the rest is fixed.
    const choice = place === 'wechat-group' && ability === 'web';
    const level = abilities[ability], label = `${text.abilities[ability]}：${text.level[level]}`;
    return <span key={ability} role="cell" className="boundary-light" data-level={level === 'no' && choice ? 'off' : level} aria-label={label} title={level === 'no' && !choice ? `${label}\n${text.locked}` : label}>
      {level === 'no' && !choice ? <LockSimple aria-hidden="true" /> : abilityIcons[ability]}{(level === 'some' || level === 'ask') && <small>{text.level[level]}</small>}
    </span>;
  })}</>;
};

const Row = ({ icon, name, place, options, model, text, children }: { icon: keyof typeof channelIcons; name: string; place: BoundaryPlace;
  options?: Parameters<typeof placeAbilities>[1]; model: Model; text: Copy; children?: JSX.Element }): JSX.Element =>
  <div role="row" className="boundary-row" aria-label={name}>
    <span role="cell" className="boundary-name"><span className="boundary-channel" data-channel={icon} aria-hidden="true">{channelIcons[icon]}</span><span><strong>{name}</strong>
      <small data-local={model?.local}>{model ? `${model.local ? text.onMac : text.cloud} · ${model.name}` : text.noModel}</small></span></span>
    <Lights place={place} text={text} {...(options ? { options } : {})} />
    {children && <div role="cell" className="boundary-controls">{children}</div>}
  </div>;

export function ChatBoundaries({ locale, providers, activeId, openWeChat }: { locale: 'en' | 'zh-CN'; providers: ProviderConfig[]; activeId: string | null; openWeChat(): void }): JSX.Element {
  const text = copy[locale];
  const [view, setView] = useState<View | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(async (): Promise<void> => {
    const { wechat, qq, telegram, owner } = window.deskpet;
    let partial = false;
    const read = async <T,>(value: Promise<T> | undefined): Promise<T | null> => { try { return await value ?? null; } catch { partial = true; return null; } };
    const [state, cloud, qqState, telegramState, only] = await Promise.all([read(wechat?.getState()), read(wechat?.getCloud()), read(qq?.getState()), read(telegram?.getState()), read(owner?.getGuestsPaused())]);
    const friends = state?.configured && state.friendReplySupported ? await read(wechat?.getReplyFriends()) : [];
    setView({ wechat: state?.configured ? state : null, cloud, friends: friends ?? [], qq: qqState, telegram: telegramState, only: only === true, partial });
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (operation: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setFailed(false);
    try { await operation(); } catch { setFailed(true); }
    await load(); setBusy(false);
  };
  const model = (id: string | null | undefined, name?: string | null): Model => {
    const provider = providers.find(item => item.id === (id ?? activeId));
    return provider ? { local: routingDestination(provider) === 'local', name: name ?? provider.model } : null;
  };
  const wechatModel = (route: WeChatCloudRoute | null | undefined): Model => {
    if (!route) return view?.wechat ? { local: true, name: view.wechat.reply.model } : null;
    const provider = view?.cloud?.providers.find(item => item.id === route.providerId);
    return provider ? { local: provider.local, name: route.model ?? provider.model } : null;
  };
  const head = (label: string): JSX.Element => <div role="row" className="boundary-head"><span role="columnheader">{label}</span>{boundaryAbilities.map(ability =>
    <span key={ability} role="columnheader">{text.abilities[ability]}</span>)}</div>;
  if (view === null) return <section className="chat-boundaries" aria-busy="true"><h2>{text.title}</h2></section>;
  const { wechat, cloud, friends, qq, telegram, only } = view;
  const guests = (wechat?.groups.length ?? 0) + friends.length + (qq?.groups.length ?? 0) > 0;
  return <section className="chat-boundaries" aria-busy={busy}><h2>{text.title}</h2><p className="muted">{text.intro}</p>
    {view.partial && <p className="notice" role="status">{text.partial}</p>}{failed && <p className="error-banner" role="alert">{text.failed}</p>}
    {guests && window.deskpet.owner && <div className="setting-row"><div className="setting-label"><label htmlFor="only-me">{text.only}</label><p className="muted">{only ? text.onlyOn : text.onlyHint}</p></div>
      <span className="switch-row"><input id="only-me" type="checkbox" checked={only} disabled={busy} onChange={event => { const { checked } = event.currentTarget; void act(() => window.deskpet.owner!.setGuestsPaused(checked)); }} /></span></div>}

    <h3>{text.you}</h3><p className="muted">{text.youHint}</p>
    <div role="table" aria-label={text.you} className="boundary-table">{head(text.who)}
      <Row icon="desktop" name={text.desktop} place="desktop" model={model(null)} text={text} />
      {wechat && <Row icon="wechat" name={text.wechat} place="wechat" options={{ memories: cloud?.assistant.memories ?? 'all' }} model={wechatModel(cloud?.settings.private)} text={text} />}
      {qq?.bound && <Row icon="qq" name={text.qq} place="qq" model={model(qq.providerId, qq.model)} text={text} />}
      {telegram?.bound && <Row icon="telegram" name={text.telegram} place="telegram" options={{ memoryAllowed: telegram.memoryAllowed }} model={model(telegram.providerId, telegram.model)} text={text} />}
    </div>

    <h3>{text.groups}</h3><p className="muted">{text.groupsHint}</p>
    {!wechat?.groups.length && !qq?.groups.length ? <p className="muted">{text.none}</p> : <div role="table" aria-label={text.groups} className="boundary-table" data-paused={only}>{head(text.who)}
      {wechat?.groups.map(group => {
        const rule: WeChatGroupRule = cloud?.groupRules[group.id] ?? { level: 'standard', extra: '', web: false }, mode = groupMode(group.policy);
        const setRule = (change: Partial<WeChatGroupRule>) => void act(() => window.deskpet.wechat!.configureGroupRule({ groupId: group.id, rule: { ...rule, ...change } }));
        return <Row key={group.id} icon="wechat" name={group.title} place="wechat-group" options={{ web: rule.web }} model={wechatModel(cloud?.settings.groups[group.id])} text={text}><>
          <label>{text.speaks}<select value={mode} disabled={busy} onChange={event => { const { value } = event.target; void act(() => window.deskpet.wechat!.configureGroup({ groupId: group.id, policy: groupPolicy(value) })); }}>
            {(['mentions', 'quiet', 'normal', 'lively', 'off'] as const).map(value => <option key={value} value={value} disabled={value !== 'mentions' && value !== 'off' && wechat.roomPolicySupported !== true}>{text.modes[value]}</option>)}
            {(mode === 'custom' || mode === 'all') && <option value={mode} disabled>{text.modes[mode]}</option>}
          </select></label>
          <label>{text.scale}<select value={rule.level} disabled={busy || !cloud} onChange={event => setRule({ level: event.target.value as WeChatGroupRule['level'] })}>
            {(['relaxed', 'standard', 'strict'] as const).map(value => <option key={value} value={value}>{text.scales[value]}</option>)}</select></label>
          <label className="boundary-check"><input type="checkbox" checked={rule.web} disabled={busy || !cloud} onChange={event => setRule({ web: event.currentTarget.checked })} />{text.web}</label>
          {group.policy.mode === 'room' && <small className="muted">{text.joining}</small>}
        </></Row>;
      })}
      {qq?.groups.map(group => <Row key={group.id} icon="qq" name={text.qqGroup(group.groupId)} place="qq-group" model={model(qq.providerId, qq.model)} text={text}>
        <label>{text.speaks}<select value={group.openToMembers ? 'everyone' : 'owner'} disabled={busy} onChange={event => { const { value } = event.target; void act(() => window.deskpet.qq!.setGroupOpen(group.id, value === 'everyone')); }}>
          <option value="everyone">{text.modes.everyone}</option><option value="owner">{text.modes.owner}</option></select></label>
      </Row>)}
    </div>}

    <h3>{text.friends}</h3><p className="muted">{text.friendsHint}</p>
    {friends.length === 0 ? <p className="muted">{text.none}</p> : <div role="table" aria-label={text.friends} className="boundary-table" data-paused={only}>{head(text.who)}
      {friends.map(friend => <Row key={friend.id} icon="wechat" name={friend.title} place="wechat-friend" model={wechatModel(cloud?.settings.friends?.[friend.id])} text={text}>
        {removing === friend.id ? <span role="group" aria-label={text.removeAsk}>{text.removeAsk} <button type="button" className="danger" disabled={busy} onClick={() => void act(async () => { await window.deskpet.wechat!.removeReplyFriend(friend.id); setRemoving(null); })}>{text.removeYes}</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setRemoving(null)}>{text.cancel}</button></span>
          : <button type="button" className="text-button" disabled={busy} onClick={() => setRemoving(friend.id)}>{text.remove}</button>}
      </Row>)}
    </div>}
    {wechat && <button type="button" className="secondary" onClick={openWeChat}>{text.add}</button>}
  </section>;
}
