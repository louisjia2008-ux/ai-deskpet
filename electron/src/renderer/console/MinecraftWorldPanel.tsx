import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import type { MinecraftWorldAPI, MinecraftWorldReply, MinecraftWorldRequest, MinecraftWorldSnapshot } from '../../shared/minecraft-world';
import { isMinecraftMapUrl, minecraftMapUrl } from '../../shared/minecraft-world';
import { minecraftEventDay, minecraftWorldTimeline } from '../../shared/minecraft-world-events';
import { MinecraftPlanProgress } from './MinecraftDedicatedPanel';
import { Bed, Bread, ClockCounterClockwise, CloudRain, CloudLightning, Eye, HeartStraight, HouseLine, Lightning, MapTrifold, MoonStars, Pause, Play, Sun, X } from '@phosphor-icons/react';
import { MinecraftWorkshops } from './MinecraftWorkshops';
import { MinecraftMineProfile } from './MinecraftMineProfile';
import { houseTitle, MinecraftHouse } from './MinecraftHouse';
import { MinecraftAtlas } from './MinecraftAtlas';
import { CompanionPixel, MinecraftSurface } from './MinecraftSurface';
import { decodeSurface } from './world-terrain';
import './minecraft-world-panel.css';

const clock = (time: number): string => `${String(Math.floor(((time + 6000) % 24000) / 1000)).padStart(2, '0')}:${String(Math.floor(time % 1000 * 60 / 1000)).padStart(2, '0')}`;
const quick: { label: string; short: string; icon: JSX.Element; request: MinecraftWorldRequest }[] = [
  { label: '在她附近打雷', short: '打雷', icon: <Lightning />, request: { action: 'prepare', operation: 'lightning', target: 'near_her' } },
  { label: '给她食物', short: '给食物', icon: <Bread />, request: { action: 'prepare', operation: 'give', target: 'her', item: 'bread', count: 16, delivery: 'direct' } },
  { label: '在她附近放一个村庄', short: '放村庄', icon: <HouseLine />, request: { action: 'prepare', operation: 'structure', target: 'near_her', kind: 'village_plains' } },
];

/** Plain words for each feeling; the bar's colour follows whether high is good or bad. */
function needRows(needs: NonNullable<NonNullable<MinecraftWorldSnapshot['life']>['needs']>) {
  const word = (value: number, words: [string, string, string]) => value < 0.34 ? words[0] : value < 0.67 ? words[1] : words[2];
  return [
    { label: '肚子', value: 1 - needs.hunger, good: 1, word: word(needs.hunger, ['饱饱的', '有点饿', '很饿']) },
    { label: '精神', value: 1 - needs.rest, good: 1, word: word(needs.rest, ['精神', '有点困', '想睡觉']) },
    { label: '安全', value: 1 - needs.safety, good: 1, word: word(needs.safety, ['安心', '有点紧张', '有危险']) },
    { label: '心情', value: needs.mood, good: 1, word: word(1 - needs.mood, ['开心', '还好', '低落']) },
    { label: '想你', value: needs.missOwner, good: 0, word: word(needs.missOwner, ['刚见过', '有点想你', '很想你']) },
  ];
}

function FullMap({ url, api, children }: { url: string; api: MinecraftWorldAPI; children: JSX.Element }): JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const [reload, setReload] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    // squaremap refreshes missing tiles every 15 seconds. Reopen once after the initial render.
    const refresh = setTimeout(() => setReload(n => n + 1), 4500);
    const deadline = setTimeout(() => {
      active = false;
      clearTimeout(timer);
      setPhase('failed');
    }, 15_000);
    const check = async () => {
      const ready = await api.mapReady?.().catch(() => false);
      if (!active) return;
      if (ready) { clearTimeout(refresh); clearTimeout(deadline); setPhase('ready'); }
      else timer = setTimeout(() => { void check(); }, 400);
    };
    void check();
    return () => { active = false; clearTimeout(refresh); clearTimeout(deadline); clearTimeout(timer); };
  }, [api, attempt, url]);
  return <>
    {phase !== 'ready' && children}
    {phase !== 'failed' && <iframe key={`${attempt}-${reload}`} title="她的世界地图" src={url} sandbox="allow-scripts allow-same-origin"
      style={{ visibility: phase === 'ready' ? 'visible' : 'hidden' }} />}
    {phase !== 'ready' && <div className="mc-map-loading" role="status">{phase === 'loading' ? '正在加载大地图…' : <>
      大地图暂时没加载出来<button className="secondary" onClick={() => { setPhase('loading'); setAttempt(n => n + 1); }}>重试</button>
    </>}</div>}
  </>;
}

