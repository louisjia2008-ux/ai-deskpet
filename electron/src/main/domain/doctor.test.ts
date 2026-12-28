import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HealthItem, HealthSnapshot } from '../../shared/attention';
import type { WeChatChannelState } from '../../shared/wechat-channel';
import {
  DISK_CRITICAL_BYTES, DOCTOR_DAILY_LIMIT, doctorFindings, doctorPatience, formatCheckup, formatDoctorReport, isDoctorQuiet, planDoctorReport, reconcileDoctor,
} from './doctor';
import { DoctorService } from './doctor-service';
import type { DoctorServiceDeps } from './doctor-service';
import { HealthReceipts } from './health-receipts';

const TZ = 'Asia/Shanghai';
const at = (time: string): Date => new Date(`2026-11-16T${time}:00+08:00`);
const item = (feature: HealthItem['feature'], state: HealthItem['state'], errorCode: string | null = null, failures = 0): HealthItem =>
  ({ feature, state, errorCode, failures, lastSuccessAt: null, lastFailureAt: null, sinceLaunch: false });
const health = (...items: HealthItem[]): HealthSnapshot => ({ checkedAt: at('12:00').toISOString(), items, issues: items.filter(entry => entry.state === 'failing').length });
const wechat = (patch: Partial<WeChatChannelState> = {}): WeChatChannelState => ({ configured: true, groupName: null, state: 'running', stale: false, paused: false,
  privateStatus: 'ready', groupStatus: 'ready', pending: 0, uncertain: 0, groupPolicy: { mode: 'mentions', sender: null }, groups: [], groupBindingSupported: true,
  reply: { model: 'm', split: false, stickers: false }, ...patch });
const extras = (patch: Partial<Parameters<typeof doctorFindings>[1]> = {}) => ({ diskFreeBytes: 100 * 1024 ** 3, uncleanExitOf: null, wechat: null, ...patch });

describe('doctor findings', () => {
  it('turns failing health, dropped and unanswerable messages, low disk and an abnormal exit into codes only', () => {
    const findings = doctorFindings(health(item('qq', 'failing', 'qq.offline'), item('wechat', 'failing', 'wechat.dropped', 1), item('diary', 'ok'), item('telegram', 'off')),
      extras({ diskFreeBytes: DISK_CRITICAL_BYTES - 1, uncleanExitOf: at('09:00').toISOString(),
        wechat: wechat({ dropped: 1, droppedAt: 1794802842, skipped: 3, skippedAt: 1794805000, skippedKinds: ['quote', 'sticker', 'image'] }) }));
    expect(findings.map(entry => [entry.key, entry.severity, entry.event])).toEqual([
      ['qq:qq.offline', 'error', false],
      ['wechat.dropped@1794802842', 'error', true],
      ['wechat.skipped:quote', 'warning', true],
      ['wechat.skipped:image', 'warning', true],
      ['system:diskCritical', 'error', false],
      [`app.uncleanExit@${at('09:00').toISOString()}`, 'warning', true],
    ]);
  });

  it('ignores a paused listener and plenty of disk', () => {
    expect(doctorFindings(health(), extras({ wechat: wechat({ paused: true, dropped: 2, droppedAt: 1 }) }))).toEqual([]);
  });
});

