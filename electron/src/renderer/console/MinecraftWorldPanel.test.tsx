import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { gearLine, MinecraftWorldPanel } from './MinecraftWorldPanel';
import { MinecraftHouseDrawing } from './MinecraftHouseDrawing';
import type { MinecraftWorldAPI, MinecraftWorldSnapshot } from '../../shared/minecraft-world';

function fixture(patch: Partial<MinecraftWorldSnapshot> = {}) {
  let state: MinecraftWorldSnapshot = { running: true, status: { worldId: '11111111-1111-4111-8111-111111111111',
    ownerOnline: true, herOnline: true, health: 18, food: 16, gameDay: 31, gameTime: 6000, dimension: 'minecraft:overworld', position: { x: 0, y: 64, z: 0 } },
    activity: '她在照顾花园。', events: [], mapUrl: 'http://127.0.0.1:38271/', mapImage: { dataUrl: 'data:image/png;base64,AAAA', at: '2026-12-08T08:00:00Z' }, error: null, ...patch };
  const api = { getState: vi.fn(async () => state), request: vi.fn(async input => input.action === 'prepare'
    ? { requestId: 'test', ok: true, preview: { token: 'test', description: '在她附近给 16 个面包。', requiresSecondConfirmation: false } }
    : { requestId: 'test', ok: true }), setPaused: vi.fn(async paused => {
      state = { ...state, running: !paused }; return state;
    }) } satisfies MinecraftWorldAPI;
  return { api, state };
}
afterEach(cleanup);
test('shows the flat adobe roof, its fired clay colours and the compact gallery', async () => {
  const { api } = fixture({ life: { home: true, needs: null, supplies: {
    food: 5, bread: 3, storedBread: 6, rawIron: 0, ingots: 0, hoppers: 0, harvests: 12, nights: 16, deaths: 0,
    home: { stage: 4, style: 'terrace', width: 7, depth: 7, wing: 'right', next: '下一步 · 添置窗边粮仓', target: 5,
      progress: null, position: { x: 2, y: 66, z: 8 }, blocks: [
        [1, 1, 2, 1, 'chest'], [0, 4, 0, 3, 'red_terracotta'], [4, 5, 4, 3, 'white_terracotta'], [6, 2, 3, 4, 'crafting_table'],
      ] },
  } } });
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: '她的家' }));
  const panel = screen.getByRole('region', { name: '小屋翻新记录' });
  expect(panel).toHaveTextContent('陶土台院');
  expect(panel).toHaveTextContent('7 × 7 格');
  expect(panel).not.toHaveTextContent('坡屋顶');
  fireEvent.click(screen.getByRole('button', { name: /屋顶晒台/ }));
  expect(panel).toHaveTextContent('5 × 7 格');
  expect(panel.querySelector('[data-block="red_terracotta"] [fill="#b34e3b"]')).toBeTruthy();
  expect(panel.querySelector('[data-block="white_terracotta"] [fill="#eed5bd"]')).toBeTruthy();
  expect(panel.querySelector('[data-block="crafting_table"]')).toBeNull();
});

