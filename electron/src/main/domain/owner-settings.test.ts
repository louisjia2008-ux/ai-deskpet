// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OwnerControls } from '../owner-controls';
import { clockRange, clockTime, onOff, onOffOptions, OwnerSettings, showOnOff } from './owner-settings';
import type { OwnerSetting } from './owner-settings';

let root = '', controls: OwnerControls, now = Date.parse('2026-12-29T12:00:00.000Z');
const values = { diary: 'off', wechat: 'on', secret: null as string | null };
const toggle = (id: 'diary' | 'wechat' | 'secret', zh: string, tier: OwnerSetting['tier']): OwnerSetting => ({ id, name: { zh, en: id }, tier, options: onOffOptions,
  parse: onOff, show: showOnOff, read: () => values[id], apply: async value => { values[id] = value; }, ...(tier === 'confirm' ? { warning: () => '停了就听不到你。' } : {}) });
const setup = (): OwnerSettings => new OwnerSettings(controls, async () => [toggle('diary', '写日记', 'direct'), toggle('wechat', '微信自动回复', 'confirm'), toggle('secret', '读不到的', 'direct')], () => now);
const said = { place: 'wechat', key: 'wechat', zh: true, typed: false, trusted: true } as const;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'owner-settings-'));
  controls = new OwnerControls(join(root, 'owner-controls.json')); await controls.initialize();
  Object.assign(values, { diary: 'off', wechat: 'on', secret: null }); now = Date.parse('2026-12-29T12:00:00.000Z');
});
afterEach(() => rm(root, { recursive: true, force: true }));

it('applies a small change at once, says what changed, and puts it back', async () => {
  const settings = setup();
  expect(await settings.change('日记', '打开', said)).toEqual({ status: 'applied', text: '已把「写日记」从关改成开。说「撤销」可以改回来。' });
  expect(values.diary).toBe('on');
  expect(await settings.undo(true)).toBe('已撤销：「写日记」改回关。');
  expect(values.diary).toBe('off');
  expect(await settings.undo(true)).toBe('没有可以撤销的设置改动。');
});

it('asks before a change that matters and applies only that exact change', async () => {
  const settings = setup();
  const asked = await settings.change('微信自动回复', '关', said);
  expect(asked).toEqual({ status: 'needs-owner-confirmation', text: '要把「微信自动回复」从开改成关吗？停了就听不到你。还没改，回复「改吧」就改。' });
  expect(values.wechat).toBe('on');
  expect(await settings.answer('desktop', true, 'desktop', true)).toBeNull();
  expect(await settings.answer('wechat', true, 'wechat', true)).toContain('从开改成关');
  expect(values.wechat).toBe('off');
  expect(await settings.answer('wechat', true, 'wechat', true)).toBeNull();
});

it('lets the question lapse, takes no for an answer, and asks again when the setting moved meanwhile', async () => {
  const settings = setup();
  await settings.change('wechat', 'off', said); now += 11 * 60_000;
  expect(await settings.answer('wechat', true, 'wechat', true)).toBeNull();
  await settings.change('wechat', 'off', said);
  expect(await settings.answer('wechat', false, 'wechat', true)).toBe('好，不改了。');
  await settings.change('wechat', 'off', said); values.wechat = 'off';
  expect(await settings.answer('wechat', true, 'wechat', true)).toContain('刚才变过了');
  expect(controls.get().changes).toEqual([]);
});

it('asks even for a small change when someone else’s words are in the turn', async () => {
  const settings = setup();
  expect((await settings.change('写日记', '开', { ...said, trusted: false })).status).toBe('needs-owner-confirmation');
  expect(values.diary).toBe('off');
  expect(await settings.question('写日记', '开', true, true)).toBeNull();
  expect(await settings.question('写日记', '开', false, true)).toBe('要把「写日记」从关改成开吗？');
  expect(await settings.question('微信自动回复', '关', true, true)).toContain('停了就听不到你');
  expect(await settings.question('没有这项', '关', false, true)).toBeNull();
});

