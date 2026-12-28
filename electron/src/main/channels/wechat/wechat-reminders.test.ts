// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DomainRepository } from '../../domain/repository';
import { TimerService } from '../../domain/timer-service';
import type { OwnerDeliveryOutcome } from './wechat-channel';
import { wechatAssistantDeliveryId } from './wechat-assistant';
import { WeChatReminders } from './wechat-reminders';

const roots: string[] = [], binding = 'a'.repeat(64), other = 'b'.repeat(64), start = Date.parse('2026-12-28T15:00:00Z'), ok = () => undefined;
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-wechat-reminder-')); roots.push(root);
  const open = async () => { const repo = new DomainRepository(join(root, 'profile.enc.json'), { getVaultKey: async () => Buffer.alloc(32, 7) }); await repo.initialize(); return repo; };
  const clock = { now: start, live: binding as string | null, available: true };
  const deliver = vi.fn<(input: { binding: string; deliveryId: string; text: string }) => Promise<OwnerDeliveryOutcome>>(async () => ({ status: 'sent' })), ring = vi.fn(async () => undefined), changed = vi.fn();
  const service = (repository: DomainRepository) => new WeChatReminders(repository, { available: () => clock.available, binding: async () => clock.live, deliver, ring, changed, now: () => clock.now });
  const repository = await open();
  return { open, repository, clock, deliver, ring, service, reminders: service(repository) };
};
const later = (minutes: number): Date => new Date(start + minutes * 60_000);

it('sends the owner’s own words once at the set time, also after a restart', async () => {
  const f = await fixture(), timer = await f.reminders.create({ label: '带身份证', due: later(10), binding }, ok);
  await f.reminders.tick(); expect(f.deliver).not.toHaveBeenCalled();
  f.clock.now = start + 10 * 60_000;
  const reopened = f.service(await f.open());
  await Promise.all([reopened.tick(), reopened.tick()]); await reopened.tick();
  expect(f.deliver.mock.calls).toEqual([[{ binding, deliveryId: wechatAssistantDeliveryId(timer.id), text: '你记下的「带身份证」，到时间啦。' }]]);
  expect(reopened.list(binding)).toEqual([]); expect(f.ring).not.toHaveBeenCalled();
});

it('does not set the same reminder twice when WeChat replays the turn, and cancels only its own', async () => {
  const f = await fixture(), one = await f.reminders.create({ label: '上课', due: later(60), binding }, ok);
  expect((await f.reminders.create({ label: '上课', due: later(60), binding }, ok)).id).toBe(one.id);
  await f.reminders.create({ label: '上课', due: later(90), binding }, ok);
  expect(f.reminders.list(binding).map(item => item.dueAt)).toEqual([later(60), later(90)].map(date => date.toISOString()));
  expect(await f.reminders.cancel(one.id, other, ok)).toBeNull(); expect(f.reminders.list(other)).toEqual([]);
  expect(await f.reminders.cancel(one.id, binding, ok)).toMatchObject({ id: one.id, status: 'cancelled' });
  f.clock.now = start + 61 * 60_000; await f.reminders.tick(); expect(f.deliver).not.toHaveBeenCalled();
});

it('rings on the Mac when WeChat is down, keeps trying, and says it is late once WeChat is back', async () => {
  const f = await fixture(); await f.reminders.create({ label: '吃药', due: later(1), binding }, ok);
  f.deliver.mockResolvedValue({ status: 'retry' });
  f.clock.now = start + 60_000; await f.reminders.tick(); expect(f.ring).not.toHaveBeenCalled();
  await f.reminders.tick(); expect(f.deliver).toHaveBeenCalledTimes(1);
  for (let minutes = 2; minutes < 30; minutes++) { f.clock.now = start + minutes * 60_000; await f.reminders.tick(); }
  expect(f.ring).toHaveBeenCalledOnce(); expect(f.deliver.mock.calls.length).toBeLessThan(10);
  f.deliver.mockResolvedValue({ status: 'sent' }); f.clock.now = start + 60 * 60_000; await f.reminders.tick();
  expect(f.deliver.mock.calls.at(-1)![0].text).toMatch(/^这条提醒来晚了/u);
  expect(f.repository.read('timers')[0]).toMatchObject({ status: 'completed', wechat: { outcome: 'sent' } });
});

it.each([
  ['an unclear send', { live: binding, outcome: 'uncertain' as const, minutes: 1, sends: 1, saved: 'uncertain' }],
  ['another owner chat', { live: other, outcome: 'sent' as const, minutes: 1, sends: 0, saved: 'failed' }],
  ['a day away from the Mac', { live: binding, outcome: 'sent' as const, minutes: 24 * 60 + 2, sends: 0, saved: 'failed' }],
])('never repeats or misdirects a message after %s, and rings on the Mac instead', async (_name, item) => {
  const f = await fixture(); await f.reminders.create({ label: '出门', due: later(1), binding }, ok);
  f.deliver.mockResolvedValue({ status: item.outcome }); f.clock.live = item.live; f.clock.now = start + item.minutes * 60_000;
  await f.reminders.tick(); await f.reminders.tick();
  expect(f.deliver).toHaveBeenCalledTimes(item.sends); expect(f.ring).toHaveBeenCalledOnce();
  expect(f.repository.read('timers')[0]).toMatchObject({ status: 'completed', wechat: { outcome: item.saved } });
});

it('leaves these reminders to WeChat while desktop timers keep ringing here', async () => {
  const f = await fixture(), notify = vi.fn(async () => undefined), timers = new TimerService(f.repository, notify);
  const reminder = await f.reminders.create({ label: '微信里的', due: later(1), binding }, ok);
  await timers.create(30, '桌面上的', new Date(start));
  expect(await timers.tick(later(2))).toBe(1); expect(notify).toHaveBeenCalledWith(expect.objectContaining({ label: '桌面上的' }));
  // The owner can still cancel it from the list on the computer.
  await timers.cancel(reminder.id); f.clock.now = later(2).getTime(); await f.reminders.tick(); expect(f.deliver).not.toHaveBeenCalled();
});

it('does nothing while DeskPet is closing or the owner’s turn was withdrawn', async () => {
  const f = await fixture();
  await expect(f.reminders.create({ label: 'x', due: later(1), binding }, () => { throw new Error('stopped'); })).rejects.toThrow('stopped');
  expect(f.repository.read('timers')).toEqual([]);
  await f.reminders.create({ label: 'x', due: later(1), binding }, ok); f.clock.available = false; f.clock.now = later(2).getTime();
  await f.reminders.tick(); expect(f.deliver).not.toHaveBeenCalled();
});