test('replays the covered workshop before the grain barrel and keeps its full footprint', async () => {
  const { api } = fixture({ life: { home: true, needs: null, supplies: {
    food: 5, bread: 3, storedBread: 8, rawIron: 0, ingots: 0, hoppers: 0, harvests: 20, nights: 14, deaths: 0,
    home: { stage: 5, style: 'hip', width: 9, depth: 7, wing: 'right', next: '上次盘点 · 小麦 38 份 · 麦种 24 粒', target: 5,
      progress: null, position: { x: -3, y: 64, z: -17 }, blocks: [
        [1, 1, 2, 1, 'chest'], [8, 2, 3, 4, 'crafting_table'], [8, 2, 1, 5, 'barrel'],
        [8, 2, 2, 5, 'oak_fence'], [8, 3, 1, 5, 'glass'], [8, 3, 2, 5, 'glass'],
        [5, 0, 0, 4, 'grass_block'], [5, 1, 0, 4, 'wildflowers'], [5, 1, 4, 4, 'pink_petals'],
      ] },
  } } });
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: '她的家' }));
  const panel = screen.getByRole('region', { name: '小屋翻新记录' });
  expect(panel).toHaveTextContent('上次盘点 · 小麦 38 份 · 麦种 24 粒');
  expect(panel.querySelectorAll('[data-phase="5"]')).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: /工作露台/ }));
  expect(panel).toHaveTextContent('9 × 7 格');
  expect(panel.querySelectorAll('[data-phase="5"]')).toHaveLength(0);
  expect(panel.querySelector('[data-block="crafting_table"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /窗边粮仓/ }));
  fireEvent.click(screen.getByRole('button', { name: '向右转动小屋' }));
  fireEvent.click(screen.getByRole('button', { name: '查看室内' }));
  expect(panel.querySelectorAll('[data-block="glass"]')).toHaveLength(2);
  expect(panel.querySelector('[data-block="barrel"]')).toBeTruthy();
  expect(panel.querySelector('[data-block="oak_fence"]')).toBeTruthy();
  expect(panel.querySelector('[data-block="wildflowers"] title')).toHaveTextContent('野花');
  expect(panel.querySelector('[data-block="pink_petals"] title')).toHaveTextContent('粉红花簇');
  fireEvent.click(screen.getByRole('button', { name: /落脚小屋/ }));
  expect(panel.querySelector('[data-block="wildflowers"]')).toBeNull();
  expect(api.request).not.toHaveBeenCalled();
});

test('shows her inspected home, cuts away the near walls and filters by completed stages without a world action', async () => {
  const { api } = fixture({ life: { home: true, needs: null, supplies: {
    food: 4, bread: 2, storedBread: 3, rawIron: 1, ingots: 5, hoppers: 0, harvests: 8, nights: 12, deaths: 0,
    home: { stage: 3, style: 'gable', width: 5, depth: 7, wing: null, next: '先攒够口粮', target: 4,
      progress: null, position: { x: 0, y: 65, z: 0 }, blocks: [
        [2, 1, 0, 1, 'oak_door'], [1, 1, 2, 1, 'white_bed'], [2, 3, 1, 1, 'oak_planks'],
        [0, 1, -2, 2, 'cobblestone'], [2, 5, 0, 3, 'birch_log'], [2, 1, 2, 3, 'light_gray_carpet'],
      ] },
  } } });
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: '她的家' }));
  const model = () => screen.getByRole('img', { name: /她的家/ });
  const blocks = () => [...model().querySelectorAll('[data-block]')].map(e => e.getAttribute('data-block')).sort();
  expect(blocks()).toEqual(['birch_log', 'cobblestone', 'light_gray_carpet', 'oak_door', 'oak_planks', 'white_bed']);
  expect(screen.getByRole('button', { name: /工作露台/ })).toBeDisabled();
  const before = model().getAttribute('viewBox');
  fireEvent.click(screen.getByRole('button', { name: '向右转动小屋' }));
  expect(model().getAttribute('viewBox')).not.toBe(before);
  fireEvent.click(screen.getByRole('button', { name: '向左转动小屋' }));
  fireEvent.click(screen.getByRole('button', { name: '查看室内' }));
  expect(blocks()).toEqual(['cobblestone', 'light_gray_carpet', 'white_bed']);
  expect(model().querySelector('[data-block="light_gray_carpet"] title')).toHaveTextContent('淡灰色地毯');
  fireEvent.click(screen.getByRole('button', { name: '查看室内' }));
  fireEvent.click(screen.getByRole('button', { name: /落脚小屋/ }));
  expect(blocks()).toEqual(['oak_door', 'oak_planks', 'white_bed']);
  expect(screen.getByText('5 × 5 格')).toBeVisible();
  expect(api.request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('switch'));
  await waitFor(() => expect(screen.queryByRole('button', { name: '她的家' })).toBeNull());
  expect(screen.queryByRole('img', { name: /她的家/ })).toBeNull();
  expect(screen.getByRole('button', { name: '看看她的世界' })).toBeDisabled();
});

