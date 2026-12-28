// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSyntheticAcceptanceRoot, assertSyntheticAcceptanceRoot } from '../../../../tests/support/acceptance-isolation';
import type { HealthSnapshot } from '../../../shared/attention';
import type { QqOutboxItem } from '../../../shared/qq-channel';
import { DoctorService } from '../../domain/doctor-service';
import { QqChannelStore } from './qq-channel-store';
import { QqChannelService } from './qq-channel-service';
import type { QqHostSurface, QqSendControls, QqTransport, QqTransportCredentials } from './qq-channel-service';
import type { QqAdapterEvents, QqSendResult } from './qq-official-adapter';

const epoch = Date.parse('2026-12-07T02:00:00.000Z');
// Memory-only fixture key: no safeStorage, keychain, credentials or real profile.
const vault = { getVaultKey: async () => Buffer.alloc(32, 72) };
const roots: string[] = [];
const services: QqChannelService[] = [];
const doctors: DoctorService[] = [];

afterEach(async () => {
  for (const doctor of doctors.splice(0)) doctor.dispose();
  for (const service of services.splice(0)) service.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

/** Deliberately has no network client or real adapter import. */
class RecordingAdapter implements QqTransport {
  readonly lastError = null;
  starts = 0;
  stops = 0;
  sends: Array<{ content: string; replyTo?: string; at: number }> = [];

  async start(_credentials: QqTransportCredentials, events: QqAdapterEvents): Promise<void> {
    this.starts++;
    events.onConnectionChange('online');
  }

  stop(): void { this.stops++; }

  async sendToUser(_owner: string, content: string, replyTo?: string, controls?: QqSendControls): Promise<QqSendResult> {
    controls?.signal.throwIfAborted();
    controls?.assertCurrent();
    this.sends.push({ content, ...(replyTo === undefined ? {} : { replyTo }), at: Date.now() });
    return { ok: true, unknown: false };
  }

  async sendToGroup(): Promise<QqSendResult> {
    throw new Error('The private Doctor fixture cannot send to a group.');
  }
}

const isolated = async (label: string) => {
  const fixture = await createSyntheticAcceptanceRoot(label);
  roots.push(fixture.root);
  return fixture;
};

const seed = async (root: string, profileId = randomUUID()) => {
  await assertSyntheticAcceptanceRoot(root, root);
  const profile = join(root, 'profile');
  await mkdir(profile, { recursive: true });
  const store = new QqChannelStore(join(profile, 'qq-channel-state.enc.json'), vault);
  await store.initialize();
  await store.update(draft => {
    draft.profileId = profileId;
    draft.config.enabled = true;
    draft.config.appId = 'synthetic-bot-only';
    draft.authorityId = randomUUID();
    draft.binding = {
      id: randomUUID(), senderId: 'synthetic-owner-only', sessionId: randomUUID(),
      displayName: 'Synthetic acceptance owner', boundAt: new Date(epoch - 86_400_000).toISOString(),
    };
    const authority = {
      authorityId: draft.authorityId, bindingId: draft.binding.id,
      senderId: draft.binding.senderId, sessionId: draft.binding.sessionId,
    };
    draft.outbox = Array.from({ length: 200 }, (_, index): QqOutboxItem => ({
      id: randomUUID(), authority, kind: 'system', content: `synthetic historical receipt ${index}`,
      runId: null, assistantMessageId: null, replyTo: null,
      status: index === 0 ? 'unknown' : index === 2 ? 'discarded' : 'sent', attempts: 1,
      createdAt: new Date(epoch - 300_000 + index * 1_000).toISOString(),
      lastAttemptAt: new Date(epoch - 300_000 + index * 1_000).toISOString(),
      errorCode: index === 0 ? 'qq.sendUnknown' : null,
    }));
  });
  return { profile, profileId, state: store.snapshot(), file: join(profile, 'qq-channel-state.enc.json') };
};

const openQq = async (root: string, expectedRoot: string, profileId: string, constructed = () => undefined) => {
  // Match the launch guard before constructing any store, Doctor or transport.
  await assertSyntheticAcceptanceRoot(root, expectedRoot);
  constructed();
  const store = new QqChannelStore(join(root, 'profile', 'qq-channel-state.enc.json'), vault);
  const adapter = new RecordingAdapter();
  const runMessage = vi.fn<QqHostSurface['runMessage']>(async () => {
    throw new Error('The Doctor-only fixture must not run a model.');
  });
  const service = new QqChannelService({
    store, adapter, profileId: () => profileId, getSecret: async () => 'synthetic-secret-only',
    host: {
      createBindingSession: async () => ({ sessionId: randomUUID() }),
      runMessage, onStopped: async () => undefined, assertDelivery: () => undefined,
    },
    now: () => new Date(),
  });
  services.push(service);
  await service.initialize({ deferConnection: true });
  await service.startConnection();
  return { store, adapter, service, runMessage };
};

const canary = async () => {
  const fixture = await isolated('qq-daily-canary');
  const data = await seed(fixture.root);
  const files = [data.file, join(data.profile, 'settings.json'), join(data.profile, 'bindings.json')];
  await writeFile(files[1]!, JSON.stringify({ enabled: true, selectedModel: 'synthetic-canary-model' }));
  await writeFile(files[2]!, JSON.stringify({ binding: data.state.binding, groups: data.state.groups }));
  const bytes = await Promise.all(files.map(file => readFile(file)));
  const unchanged = async () => {
    for (let index = 0; index < files.length; index++) expect(await readFile(files[index]!)).toEqual(bytes[index]);
  };
  return { ...fixture, ...data, unchanged };
};

const doctorFor = async (root: string, service: QqChannelService, previousUnclean: boolean) => {
  await assertSyntheticAcceptanceRoot(root, root);
  const path = join(root, 'profile', 'doctor.json');
  if (previousUnclean) {
    const prior = new Date(epoch - 86_400_000).toISOString();
    // Neither the already-reported unknown symptom nor the unclean exit is worth another message.
    await writeFile(path, JSON.stringify({ schemaVersion: 1, data: {
      enabled: true, cases: [{
        key: 'qq:qq.uncertain', feature: 'qq', code: 'qq.uncertain', severity: 'warning', event: false,
        detail: '1', openedAt: prior, lastSeenAt: prior, resolvedAt: null, seen: 10,
        reported: 'qq', reportedAt: prior, recoveryReported: false,
      }], alerts: { day: '2026-12-07', count: 0 }, session: { startedAt: prior, cleanExit: false },
    } }));
  }
  const notifyDesktop = vi.fn(() => true);
  const inputs = vi.fn(async (): Promise<{ health: HealthSnapshot; wechat: null }> => ({
    health: { checkedAt: new Date().toISOString(), issues: 2, items: [{
      feature: 'qq', state: 'failing', errorCode: 'qq.uncertain', failures: service.status().uncertainOutbox,
      lastSuccessAt: null, lastFailureAt: null, sinceLaunch: false,
    }, {
      // Nothing repairs an empty account by itself, so this is told on its second check.
      feature: 'schedules', state: 'failing', errorCode: 'provider.quota', failures: 1,
      lastSuccessAt: null, lastFailureAt: null, sinceLaunch: false,
    }] }, wechat: null,
  }));
  const changed = vi.fn();
  const doctor = new DoctorService({
    path, timeZone: 'Asia/Shanghai', available: () => true, now: () => new Date(), inputs,
    diskFree: async () => 100 * 1024 ** 3, changed,
    // This is the same original service call used by AppController, not a send stub.
    sendQq: text => service.notifyOwner(text), notifyDesktop,
  });
  doctors.push(doctor);
  await doctor.initialize();
  return { doctor, inputs, notifyDesktop, changed };
};

const advanceTo = async (elapsed: number) => {
  await vi.advanceTimersByTimeAsync(epoch + elapsed - Date.now());
};

const checkedAt = async (doctor: DoctorService, elapsed: number) => {
  await vi.waitFor(() => expect(doctor.status().lastCheckAt).toBe(new Date(epoch + elapsed).toISOString()), { interval: 1, timeout: 1_000 });
};

describe('Doctor/QQ acceptance stays inside its synthetic profile', () => {
  it('runs the real 60/90-second checks through notifyOwner/flush, rotates only the synthetic outbox, and preserves the daily canary', async () => {
    const sentinel = await canary();
    const active = await isolated('qq-doctor-acceptance');
    const seeded = await seed(active.root);
    const originalUnknown = seeded.state.outbox[0]!;
    const originalOldestSent = seeded.state.outbox[1]!;
    const originalBinding = seeded.state.binding;
    const originalConfig = seeded.state.config;
    const rawBefore = await readFile(seeded.file);

    vi.useFakeTimers();
    vi.setSystemTime(epoch);
    const first = await openQq(active.root, active.root, seeded.profileId);
    expect(first.adapter.sends).toEqual([]);
    expect(first.service.status()).toMatchObject({ bound: true, uncertainOutbox: 1, pendingOutbox: 0, failedOutbox: 0 });
    const { doctor, inputs, notifyDesktop, changed } = await doctorFor(active.root, first.service, true);
    doctor.start(); // Defaults: periodic 60 seconds and a separate first-delay check at 90 seconds.

    await advanceTo(59_999);
    expect(inputs).not.toHaveBeenCalled();
    expect(first.adapter.sends).toEqual([]);
    await advanceTo(60_000);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1), { interval: 1, timeout: 1_000 });
    await checkedAt(doctor, 60_000);
    expect(first.adapter.sends).toEqual([]);
    expect(first.store.snapshot().outbox).toEqual(seeded.state.outbox);
    await advanceTo(90_000);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), { interval: 1, timeout: 1_000 });
    await checkedAt(doctor, 90_000);
    expect(first.adapter.sends).toHaveLength(1);
    expect(first.adapter.sends[0]!.content).toContain('【医生】');
    expect(first.adapter.sends[0]!.content).toContain('额度');
    expect(first.adapter.sends[0]!.content).not.toContain('没有正常退出');
    expect(notifyDesktop).not.toHaveBeenCalled();
    const afterReport = first.store.snapshot();
    expect(afterReport.outbox).toHaveLength(200);
    expect(afterReport.outbox.some(row => row.id === originalOldestSent.id)).toBe(false);
    expect(afterReport.outbox.find(row => row.id === originalUnknown.id)).toEqual(originalUnknown);
    const newRows = afterReport.outbox.filter(row => !seeded.state.outbox.some(prior => prior.id === row.id));
    expect(newRows).toEqual([expect.objectContaining({ kind: 'system', status: 'sent', attempts: 1 })]);
    expect(afterReport.binding).toEqual(originalBinding);
    expect(afterReport.config).toEqual(originalConfig);
    expect(await readFile(seeded.file)).not.toEqual(rawBefore);
    await sentinel.unchanged();

    await advanceTo(120_000);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3), { interval: 1, timeout: 1_000 });
    await checkedAt(doctor, 120_000);
    expect(inputs).toHaveBeenCalledTimes(3);
    expect(first.adapter.sends).toHaveLength(1);
    expect(first.store.snapshot().outbox.find(row => row.id === originalUnknown.id)).toEqual(originalUnknown);
    expect(first.runMessage).not.toHaveBeenCalled();
    await sentinel.unchanged();

    doctor.dispose();
    first.service.dispose();
    const lastCheck = doctor.status().lastCheckAt;
    await advanceTo(240_000);
    expect(doctor.status().lastCheckAt).toBe(lastCheck);
    expect(first.adapter.sends).toHaveLength(1);
    expect(inputs).toHaveBeenCalledTimes(3);
    await doctor.shutdown(); // Persist a clean end in the synthetic Doctor file only.
    const rawAfter = await readFile(seeded.file);
    await sentinel.unchanged();

    const reopened = await openQq(active.root, active.root, seeded.profileId);
    expect(reopened.store.snapshot().binding).toEqual(originalBinding);
    expect(reopened.store.snapshot().config).toEqual(originalConfig);
    expect(reopened.store.snapshot().outbox).toEqual(afterReport.outbox);
    expect(await readFile(seeded.file)).toEqual(rawAfter);
    expect(reopened.adapter.sends).toEqual([]);
    const next = await doctorFor(active.root, reopened.service, false);
    next.doctor.start();
    await advanceTo(300_000);
    await vi.waitFor(() => expect(next.changed).toHaveBeenCalledTimes(1), { interval: 1, timeout: 1_000 });
    await checkedAt(next.doctor, 300_000);
    expect(reopened.adapter.sends).toEqual([]);
    expect(first.adapter.sends).toHaveLength(1);
    expect(reopened.runMessage).not.toHaveBeenCalled();
    expect(reopened.store.snapshot().outbox.find(row => row.id === originalUnknown.id)).toEqual(originalUnknown);
    await next.doctor.shutdown();
    await sentinel.unchanged();
  });

  it('rejects a wrong profile root before constructing a service or touching the synthetic daily canary', async () => {
    const sentinel = await canary();
    const active = await isolated('qq-expected-root');
    const constructed = vi.fn();
    await expect(openQq(sentinel.root, active.root, randomUUID(), constructed)).rejects.toThrow();
    expect(constructed).not.toHaveBeenCalled();
    expect(services).toHaveLength(0);
    expect(doctors).toHaveLength(0);
    await sentinel.unchanged();
  });
});