it('asks before she undoes a change that matters, or anything in a turn with outside text', async () => {
  const settings = setup();
  expect(await settings.undoQuestion(false, true)).toBeNull();
  await settings.change('写日记', '开', said);
  expect(await settings.undoQuestion(true, true)).toBeNull();
  expect(await settings.undoQuestion(false, true)).toBe('要撤销刚才的改动，把「写日记」改回关吗？');
  await settings.change('微信自动回复', '关', { ...said, typed: true });
  expect(await settings.undoQuestion(true, true)).toBe('要撤销刚才的改动，把「微信自动回复」改回开吗？');
});

it('changes nothing for an unknown setting, value or unreadable state, and leaves later changes alone', async () => {
  const settings = setup();
  expect((await settings.change('密码', '123', said)).status).toBe('unknown-setting');
  expect((await settings.change('写日记', '也许', said)).text).toBe('「写日记」可以写：开 或 关');
  expect((await settings.change('读不到的', '开', said)).status).toBe('unavailable');
  expect((await settings.change('写日记', '关', said)).status).toBe('unchanged');
  await settings.change('写日记', '开', said); values.diary = 'off';
  expect(await settings.undo(true)).toBe('「写日记」后来又改过，没有动它。');
  expect((await settings.list(true)).map(item => item.id)).toEqual(['diary', 'wechat']);
});

it('checks the turn is still current before writing', async () => {
  const settings = setup();
  await expect(settings.change('写日记', '开', { ...said, guard: () => { throw new Error('revoked'); } })).rejects.toThrow('revoked');
  expect(values.diary).toBe('off');
});

it('keeps the changes and choices across a restart, and at most fifty of them', async () => {
  const settings = setup();
  for (let index = 0; index < 55; index++) await settings.change('写日记', index % 2 ? '关' : '开', said);
  await controls.setEffort('wechat', 'high');
  const again = new OwnerControls(join(root, 'owner-controls.json')); await again.initialize();
  expect(again.get().changes).toHaveLength(50);
  expect(again.effort('wechat')).toBe('high'); expect(again.effort('desktop')).toBe('auto');
});

it('forgets what belongs to deleted conversations and tasks, and starts a conversation over', async () => {
  const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222';
  await controls.update(draft => { draft.contextStarts = { [a]: '2026-12-29T10:00:00.000Z', [b]: '2026-12-29T10:00:00.000Z' }; draft.trials[b] = { shown: 1, shownAt: null }; });
  const messages = [{ createdAt: '2026-12-29T09:59:59.999Z' }, { createdAt: '2026-12-29T10:00:00.001Z' }];
  expect(controls.fromContextStart(a, messages)).toEqual([messages[1]]);
  expect(controls.fromContextStart('other', messages)).toEqual(messages);
  await controls.prune(new Set([a]), new Set());
  expect(Object.keys(controls.get().contextStarts)).toEqual([a]); expect(controls.get().trials).toEqual({});
});

it('reads the times people actually write', () => {
  const cases: Array<[string, string | null]> = [['23:00', '23:00'], ['晚上11点', '23:00'], ['11pm', '23:00'], ['晚上十一点', '23:00'], ['晚上十一点半', '23:30'], ['7点半', '07:30'], ['早上八点', '08:00'],
    ['中午12点', '12:00'], ['下午3点15分', '15:15'], ['凌晨12点', '00:00'], ['凌晨两点', '02:00'], ['二十三点', '23:00'], ['25:00', null], ['随便', null]];
  for (const [text, expected] of cases) expect([text, clockTime(text)]).toEqual([text, expected]);
  expect(clockRange('23:00-08:00')).toEqual({ start: '23:00', end: '08:00' });
  expect(clockRange('晚上十一点到早上七点')).toEqual({ start: '23:00', end: '07:00' });
  expect(clockRange('23:00')).toBeNull();
});