test('the pillow turns with the surveyed bed head and disappears if the bed breaks', () => {
  const draw = (angle: number, foot = 'brown_bed') => <MinecraftHouseDrawing angle={angle} inside stage={1}
    blocks={[[1, 1, 2, 1, foot], [1, 1, 3, 1, 'brown_bed']]} />;
  const { container, rerender } = render(draw(35));
  const pillow = () => container.querySelector('[data-bed-part="head"] [data-pillow]');
  expect(pillow()).toBeInTheDocument();
  expect(container.querySelector('[data-bed-part="head"] title')).toHaveTextContent('棕色床头');
  expect(container.querySelector('[data-bed-part="foot"] [data-pillow]')).toBeNull();
  const before = pillow()?.getAttribute('transform');
  rerender(draw(215));
  expect(pillow()).toBeInTheDocument();
  expect(pillow()?.getAttribute('transform')).not.toEqual(before);
  rerender(draw(215, 'oak_planks'));
  expect(container.querySelector('[data-pillow]')).toBeNull();
});

test('an old house without a survey has a status but no made-up model', async () => {
  const { api } = fixture({ life: { home: true, needs: null, supplies: {
    food: 4, bread: 2, storedBread: 3, rawIron: 1, ingots: 5, hoppers: 0, harvests: 0, nights: 0, deaths: 0,
    home: { stage: 1, style: null, width: 5, depth: 5, wing: null, next: '先安好床', target: 2,
      progress: null, position: { x: 0, y: 65, z: 0 } },
  } } });
  render(<MinecraftWorldPanel api={api} />);
  expect(await screen.findByText('先安好床')).toBeVisible();
  expect(screen.queryByRole('button', { name: '她的家' })).toBeNull();
});

test('reveals only the pinned map, collapses it, and requires confirmation before changing the world', async () => {
  const { api } = fixture(); render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: '看看她的世界' }));
  expect(screen.getByTitle('她的世界地图')).toHaveAttribute('src', 'http://127.0.0.1:38271/');
  fireEvent.click(screen.getByRole('button', { name: '收起' })); expect(screen.queryByTitle('她的世界地图')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '给她食物' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('16 个面包'); expect(api.request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '算了' })); expect(api.request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '给她食物' }));
  fireEvent.click(await screen.findByRole('button', { name: '确认' }));
  await waitFor(() => expect(api.request).toHaveBeenCalledWith({ action: 'confirm', token: 'test' }));
});
test('retains dated last image while paused and resumes through the managed server', async () => {
  const { api } = fixture(); render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('switch', { name: '暂停她的世界' }));
  await waitFor(() => expect(screen.getByRole('switch')).toBeChecked());
  expect(screen.getByRole('img')).toBeVisible(); expect(screen.getByRole('button', { name: '看她' })).toBeDisabled();
  expect(screen.getByText(/保留的画面/)).toBeVisible();
  fireEvent.click(screen.getByRole('switch')); await waitFor(() => expect(api.setPaused).toHaveBeenLastCalledWith(false));
});
test('keeps the interactive map position until collapsed, even when her live position changes', async () => {
  const { api, state } = fixture();
  api.getState.mockResolvedValueOnce(state).mockResolvedValue({ ...state, mapUrl: 'http://127.0.0.1:38271/?x=100',
    status: { ...state.status!, position: { x: 100, y: 64, z: 0 } } });
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: '看看她的世界' }));
  const frame = screen.getByTitle('她的世界地图');
  fireEvent.click(screen.getByRole('button', { name: '看她' }));
  await waitFor(() => expect(api.getState).toHaveBeenCalledTimes(2));
  expect(screen.getByTitle('她的世界地图')).toBe(frame);
  expect(frame).toHaveAttribute('src', 'http://127.0.0.1:38271/');
  fireEvent.click(screen.getByRole('button', { name: '收起' }));
  fireEvent.click(screen.getByRole('button', { name: '看看她的世界' }));
  expect(screen.getByTitle('她的世界地图')).toHaveAttribute('src', 'http://127.0.0.1:38271/?x=100');
});
test('explains offline owner and refuses other map origins', async () => {
  const { state } = fixture();
  const { api } = fixture({ status: { ...state.status!, ownerOnline: false }, mapUrl: 'https://example.invalid/' });
  render(<MinecraftWorldPanel api={api} />);
  expect(await screen.findByRole('button', { name: '看她' })).toBeDisabled();
  expect(screen.getByText(/先用主人的名字/)).toBeVisible();
  expect(screen.getByRole('button', { name: '给她食物' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '看看她的世界' })).toBeDisabled();
});
test('shows authoritative construction progress and the material the owner can supply', async () => {
  const { api } = fixture({ plan: { planId: '22222222-2222-4222-8222-222222222222', revision: 1,
    template: 'starter_house', status: 'confirmed', completed: 3, total: 15, violations: 0,
    misplacements: 0, siteChanges: 0, lateAttempts: 0, started: true, waiting: 'materials',
    blocked: { reason: 'materials', detail: '还缺2个橡木木板，放进她的箱子后会继续。' } } });
  render(<MinecraftWorldPanel api={api} />);
  expect(await screen.findByRole('progressbar', { name: '施工进度' })).toHaveAttribute('value', '3');
  expect(screen.getByText('3/15')).toBeVisible();
  expect(screen.getByText(/还缺2个橡木木板/)).toBeVisible();
});
test('native terrain supports navigation and switches to a dated last view on pause', async () => {
  const { api, state } = fixture();
  state.status!.surface = { at: '2026-12-13T04:00:00Z', weather: 'clear',
    tiles: Buffer.from([...Array(25).fill([255, 1, 128]).flat(), 186, 2, 127]).toString('base64') };
  render(<MinecraftWorldPanel api={api} />);
  const map = await screen.findByRole('img', { name: /实时地表/u });
  expect(screen.queryByAltText('上次看到的世界地图')).toBeNull();
  const center = screen.getByRole('button', { name: '回到她的位置' });
  fireEvent.keyDown(map, { key: 'ArrowLeft' });
  expect(center).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(center);
  expect(center).toHaveAttribute('aria-pressed', 'true');
  const minus = screen.getByRole('button', { name: '缩小地图' });
  fireEvent.click(minus);
  expect(minus).toBeDisabled();
  fireEvent.click(screen.getByRole('switch'));
  expect(await screen.findByRole('img', { name: '上次看到的地表' })).toBeVisible();
  expect(screen.getByText(/保留的画面/u).querySelector('time')).toHaveAttribute('datetime', state.status!.surface.at);
});