describe('doctor cases and reports', () => {
  it('waits until something that is not urgent has been broken for more than a day', () => {
    const checks = (code: string, failures = 0) => doctorFindings(health(item('knowledge', 'failing', code, failures)), extras());
    expect(checks('knowledge.indexStale')).toEqual([]);
    expect(checks('knowledge.readFailed', 1)).toEqual([]);
    const findings = [...checks('knowledge.embeddingModelMissing'), ...checks('knowledge.readFailed', 2)];
    expect(findings.map(({ code, detail }) => [code, detail])).toEqual([
      ['knowledge.embeddingModelMissing', null], ['knowledge.indexRepeatedFailures', '2'],
    ]);
    const first = reconcileDoctor([], findings, at('12:00'));
    const later = (hours: number) => new Date(at('12:00').getTime() + hours * 3_600_000);
    const second = reconcileDoctor(first, findings, later(25));
    expect(planDoctorReport(second, false, later(25)).problems).toEqual([]);
    expect(planDoctorReport(second, false, later(26)).problems).toHaveLength(2);
    expect(formatDoctorReport(planDoctorReport(second, false, later(50)), later(50), TZ)).toBe(['【医生】有 2 件事坏了一天以上：',
      '1. 知识库：本机 Ollama 缺少知识库选用的嵌入模型。已经 2 天了（11/16 12:00 起）。', '   可能是：选用的嵌入模型尚未准备好。', '   怎么办：在知识库设置核对嵌入模型是否已准备好。',
      '2. 知识库：知识库索引连续失败，可在运行状态查看上次错误码。已经 2 天了（11/16 12:00 起）。', '   可能是：知识库读取或索引连续失败，或本机嵌入服务不可用。', '   怎么办：在知识库运行状态查看上次错误类型。',
      '详情见桌宠「动态 → 医生」。'].join('\n'));
  });

  it('reminds the owner after three and seven days, then weekly, and never of something they cannot change', () => {
    const [finding] = doctorFindings(health(item('diary', 'failing', 'diary.timeout')), extras());
    let cases = reconcileDoctor([], [finding!], at('12:00')); const told: number[] = [];
    for (let hour = 1; hour <= 24 * 24; hour++) {
      const now = new Date(at('12:00').getTime() + hour * 3_600_000);
      cases = reconcileDoctor(cases, [finding!], now);
      if (planDoctorReport(cases, false, now).problems.length) { told.push(hour); cases = cases.map(entry => ({ ...entry, reported: 'qq' as const, reportedAt: now.toISOString() })); }
    }
    expect(told).toEqual([26, 3 * 24, 7 * 24, 14 * 24, 21 * 24]);
    for (const code of ['app.uncleanExit', 'wechat.skipped', 'qq.uncertain']) expect(doctorPatience({ code, feature: 'qq', severity: 'warning', event: false })).toBeNull();
  });

  it('counts from the first failure when a feature starts failing at another step', () => {
    const moments = (stage: 'visibility' | 'camera') => doctorFindings(health({ ...item('wechat-moments', 'failing', 'wechat.momentWindowError', 1), momentStage: stage }), extras());
    let cases = reconcileDoctor([], moments('visibility'), at('08:00'));
    cases = reconcileDoctor(cases, moments('camera'), new Date(at('08:00').getTime() + 20 * 3_600_000));
    const now = new Date(at('08:00').getTime() + 26 * 3_600_000), plan = planDoctorReport(cases, false, now);
    expect(plan.problems.map(entry => entry.detail)).toEqual(['camera']); expect(plan.recovered).toEqual([]);
    expect(formatDoctorReport(plan, now, TZ)).toContain('已经 1 天了（11/16 08:00 起）');
    // Unrelated checks of one channel do not inherit each other's age.
    const vm = (code: string) => ({ key: `wechat:${code}`, feature: 'wechat', code, severity: 'warning' as const, event: false, detail: null });
    const other = reconcileDoctor(reconcileDoctor([], [vm('wechat.vmDiskLow')], at('08:00')), [vm('wechat.vmLogGrowth')], at('12:00'));
    expect(other.find(entry => entry.code === 'wechat.vmLogGrowth')?.openedAt).toBe(at('12:00').toISOString());
  });

  const qq = doctorFindings(health(item('qq', 'failing', 'qq.offline')), extras());
  const dropped = doctorFindings(health(), extras({ wechat: wechat({ dropped: 1, droppedAt: 5 }) }));

  it('reports a broken channel after half an hour, an event at once, and a recovery only after a report', () => {
    let cases = reconcileDoctor([], [...qq, ...dropped], at('12:00'));
    let plan = planDoctorReport(cases, false, at('12:00'));
    expect(plan.problems.map(entry => entry.key)).toEqual(['wechat.dropped@5']);
    cases = cases.map(entry => ({ ...entry, reported: 'qq' as const }));
    cases = cases.map(entry => entry.key === 'qq:qq.offline' ? { ...entry, reported: null } : { ...entry, reportedAt: at('12:00').toISOString() });
    for (let minute = 1; minute < 30; minute++) {
      cases = reconcileDoctor(cases, [...qq, ...dropped], at(`12:${String(minute).padStart(2, '0')}`));
      expect(planDoctorReport(cases, false, at(`12:${String(minute).padStart(2, '0')}`)).problems).toEqual([]);
    }
    // Mended before anyone was told: nothing to say.
    expect(planDoctorReport(reconcileDoctor(cases, [], at('12:30')), false, at('12:30'))).toEqual({ problems: [], recovered: [] });
    cases = reconcileDoctor(cases, [...qq, ...dropped], at('12:30'));
    plan = planDoctorReport(cases, false, at('12:30'));
    expect(plan.problems.map(entry => entry.key)).toEqual(['qq:qq.offline']);
    cases = reconcileDoctor(cases.map(entry => ({ ...entry, reported: 'qq' as const })), [], at('12:31'));
    plan = planDoctorReport(cases, false, at('12:31'));
    // A one-off event closes without a recovery notice.
    expect(plan.recovered.map(entry => entry.key)).toEqual(['qq:qq.offline']);
    expect(formatDoctorReport(plan, at('12:31'), TZ)).toBe('【医生】已恢复：QQ。');
  });

  it('does not take a night asleep for hours of trouble', () => {
    const cases = reconcileDoctor(reconcileDoctor([], qq, at('00:10')), qq, at('09:00'));
    expect(planDoctorReport(cases, false, at('09:00')).problems).toEqual([]);
  });

  it('tells only of a nearly full disk at night, and in the morning only what is still broken', () => {
    const disk = doctorFindings(health(), extras({ diskFreeBytes: 1024 ** 3 }));
    let cases = reconcileDoctor([], [...qq, ...dropped, ...disk], at('02:00'));
    for (let minute = 1; minute < 45; minute++) cases = reconcileDoctor(cases, [...qq, ...dropped, ...disk], at(`02:${String(minute).padStart(2, '0')}`));
    const night = planDoctorReport(cases, isDoctorQuiet(at('02:44'), TZ), at('02:44'));
    expect(night.problems.map(entry => entry.code)).toEqual(['system.diskCritical']);
    cases = cases.map(entry => entry.code === 'system.diskCritical' ? { ...entry, reported: 'qq' as const, reportedAt: at('02:44').toISOString() } : entry);
    cases = reconcileDoctor(cases, [...dropped, ...disk], at('08:05'));
    const morning = planDoctorReport(cases, isDoctorQuiet(at('08:05'), TZ), at('08:05'));
    expect(formatDoctorReport(morning, at('08:05'), TZ)).toBe(['【医生】发现 1 个问题：',
      '1. 微信：最近一天有 1 条消息没回成（一直发不出去或等太久，已跳过）。', '   可能是：微信掉线或虚拟机不可用，或会话绑定或窗口状态变化。', '   怎么办：打开微信虚拟机窗口，确认微信已登录且没有提示框。', '详情见桌宠「动态 → 医生」。'].join('\n'));
  });

  it('describes a checkup without message content', () => {
    const text = formatCheckup(health(item('qq', 'ok'), item('wechat', 'failing', 'wechat.stale'), item('telegram', 'off')),
      doctorFindings(health(item('wechat', 'failing', 'wechat.stale')), extras()), 120 * 1024 ** 3, at('12:58'), TZ);
    expect(text).toBe(['【医生】体检结果（11/16 12:58）', '异常 1 项：', '- 微信：微信监听程序没有心跳了。', '正常：QQ', '未开启：Telegram', '系统盘剩余 120.0 GB。', '建议：打开微信虚拟机窗口，确认微信已登录且没有提示框。'].join('\n'));
  });
});