/** "铁剑 · 盾牌，下一件铁镐（还差 2 块铁）" */
export function gearLine(gear: { owned: string[]; next: { name: string; ingots: number } | null }, ingots: number): string {
  const have = gear.owned.length ? gear.owned.join(' · ') : '还没有铁装备';
  if (!gear.next) return have + '，整套铁装备已经做齐';
  const short = gear.next.ingots - ingots;
  return `${have}，下一件${gear.next.name}（${short > 0 ? `还差 ${short} 块铁` : '铁够了，回家就能做'}）`;
}

export function MinecraftWorldPanel({ api = window.deskpet.minecraftWorld }: { api?: MinecraftWorldAPI }): JSX.Element {
  const [state, setState] = useState<MinecraftWorldSnapshot | null>(null);
  // The map the owner opened, tied to that world. Derived rather than reset by an effect,
  // so a late effect can never collapse a map the owner has just opened.
  const [openedMap, setOpenedMap] = useState<{ worldId: string | undefined; url: string } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<NonNullable<MinecraftWorldReply['preview']> | null>(null), [second, setSecond] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [stationary, setStationary] = useState(false);
  const [limit, setLimit] = useState(8);
  const revision = useRef(0);
  const [mode, setMode] = useState<'surface' | 'section' | 'atlas' | { homeOf: string } | null>(null);
  const [focus, setFocus] = useState<{ worldId: string; point: { x: number; z: number }; serial: number }>();
  const section = state?.status?.surface?.section;
  const home = state?.running && state.status?.herOnline && state.status.dimension === 'minecraft:overworld'
    ? state.life?.supplies?.home : undefined;
  const homeOf = home?.blocks?.length && home.stage > 0 ? state?.status?.worldId : undefined;
  const layer = mode && typeof mode === 'object' ? mode.homeOf === homeOf ? 'home' : 'surface'
    : !section ? 'surface' : mode ?? (state?.status?.dimension === 'minecraft:the_nether' ? 'section' : 'surface');
  const encoded = layer === 'section' ? section : state?.status?.surface?.tiles;
  const cells = useMemo(() => encoded ? decodeSurface(encoded) : null, [encoded]);
  const dialog = useRef<ComponentRef<'dialog'>>(null);
  useEffect(() => {
    if (!preview || !dialog.current || dialog.current.open) return;
    if (typeof dialog.current.showModal === 'function') dialog.current.showModal();
    else dialog.current.open = true;
  }, [preview]);
  useEffect(() => {
    if (!api || busy) return;
    let active = true, reading = false;
    let timer: ReturnType<typeof setTimeout>;
    let stillSince = 0;
    let anchor: NonNullable<MinecraftWorldSnapshot['status']> | null = null;
    let lastFull = 0, last: MinecraftWorldSnapshot | null = null;
    let reconnectUntil = Date.now() + 20_000;
    const refresh = async () => {
      if (reading || !active || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      const ticket = revision.current;
      try {
        let next: MinecraftWorldSnapshot | null = null;
        if (last?.running && last.status?.herOnline && last.status.surface && Date.now() - lastFull < 10_000) {
          const frame = await api.request({ action: 'state' });
          if (frame.ok && frame.state?.herOnline && frame.state.surface && frame.state.worldId === last.status.worldId) {
            next = { ...last, status: frame.state, mapUrl: minecraftMapUrl(frame.state), activity: frame.activity ?? last.activity, life: frame.life ?? null };
          }
        }
        if (!next && active && ticket === revision.current) { next = await api.getState(); lastFull = Date.now(); }
        if (next && active && ticket === revision.current) {
          const point = next.running && next.status?.herOnline && next.status.surface ? next.status : null;
          if (point) reconnectUntil = Date.now() + 20_000;
          if (!point || !anchor || anchor.worldId !== point.worldId || anchor.dimension !== point.dimension ||
              Math.hypot(point.position.x - anchor.position.x, point.position.z - anchor.position.z, point.position.y - anchor.position.y) >= 1) {
            anchor = point;
            stillSince = Date.now();
          }
          setStationary(Boolean(point && Date.now() - stillSince >= 30_000));
          last = next; setReadError(null); setState(next);
        }
      } catch (failure) {
        last = null; anchor = null;
        if (active && ticket === revision.current) setState(prev => prev ? { ...prev,
          status: prev.status ? { ...prev.status, herOnline: false, ownerOnline: false } : null,
          activity: '正在重新连接她的世界。', error: '连接中断，稍后会自动重试。', life: null, plan: null } : null);
        if (active && !lastFull) setReadError(failure instanceof Error ? failure.message : '暂时看不到世界，请稍后再试。');
      } finally {
        reading = false;
        // A world can be up before its resident has joined. A cached map
        // is still offline, but poll briefly at live speed for her arrival.
        const live = last?.running && last.status?.surface && last.status.herOnline;
        const joining = last?.running && !last.status?.herOnline && Date.now() < reconnectUntil;
        if (active && !document.hidden) timer = setTimeout(() => { void refresh(); }, live || joining ? 1200 : 10_000);
      }
    };
    const visible = () => {
      anchor = null;
      clearTimeout(timer);
      if (!document.hidden) { lastFull = 0; reconnectUntil = Date.now() + 20_000; void refresh(); }
    };
    void refresh(); document.addEventListener('visibilitychange', visible);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [api, busy]);
  const perform = async (input: MinecraftWorldRequest) => {
    if (!api || busy) return;
    revision.current++; setBusy(true); setError(null);
    try {
      const result = await api.request(input);
      if (!result.ok) throw new Error(result.error ?? '这次没能完成，请稍后再试。');
      setPreview(result.preview ?? null); setSecond(false);
      // Returning to the non-busy state triggers a full refresh.
    } catch (failure) { setError(failure instanceof Error ? failure.message : '这次没能完成，请稍后再试。'); }
    finally { setBusy(false); }
  };
  const pause = async () => {
    if (!api || busy || !state) return; revision.current++; setBusy(true); setError(null);
    try { setState(await api.setPaused(state.running)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '世界暂时无法保存，请稍后再试。'); }
    finally { setBusy(false); }
  };
  if (!api) return <section className="panel"><p>这里还没有连接到她的世界。</p></section>;
  if (!state) return <section className="panel" aria-live="polite"><p>{readError ?? '正在看看她的世界……'}</p></section>;
  const online = state.running && state.status?.herOnline === true;
  const supplies = online ? state.life?.supplies : undefined;
  const owner = state.running && state.status?.ownerOnline === true;
  const expanded = online && openedMap !== null && openedMap.worldId === state.status?.worldId;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timeline = minecraftWorldTimeline(state.events.slice(-limit), minecraftEventDay(new Date().toISOString(), timezone), timezone);
  const mapUrl = isMinecraftMapUrl(state.mapUrl) ? state.mapUrl : null;
  const status = state.status, surface = status?.surface;
  const captured = surface?.at ?? state.mapImage?.at;
  const dimension = status?.dimension === 'minecraft:overworld' ? '主世界' : status?.dimension === 'minecraft:the_nether' ? '下界'
    : status?.dimension === 'minecraft:the_end' ? '末地' : status?.dimension;
  const night = status && status.gameTime >= 12542 && status.gameTime < 23460;
  const Weather = surface?.weather === 'thunder' ? CloudLightning : surface?.weather === 'rain' ? CloudRain : night ? MoonStars : Sun;
  const plan = state.plan, logs = state.life?.logs;
  const finished = plan && ['expired', 'completed', 'cancelled', 'failed'].includes(plan.status);
  const activity = (state.running ? state.activity : '世界已暂停，等你回来再继续。').split('（');
  const pauseHint = state.running ? '暂停时会先保存。再次打开，她会从原来的地方继续。' : '继续运行她的世界';
  return <section className="minecraft-world" aria-label="她的世界">
    {(error || state.error) && <p className="error-banner" role="alert">{error ?? state.error}</p>}
    <div className="minecraft-world-layout">
      <section className="minecraft-world-map panel" aria-label="世界地图">
        {(section || homeOf) && !expanded && <div className="mc-layers">
          <div>{([['surface','地表'], ['section','室内与地下'], ['atlas','探索足迹']] as const).map(([key,label]) =>
            (key === 'surface' || section) && <button key={key} aria-pressed={key === layer} onClick={() => { setMode(key); setFocus(undefined); }}>{label}</button>)}
            {homeOf && <button aria-pressed={layer === 'home'} onClick={() => setMode({ homeOf })}>她的家</button>}</div>
          <small>{layer === 'home' ? '上次回家勘查' : layer === 'atlas' ? '圆点是她走过的地方' : layer === 'section' ? '跟随她所在的高度' : '北 ↑'}</small>
        </div>}
        <div className="minecraft-world-map-view" data-expanded={expanded}>
          {expanded && status ? <FullMap key={status.worldId} url={openedMap.url} api={api}>
            {section ? <MinecraftAtlas api={api} status={status} online={online} workshops={supplies?.workshops}
              showTrail={false} focus={{ x: Math.floor(status.position.x), z: Math.floor(status.position.z) }} /> : cells ? <MinecraftSurface section={layer === 'section'} status={status} cells={cells} online={online} workshops={supplies?.workshops} />
              : state.mapImage ? <img className="minecraft-world-map-photo" src={state.mapImage.dataUrl} alt="上次看到的世界地图" />
                : <div className="minecraft-world-map-empty"><MapTrifold size={48} weight="duotone" /></div>}
          </FullMap>
            : layer === 'home' && home ? <MinecraftHouse home={home} key={homeOf} />
            : layer === 'atlas' && status ? <MinecraftAtlas key={status.worldId + ':' + (focus?.serial ?? 0)}
              api={api} status={status} online={online} workshops={supplies?.workshops}
              focus={online && focus?.worldId === status.worldId ? focus?.point : undefined} /> : <>
            {cells && status ? <MinecraftSurface key={status.worldId + status.dimension + layer} section={layer === 'section'} status={status} cells={cells} online={online} workshops={supplies?.workshops} />
              : state.mapImage ? <img className="minecraft-world-map-photo" src={state.mapImage.dataUrl} alt="上次看到的世界地图" />
                : <div className="minecraft-world-map-empty"><MapTrifold size={48} weight="duotone" />
                  <strong>{online ? '暂时没有地表画面' : state.running ? '等待她进入世界' : '世界已暂停'}</strong>
                  <small>{online ? '打开大地图，看看她所在的地方。' : '等她上线后，这里会显示她身边的地形。'}</small></div>}
            {status && <div className="mc-map-clock"><Weather size={18} weight="fill" aria-label={surface?.weather === 'rain' ? '下雨' : surface?.weather === 'thunder' ? '雷雨' : night ? '夜晚' : '白天'} />
              第 {status.gameDay} 天 <span>{clock(status.gameTime)}</span></div>}
            {status && cells && <div className="mc-map-location"><span>{dimension}</span>
              <code>X {Math.floor(status.position.x)}{'  '}Y {Math.floor(status.position.y)}{'  '}Z {Math.floor(status.position.z)}</code></div>}
          </>}
          {!expanded && layer !== 'home' && <button className="mc-open-map" aria-label="看看她的世界" title="打开完整世界地图" disabled={!online || !mapUrl}
              onClick={() => { if (mapUrl) setOpenedMap({ worldId: status?.worldId, url: mapUrl }); }}><MapTrifold size={17} />大地图</button>}
        </div>
        <div className="mc-action-bar">
          {expanded && <button className="secondary" onClick={() => setOpenedMap(null)}><X size={15} />收起</button>}
          <button disabled={busy || !owner || !online} title={owner ? '在游戏中跟着她看' : '先用主人的名字进入游戏，就能跟着她看。'}
            onClick={() => { void perform({ action: 'watch' }); }}><Eye size={18} />看她</button>
          <div className="minecraft-world-shortcuts" aria-label="上帝的小帮忙">{quick.map(item =>
            <button key={item.label} aria-label={item.label} title={item.label} disabled={busy || !online}
              onClick={() => { void perform(item.request); }}>{item.icon}{item.short}</button>)}</div>
        </div>
        {layer !== 'home' && (!online || !cells) && <div className="mc-map-caption">
          {!online && <span>{state.running ? '她暂时不在线，回来后就能继续看。' : '世界已暂停，保留着上次的画面。'}</span>}
          {captured && <span>{online ? '上次看到' : '保留的画面'} · <time dateTime={captured}>{new Date(captured).toLocaleString()}</time></span>}
        </div>}
      </section>
      <aside className="minecraft-world-details panel" aria-label="她的近况">
        <header><span className="mc-portrait"><CompanionPixel /></span><div><h2>她的近况</h2>
          <span className="mc-presence" data-live={online}>{online ? '在线' : state.running ? '暂时离开' : '已暂停'}</span></div>
          <button role="switch" title={pauseHint} aria-label="暂停她的世界" aria-checked={!state.running} disabled={busy}
            className="mc-pause" onClick={() => { void pause(); }}>{state.running ? <Pause weight="fill"/> : <Play weight="fill"/>}{state.running ? '暂停' : '继续'}</button>
        </header>
        <div className="mc-activity"><strong>{activity[0]}</strong>{activity[1] && <span>{activity.slice(1).join('（').replace(/）。?$/u, '')}</span>}
          {supplies?.focus && <span>最近在忙 · {supplies.focus.name}（{supplies.focus.why}）</span>}
          {logs && <span className="mc-log-goal">背包里的原木 <b>{logs.current} / {logs.target}</b></span>}
          {online && stationary && <span>最近 30 秒都在这个位置附近</span>}
        </div>
        {supplies?.mine && status?.dimension === 'minecraft:overworld'
          && <MinecraftMineProfile mine={supplies.mine} key={'mine:' + status.worldId}
            seeBelow={section && !expanded && layer !== 'section' ? () => setMode('section') : undefined} />}
        {supplies?.workshops?.length ? <MinecraftWorkshops lines={supplies.workshops}
          locate={status?.worldId && section ? line => {
            setFocus(prev => ({ worldId: status.worldId!, point: { x: line.position.x, z: line.position.z }, serial: (prev?.serial ?? 0) + 1 }));
            setOpenedMap(null); setMode('atlas');
          } : undefined} /> : null}
        {online && status?.hut && <div className="mc-hut"><strong>小屋施工</strong>
          <label>墙体 <progress max={30} value={status.hut.walls} />{status.hut.walls}/30</label>
          <label>屋顶 <progress max={25} value={status.hut.roof} />{status.hut.roof}/25</label>
          <span>{status.hut.door ? '门已装好' : '等待装门'}</span>
        </div>}
        {status && <div className="mc-vitals">
          <div><HeartStraight weight="fill" /><span>血量</span><b>{Number(status.health.toFixed(1))}<small> / 20</small></b></div>
          <div><Bread weight="fill" /><span>饱食度</span><b>{status.food}<small> / 20</small></b></div>
        </div>}
        {state.life?.needs && <div className="minecraft-world-needs" aria-label="她现在的感觉">
          {needRows(state.life.needs).map(row => <div key={row.label} className="minecraft-world-need">
            <span>{row.label}</span><meter min={0} max={1} low={0.34} high={0.67} optimum={row.good} value={row.value} aria-label={row.label} /><small>{row.word}</small>
          </div>)}
        </div>}
        {supplies && <details className="mc-supplies" key={status?.worldId}>
          <summary>{supplies.provisions
            ? <>即食 {supplies.provisions.ready} · 生肉和鱼 {supplies.provisions.raw} · 铁锭 {supplies.ingots}</>
            : <>随身食物 {supplies.food} 份 · 铁锭 {supplies.ingots} 块</>}</summary>
          <dl>
            <div><dt>随身面包</dt><dd>{supplies.bread} 个</dd></div>
            {supplies.provisions && <>
              <div><dt>小麦 / 干草块</dt><dd>{supplies.provisions.wheat} / {supplies.provisions.bales}</dd></div>
              <div><dt>上次巡田</dt><dd>{supplies.provisions.growing === null ? '暂无记录' : supplies.provisions.growing + ' 株'}</dd></div>
            </>}
            {supplies.bedding && <div><dt>同色羊毛 / 线</dt><dd>{supplies.bedding.matchingWool} / {supplies.bedding.string}</dd></div>}
            <div><dt>存箱面包账面数</dt><dd>{supplies.storedBread === null ? '暂无记录' : supplies.storedBread + ' 个'}</dd></div>
            <div><dt>粗铁 / 漏斗</dt><dd>{supplies.rawIron} / {supplies.hoppers}</dd></div>
            {supplies.gear && <div><dt>装备</dt><dd>{gearLine(supplies.gear, supplies.ingots)}</dd></div>}
            <div><dt>收割庄稼</dt><dd>{supplies.harvests} 次</dd></div>
            <div><dt>睡过的夜晚</dt><dd>{supplies.nights} 晚</dd></div>
            <div><dt>死亡</dt><dd>{supplies.deaths} 次</dd></div>
          </dl>
          <small>{supplies.bedding && '做床要凑齐 3 份同色羊毛，4 根线能合成 1 份白羊毛。'}存粮只记她自己存取的面包。收割、睡眠和死亡按这个世界累计。</small>
        </details>}
        {status?.home && status.home.dimension === status.dimension && <div className="mc-bed-line"><Bed size={17} />她的床
          <span>相距 {Math.round(Math.hypot(status.home.position.x - status.position.x, status.home.position.z - status.position.z))} 格</span></div>}
        {home && <div className="mc-home-next">
          <div><HouseLine size={17} />{houseTitle(home)}<span>{home.width} × {home.depth} 格</span></div>
          <small>{home.next}</small>
        </div>}
        {state.life && !state.life.home && !status?.hut && <small className="muted">她还没有自己的家，白天会去攒材料盖一间小屋。</small>}
        {!owner && <small className="mc-watch-hint">先用主人的名字进入游戏，就能跟着她看。</small>}
      </aside>
    </div>
    {plan && <details key={plan.planId} className="panel mc-construction" open={!finished}>
      <summary>{finished ? '上次施工' : '当前施工'}</summary>
      <MinecraftPlanProgress plan={plan} />
    </details>}
    {preview && <dialog ref={dialog} className="minecraft-world-confirm" aria-label="确认这次改变" onCancel={event => { event.preventDefault(); if (!busy) setPreview(null); }}>
      <h2>{second ? '再确认一次' : '要这样做吗？'}</h2><p>{preview.description}</p>
      {busy && <p role="status">正在准备这片地方，可能需要等一会儿。</p>}
      {error && <p role="alert">{error}</p>}
      {second && <p>雷电会直接打在她身上，也可能让她受伤。</p>}
      <div className="button-row"><button className="secondary" disabled={busy} onClick={() => { setPreview(null); setSecond(false); }}>算了</button>
        <button disabled={busy} onClick={() => {
          if (preview.requiresSecondConfirmation && !second) setSecond(true);
          else void perform({ action: 'confirm', token: preview.token, ...(second ? { secondConfirmation: true } : {}) });
        }}>{second ? '确认直接打在她身上' : '确认'}</button></div>
    </dialog>}
    <section className="panel mc-history" aria-label="今天的时间线"><header><ClockCounterClockwise size={19} weight="bold"/><h2>今天的时间线</h2></header>
      {timeline.length ? <ol className="minecraft-world-timeline">{timeline.reverse().map(entry =>
        <li key={entry.event.id}><time dateTime={entry.event.at}>{entry.label}</time><p>{entry.event.description}{entry.event.count && entry.event.count > 1 ? `（共 ${entry.event.count} 次）` : ''}</p></li>)}
      </ol> : <p className="muted">今天的故事还没开始。她经历的小事会慢慢出现在这里。</p>}
      {state.events.length > limit && <button className="text-button" onClick={() => setLimit(v => v + 30)}>查看更早的记录</button>}
    </section>
  </section>;
}