test('does not leave the old offline frame up for ten seconds when she rejoins after a restart', async () => {
  const { state } = fixture();
  const offline = { ...state, status: { ...state.status!, herOnline: false }, activity: '暂时看不到她的近况。' };
  const getState = vi.fn(async () => state).mockResolvedValueOnce(offline);
  vi.useFakeTimers();
  try {
    await act(async () => { render(<MinecraftWorldPanel api={{ getState, request: vi.fn(), setPaused: vi.fn() }} />); });
    expect(screen.getByText('暂时看不到她的近况。')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(1300); });
    expect(getState).toHaveBeenCalledTimes(2);
    expect(screen.getByText('她在照顾花园。')).toBeVisible();
  } finally { vi.useRealTimers(); }
});

test('keeps the slow cadence for a paused world and backs off when a running world stays offline', async () => {
  vi.useFakeTimers();
  try {
    for (const running of [false, true]) {
      const { api } = fixture({ running, status: null });
      const view = await act(async () => render(<MinecraftWorldPanel api={api} />));
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(api.getState).toHaveBeenCalledTimes(running ? 4 : 1);
      await act(async () => { await vi.advanceTimersByTimeAsync(26_000); });
      const reads = vi.mocked(api.getState).mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(vi.mocked(api.getState).mock.calls.length - reads).toBe(2);
      view.unmount();
    }
  } finally { vi.useRealTimers(); }
});