describe('doctor service', () => {
  let root: string | null = null;
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); root = null; });

  /** Half an hour of failing checks, a minute apart. */
  const outlast = async (doctor: DoctorService, move: (minutes: number) => void) => { for (let minute = 0; minute <= 30; minute++) { move(1); await doctor.check(); } };
  const service = async (patch: { qq?: boolean; desktop?: boolean; health?: () => HealthSnapshot | Promise<HealthSnapshot>; now?: () => Date;
    previous?: object; diagnose?: DoctorServiceDeps['diagnose'] } = {}) => {
    root = await mkdtemp(join(tmpdir(), 'doctor-'));
    const path = join(root, 'doctor.json');
    if (patch.previous) await writeFile(path, JSON.stringify({ schemaVersion: 1, data: patch.previous }));
    const sent: string[] = [], shown: string[] = [];
    const doctor = new DoctorService({ path, timeZone: TZ, now: patch.now ?? (() => at('12:00')), available: () => true, changed: () => undefined,
      inputs: async () => ({ health: await patch.health?.() ?? health(item('qq', 'failing', 'qq.offline')), wechat: null }), diskFree: async () => 50 * 1024 ** 3,
      ...(patch.diagnose ? { diagnose: patch.diagnose } : {}),
      sendQq: async text => { sent.push(text); return patch.qq ?? true; }, notifyDesktop: text => { shown.push(text); return patch.desktop ?? true; } });
    await doctor.initialize();
    return { doctor, sent, shown, path };
  };

  it('notices that the previous run never shut down and marks this one clean on shutdown', async () => {
    const { doctor, sent, path } = await service({ health: () => health(), previous: { enabled: true, cases: [], alerts: { day: '', count: 0 },
      session: { startedAt: at('09:00').toISOString(), cleanExit: false } } });
    await doctor.check();
    // Nothing the owner can do about it, so it is only on the page.
    expect(sent).toEqual([]); expect(doctor.status().cases[0]).toMatchObject({ code: 'app.uncleanExit', detail: at('09:00').toISOString() });
    await doctor.shutdown();
    expect(JSON.parse(await readFile(path, 'utf8')).data.session.cleanExit).toBe(true);
  });

  it('falls back to a desktop notification when QQ cannot deliver, and records how it was told', async () => {
    let now = at('12:00');
    const { doctor, sent, shown } = await service({ qq: false, now: () => now });
    await outlast(doctor, minutes => { now = new Date(now.getTime() + minutes * 60_000); });
    expect(sent).toHaveLength(1);
    expect(shown).toEqual(sent);
    expect(doctor.status().cases[0]).toMatchObject({ key: 'qq:qq.offline', reported: 'desktop' });
    expect(doctor.status().alertsToday).toBe(0);
  });

  it('closes unknown delivery and timeout cases without reporting a recovery it cannot verify', async () => {
    let snapshot = health(item('qq', 'failing', 'qq.uncertain', 1), item('diary', 'failing', 'diary.timeout', 1));
    let now = at('12:00');
    const { doctor, sent, shown } = await service({ health: () => snapshot, now: () => now });
    await doctor.check(); now = new Date(now.getTime() + 27 * 3_600_000); await doctor.check();
    expect(sent).toHaveLength(1); expect(sent[0]).toContain('日记'); expect(sent[0]).not.toContain('QQ 消息');
    snapshot = health(item('qq', 'failing', 'qq.offline'), item('diary', 'waiting'));
    await doctor.check();
    expect(doctor.status().cases.filter(entry => entry.resolvedAt !== null)).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect(shown).toEqual([]);
  });

  it('holds expired QQ outcomes overnight and reports the count only once on the desktop after restart', async () => {
    let now = at('01:00');
    let snapshot = health(item('qq', 'failing', 'qq.uncertain', 2));
    const { doctor, sent, shown, path } = await service({ health: () => snapshot, now: () => now });
    await doctor.check(); await doctor.check();
    snapshot = health(item('qq', 'ok'));
    await doctor.recordQqExpiry(1);
    await doctor.recordQqExpiry(1);
    await doctor.check();
    expect(doctor.status().open).toBe(0);
    expect(shown).toEqual([]);
    await doctor.shutdown();
    now = at('08:05');
    const reopened = new DoctorService({ path, timeZone: TZ, now: () => now, available: () => true, changed: () => undefined,
      inputs: async () => ({ health: snapshot, wechat: null }), diskFree: async () => null,
      sendQq: async text => { sent.push(text); return true; }, notifyDesktop: text => { shown.push(text); return true; } });
    await reopened.initialize();
    await reopened.check(); await reopened.check();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatch(/2 条.*仍无法确认.*不会自动重发/u);
    expect(shown[0]).not.toMatch(/已恢复|已送达|发送失败/u);
    expect(sent).toEqual([]);
    expect(reopened.status().open).toBe(0);
    expect(reopened.status().cases.find(entry => entry.code === 'qq.resolvedUnknown')).toMatchObject({
      event: true, detail: '2', reported: 'desktop', resolvedAt: at('01:00').toISOString(),
    });
    await reopened.shutdown();
  });

  it('reports a shared WeChat intake outage once, suggests checking the login screen, and rearms after recovery', async () => {
    const intake = item('wechat', 'failing', 'wechat.database_unavailable');
    const friend = { ...item('wechat-friend-reply', 'failing', 'wechat.friend_database_unavailable'), ordinal: 1 };
    let snapshot = health(intake, friend);
    let now = at('12:00');
    const { doctor, shown } = await service({ qq: false, health: () => snapshot, now: () => now });
    const check = async () => { now = new Date(now.getTime() + 60_000); await doctor.check(); };
    const lasting = () => outlast(doctor, minutes => { now = new Date(now.getTime() + minutes * 60_000); });
    await check(); await check(); await check();
    expect(shown).toEqual([]);
    await lasting();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain('发现 1 个问题');
    expect(shown[0]).toContain('如果出现登录页，请登录原账号');
    expect(doctor.status().cases.map(entry => entry.code).sort()).toEqual(['wechat.database_unavailable', 'wechat.friend_database_unavailable']);
    snapshot = health();
    await check(); await check();
    expect(shown).toHaveLength(2);
    expect(doctor.status().open).toBe(0);
    snapshot = health(friend);
    now = new Date(at('12:00').getTime() + 24 * 3_600_000); await check(); now = new Date(now.getTime() + 26 * 3_600_000); await check();
    expect(shown).toHaveLength(3);
    expect(shown[2]).toContain('无法读取好友的已绑定会话');
    expect(shown[2]).not.toContain('如果出现登录页，请登录原账号');
    snapshot = health(intake, friend);
    now = new Date(at('12:00').getTime() + 72 * 3_600_000); await lasting();
    expect(shown).toHaveLength(4);
    expect(shown[3]).toContain('如果出现登录页，请登录原账号');
  });

  it('stops using QQ after the daily allowance and stays silent while switched off', async () => {
    let minute = 0, failing = true;
    const { doctor, sent, shown } = await service({ now: () => new Date(at('12:00').getTime() + minute * 60_000),
      health: () => failing ? health(item('schedules', 'failing', 'provider.quota')) : health() });
    await doctor.setEnabled(false);
    await doctor.check(); await doctor.check();
    expect(sent).toEqual([]);
    await doctor.setEnabled(true);
    // Each problem that lasts and then recovers costs two messages.
    for (let round = 0; round < DOCTOR_DAILY_LIMIT; round++) {
      for (const state of [true, true, false]) {
        minute++; failing = state;
        await doctor.check();
      }
    }
    expect(sent).toHaveLength(DOCTOR_DAILY_LIMIT);
    expect(shown.length).toBeGreaterThan(0);
  });

  it('answers a checkup without opening cases', async () => {
    const { doctor, sent } = await service();
    expect(await doctor.checkup()).toContain('QQ：QQ 连接断开了。');
    expect(doctor.status().cases).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('acknowledged health is silent, excluded from checkup diagnosis, and a new fingerprint reports normally', async () => {
    let now = at('12:00');
    const digest = { ...item('wechat-group-digest', 'failing', 'wechat.digest_delivery_failed', 1), lastFailureAt: at('11:42').toISOString() };
    const other = { ...item('diary', 'failing', 'diary.storage', 1), lastFailureAt: at('11:43').toISOString() };
    const raw = () => health(digest, other);
    const diagnose = vi.fn<NonNullable<DoctorServiceDeps['diagnose']>>(async () => null);
    let receipts: HealthReceipts;
    const { doctor, sent } = await service({ diagnose, now: () => now, health: () => receipts.apply(raw()) });
    const day = 24 * 3_600_000, move = (ms: number) => { now = new Date(now.getTime() + ms); };
    receipts = new HealthReceipts(join(root!, 'health-receipts.json'), () => now);
    const snapshot = await receipts.apply(raw());
    await receipts.acknowledge({ key: 'diary:0', fingerprint: snapshot.items[1]!.fingerprint! }, raw());
    await doctor.check();
    move(27 * 3_600_000);
    await doctor.check();
    expect(doctor.status().cases.map(entry => entry.feature)).toEqual(['wechat-group-digest']);
    expect(sent).toHaveLength(1);
    const acknowledged = await receipts.acknowledge({ key: 'wechat-group-digest:0', fingerprint: snapshot.items[0]!.fingerprint! }, raw());
    move(60_000);
    await doctor.acknowledgeHealth(acknowledged, null);
    expect(doctor.status().open).toBe(0);
    await doctor.check();
    expect(doctor.status().cases[0]).toMatchObject({ acknowledged: true, resolvedAt: now.toISOString() });
    expect(sent).toHaveLength(1);
    const text = await doctor.checkup();
    expect(text).toContain('已知道：群聊每日精华、日记');
    expect(text).toContain('没有发现异常');
    expect(diagnose.mock.lastCall?.[0]).toMatchObject({ open: [], closed: [] });
    move(60_000);
    digest.lastFailureAt = now.toISOString();
    await doctor.check();
    move(day + 3 * 3_600_000);
    await doctor.check();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('群聊每日精华');
    expect(doctor.status().open).toBe(1);
    expect(diagnose.mock.lastCall?.[0]).toMatchObject({ open: [{ feature: 'wechat-group-digest' }], closed: [] });
  });

  it('says nothing at night and nothing about a case the owner acknowledged before morning', async () => {
    let now = at('02:00'), acknowledged = false;
    const { doctor, sent } = await service({ now: () => now, health: () => health({ ...item('qq', 'failing', 'qq.offline'), acknowledged }) });
    await outlast(doctor, minutes => { now = new Date(now.getTime() + minutes * 60_000); });
    expect(doctor.status().cases[0]?.reported).toBeNull();
    expect(sent).toEqual([]);
    acknowledged = true;
    now = at('08:00');
    await doctor.check();
    expect(doctor.status().open).toBe(0);
    expect(sent).toEqual([]);
  });
});

describe('doctor automatic repairs', () => {
  let root: string;
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });
  const prepare = async (initialTime: Date, inputs: () => HealthSnapshot, repairs: DoctorServiceDeps['repairs']) => {
    root = await mkdtemp(join(tmpdir(), 'deskpet-doctor-repairs-'));
    let now = initialTime;
    const sent: string[] = [];
    const path = join(root, 'doctor.json');
    const deps: DoctorServiceDeps = { path, timeZone: TZ, now: () => now, available: () => true, changed: () => undefined,
      inputs: async () => ({ health: inputs(), wechat: null }), diskFree: async () => 100 * 1024 ** 3,
      sendQq: async text => { sent.push(text); return true; }, notifyDesktop: () => false, ...(repairs ? { repairs } : {}) };
    const doctor = new DoctorService(deps);
    await doctor.initialize();
    return { doctor, sent, deps, jump: (ms: number) => { now = new Date(now.getTime() + ms); } };
  };

  it.each(['wechat.stopped', 'wechat.stale', 'wechat.degraded'])('restarts the listener once and stays quiet about a repair that worked for %s', async code => {
    let state = health(item('wechat', 'failing', code));
    const run = vi.fn(async () => { state = health(item('wechat', 'ok')); return 'recovered' as const; });
    const { doctor, sent } = await prepare(at('12:00'), () => state, { wechat: { eligible: () => true, run } });
    expect(doctor.status().autoRepair).toBe(true);
    await Promise.all([doctor.check(), doctor.check()]);
    await doctor.check();
    expect(run).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
    expect(doctor.status().repairs).toMatchObject([{ id: 'wechat', result: 'recovered', reportedAt: expect.any(String) }]);
  });

  it('shares a rate limit and circuit across listener issue codes, including across an app restart', async () => {
    const hour = 60 * 60_000;
    let code = 'wechat.stopped';
    const run = vi.fn(async () => 'failed' as const);
    const { doctor, sent, deps, jump } = await prepare(at('12:00'), () => health(item('wechat', 'failing', code)),
      { wechat: { eligible: () => true, run } });
    await doctor.check();
    code = 'wechat.stale';
    jump(hour - 1);
    await doctor.check();
    expect(run).toHaveBeenCalledTimes(1);
    jump(1);
    await doctor.check();
    expect(run).toHaveBeenCalledTimes(2);
    expect(sent.at(-1)).toContain('修不好，需要你看看');
    expect(doctor.status().repairs[0]?.circuitUntil).toBe(new Date(at('13:00').getTime() + 24 * hour).toISOString());
    await doctor.shutdown();
    const resumed = new DoctorService(deps);
    await resumed.initialize();
    jump(23 * hour);
    await resumed.check();
    expect(run).toHaveBeenCalledTimes(2);
    jump(hour);
    await resumed.check();
    expect(run).toHaveBeenCalledTimes(3);
    expect(resumed.status().repairs[0]?.circuitUntil).toBeNull();
  });

  it('keeps a night repair that worked on the page and out of the morning message', async () => {
    let state = health(item('asr', 'failing', 'asr.worker'));
    const run = vi.fn(async () => { state = health(item('asr', 'ok')); return 'recovered' as const; });
    const { doctor, sent, jump } = await prepare(at('03:00'), () => state, { asr: { eligible: () => true, run } });
    await doctor.check();
    expect(run).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
    expect(doctor.status().repairs[0]).toMatchObject({ heldForMorning: true, result: 'recovered' });
    jump(6 * 60 * 60_000);
    await doctor.check();
    await doctor.check();
    expect(sent).toEqual([]);
  });

  it('keeps the doctor reporting when repairs are off and never acts on uncertain delivery by itself', async () => {
    let state = health(item('wechat', 'failing', 'wechat.stale'));
    const run = vi.fn(async () => 'failed' as const);
    const { doctor, sent, jump } = await prepare(at('12:00'), () => state, { wechat: { eligible: () => true, run }, qq: { eligible: () => true, run } });
    await doctor.setAutoRepair(false);
    for (let minute = 0; minute <= 31; minute++) { await doctor.check(); jump(60_000); }
    expect(run).not.toHaveBeenCalled();
    expect(sent[0]).toMatch(/心跳/);
    await doctor.setAutoRepair(true);
    state = health(item('wechat', 'failing', 'wechat.uncertain'), item('wechat', 'failing', 'wechat.send_receipt_unconfirmed'),
      item('wechat-group-digest', 'failing', 'wechat.digest_delivery_uncertain'), item('qq', 'failing', 'qq.uncertain'));
    await doctor.check();
    await doctor.check();
    expect(run).not.toHaveBeenCalled();
    expect(doctor.status().repairs).toEqual([]);
  });

  it('caps attempts to three per rolling day and honors the two-hour Minecraft interval', async () => {
    const run = vi.fn(async () => 'recovered' as const);
    const { doctor, jump } = await prepare(at('10:00'), () => health(),
      { minecraft: { observed: () => true, eligible: () => true, run } });
    const hour = 60 * 60_000;
    await doctor.check();
    jump(hour);
    await doctor.check();
    expect(run).toHaveBeenCalledTimes(1);
    for (const hours of [1, 2, 2]) { jump(hours * hour); await doctor.check(); }
    expect(run).toHaveBeenCalledTimes(3);
  });
});