test('refreshes activity and inventory without a full snapshot and stops polling for hidden windows', async () => {
  const { state } = fixture();
  const surface = { at: '2026-12-13T04:00:00Z', weather: 'clear' as const,
    tiles: Buffer.from([...Array(25).fill([255, 1, 128]).flat(), 186, 2, 127]).toString('base64') };
  const status = { ...state.status!, surface };
  const getState = vi.fn(async () => ({ ...state, status }));
  const request = vi.fn(async () => ({ requestId: 'read', ok: true, state: status, activity: '她去砍树（你让我做的）。',
    life: { home: true, needs: null, logs: { current: 17, target: 21 } } }));
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    await act(async () => { render(<MinecraftWorldPanel api={{ getState, request, setPaused: vi.fn() }} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(getState).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith({ action: 'state' });
    expect(screen.getByText('她去砍树')).toBeVisible();
    expect(screen.getByText('17 / 21')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/最近 30 秒/u)).toBeVisible();
    hidden.mockReturnValue(true);
    fireEvent(document, new window.Event('visibilitychange'));
    const reads = request.mock.calls.length + getState.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(request.mock.calls.length + getState.mock.calls.length).toBe(reads);
    hidden.mockReturnValue(false);
    await act(async () => { fireEvent(document, new window.Event('visibilitychange')); });
    expect(screen.queryByText(/最近 30 秒/u)).toBeNull();
  } finally {
    hidden.mockRestore(); vi.useRealTimers();
  }
});

test('switches to the indoor floor and browses trails in an independent dimension', async () => {
  const { api, state } = fixture();
  const tiles = Buffer.from([...Array(25).fill([255, 1, 128]).flat(), 186, 2, 127]).toString('base64');
  state.status!.surface = { at: '2026-12-13T04:00:00Z', weather: 'clear', tiles, section: tiles };
  state.status!.hut = { walls: 30, roof: 12, door: false };
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: '室内与地下' }));
  expect(screen.getByRole('img', { name: '她所在的室内与地下层' })).toBeVisible();
  expect(screen.getByText(/12\/25/u)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '探索足迹' }));
  fireEvent.click(screen.getByRole('button', { name: '下界' }));
  fireEvent.click(screen.getByRole('button', { name: '缩小地图' }));
  expect(api.request).toHaveBeenLastCalledWith({ action: 'atlas', worldId: state.status!.worldId, dimension: 'minecraft:the_nether', centre: undefined, scale: 2 });
  fireEvent.click(screen.getByRole('button', { name: '显示足迹' }));
  expect(screen.getByRole('button', { name: '显示足迹' })).toHaveAttribute('aria-pressed', 'false');
});

test('shows her ready portions separately from raw food, stored grain and the latest field count', async () => {
  const { api } = fixture({ life: { home: true, needs: null, supplies: {
    food: 3, bread: 0, storedBread: null, rawIron: 0, ingots: 0, hoppers: 0, harvests: 5, nights: 0, deaths: 0,
    provisions: { ready: 1, raw: 2, wheat: 37, bales: 22, growing: 16 },
    bedding: { matchingWool: 1, string: 2 },
  } } });
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByText('即食 1 · 生肉和鱼 2 · 铁锭 0'));
  expect(screen.getByText('小麦 / 干草块').parentElement).toHaveTextContent('37 / 22');
  expect(screen.getByText('上次巡田').parentElement).toHaveTextContent('16 株');
  expect(screen.getByText('同色羊毛 / 线').parentElement).toHaveTextContent('1 / 2');
});

test('keeps her bread ledger distinct from inventory and drops live supplies on pause', async () => {
  const { api } = fixture({ life: { home: true, needs: null, supplies: {
    focus: { name: '养动物', why: '圈里还缺羊' },
    food: 6, bread: 3, storedBread: 5, rawIron: 2, ingots: 1, hoppers: 0, harvests: 4, nights: 8, deaths: 1,
  } } });
  render(<MinecraftWorldPanel api={api} />);
  fireEvent.click(await screen.findByText('随身食物 6 份 · 铁锭 1 块'));
  expect(screen.getByText('最近在忙 · 养动物（圈里还缺羊）')).toBeVisible();
  expect(screen.getByText('随身面包').parentElement).toHaveTextContent('3 个');
  expect(screen.getByText('存箱面包账面数').parentElement).toHaveTextContent('5 个');
  expect(screen.getByText('死亡').parentElement).toHaveTextContent('1 次');
  fireEvent.click(screen.getByRole('switch', { name: '暂停她的世界' }));
  await waitFor(() => expect(screen.queryByText(/随身食物/u)).toBeNull());
  expect(screen.queryByText(/最近在忙/u)).toBeNull();
});

test('plots only the walked mine profile, switches to her actual level and hides the marker on pause', async () => {
  const { api, state } = fixture({ life: { home: true, needs: null, supplies: {
    food: 4, bread: 2, storedBread: 3, rawIron: 1, ingots: 5, hoppers: 0, harvests: 8, nights: 12, deaths: 0,
    mine: { elevations: [65, 64, 63, 62, 62], step: 2, status: 'returning', torches: 6, pickUses: 89, trips: 2, found: 5 },
  } } });
  const tiles = Buffer.from([...Array(25).fill([255, 1, 128]).flat(), 186, 2, 127]).toString('base64');
  state.status!.surface = { at: '2026-12-13T04:00:00Z', weather: 'clear', tiles, section: tiles };
  render(<MinecraftWorldPanel api={api} />);
  expect(await screen.findByRole('img', { name: '矿道全长 4 格，从 Y 65 到 Y 62，她在第 2 格' })).toBeVisible();
  expect(screen.getByText('镐还能用 89 次')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '看她所在的高度' }));
  expect(screen.getByRole('img', { name: '她所在的室内与地下层' })).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: '暂停她的世界' }));
  await waitFor(() => expect(screen.queryByText(/沿原路返回/u)).toBeNull());
});

test('locates the output chest on the overworld atlas and drops the machine on pause', async () => {
  const { api, state } = fixture({ life: { home: true, needs: null, supplies: {
    food: 5, bread: 3, storedBread: null, rawIron: 0, ingots: 7, hoppers: 0, harvests: 6, nights: 18, deaths: 0,
    workshops: [{ kind: 'smelter', position: { x: 272, y: 68, z: 62 }, ingots: 7, runs: 2, pending: false, blocked: false }],
  } } });
  const tiles = Buffer.from([...Array(25).fill([255, 1, 128]).flat(), 186, 2, 127]).toString('base64');
  state.status!.dimension = 'minecraft:the_nether';
  state.status!.surface = { at: '2026-12-13T04:00:00Z', weather: 'clear', tiles, section: tiles };
  render(<MinecraftWorldPanel api={api} />);
  expect(await screen.findByText('已取回 7 锭铁')).toBeVisible();
  expect(screen.queryByRole('img', { name: '自动熔炉的位置' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '在地图上定位自动熔炉' }));
  await waitFor(() => expect(api.request).toHaveBeenCalledWith({ action: 'atlas', worldId: state.status!.worldId,
    dimension: 'minecraft:overworld', centre: { x: 272, z: 62 }, scale: 1 }));
  fireEvent.click(screen.getByRole('switch', { name: '暂停她的世界' }));
  await waitFor(() => expect(screen.queryByText('已取回 7 锭铁')).toBeNull());
});

test('keeps a preview over a failed frame and retries until a decoded map is visible', async () => {
  const { api } = fixture();
  const mapReady = vi.fn(async () => false);
  render(<MinecraftWorldPanel api={{ ...api, mapReady }} />);
  const open = await screen.findByRole('button', { name: '看看她的世界' });
  vi.useFakeTimers();
  try {
    fireEvent.click(open);
    fireEvent.load(screen.getByTitle('她的世界地图'));
    expect(screen.getByTitle('她的世界地图')).not.toBeVisible();
    expect(screen.getByAltText('上次看到的世界地图')).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(15_100));
    expect(screen.queryByTitle('她的世界地图')).toBeNull();
    expect(screen.getByAltText('上次看到的世界地图')).toBeVisible();
    mapReady.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByTitle('她的世界地图')).toBeVisible();
    expect(screen.queryByAltText('上次看到的世界地图')).toBeNull();
  } finally { vi.useRealTimers(); }
});

test('the gear line names what she has and how far the next piece is', () => {
  expect(gearLine({ owned: [], next: { name: '铁剑', ingots: 2 } }, 0)).toBe('还没有铁装备，下一件铁剑（还差 2 块铁）');
  expect(gearLine({ owned: ['铁剑', '盾牌'], next: { name: '铁镐', ingots: 3 } }, 1)).toBe('铁剑 · 盾牌，下一件铁镐（还差 2 块铁）');
  expect(gearLine({ owned: ['铁剑'], next: { name: '盾牌', ingots: 1 } }, 4)).toBe('铁剑，下一件盾牌（铁够了，回家就能做）');
  expect(gearLine({ owned: ['铁剑', '盾牌', '铁镐', '铁胸甲', '铁头盔', '铁护腿', '铁靴子'], next: null }, 0)).toContain('整套铁装备已经做齐');
});
