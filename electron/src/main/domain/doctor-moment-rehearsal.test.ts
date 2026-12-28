import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HealthSnapshot } from '../../shared/attention';
import { doctorMomentRehearsalSchema, type DoctorMomentRehearsalResult, type DoctorSelfTestResult } from '../../shared/doctor';
import type { WeChatChannelState } from '../../shared/wechat-channel';
import { applyRehearsal, beginRehearsal, healthAfterRehearsal, rehearsalDue, rehearsalFindings } from './doctor-moment-rehearsal';
import { DoctorService } from './doctor-service';

const TZ = 'Asia/Shanghai', at = (time: string, day = '16'): Date => new Date(`2026-11-${day}T${time}:00+08:00`);
const fresh = () => doctorMomentRehearsalSchema.parse({});

describe('daily Moments rehearsal', () => {
  it('runs once a day after seven, tries a failure again after half an hour, and stops after two', () => {
    expect(rehearsalDue(fresh(), at('06:59'), TZ)).toBe(false);
    let state = beginRehearsal(fresh(), at('07:01'), TZ);
    state = applyRehearsal(state, { status: 'failed', stage: 'visibility' }, at('07:02'));
    expect(rehearsalFindings(state)).toEqual([]);
    expect([rehearsalDue(state, at('07:20'), TZ), rehearsalDue(state, at('07:31'), TZ)]).toEqual([false, true]);
    state = applyRehearsal(beginRehearsal(state, at('07:31'), TZ), { status: 'failed', stage: 'visibility' }, at('07:32'));
    expect(rehearsalFindings(state)).toEqual([{ key: 'wechat-moments:wechat.momentRehearsalFailed', feature: 'wechat-moments', code: 'wechat.momentRehearsalFailed', severity: 'warning', event: false, detail: 'visibility' }]);
    expect([rehearsalDue(state, at('20:00'), TZ), rehearsalDue(state, at('07:00', '17'), TZ)]).toEqual([false, true]);
    state = applyRehearsal(beginRehearsal(state, at('07:00', '17'), TZ), { status: 'passed' }, at('07:01', '17'));
    expect(rehearsalFindings(state)).toEqual([]); expect(rehearsalDue(state, at('12:00', '17'), TZ)).toBe(false);
  });

  it('gives way to the owner without counting that as a failure, and gives up for the day after six tries', () => {
    let state = fresh();
    for (let n = 0; n < 6; n++) { const now = new Date(+at('07:00') + n * 31 * 60_000); expect(rehearsalDue(state, now, TZ)).toBe(true); state = applyRehearsal(beginRehearsal(state, now, TZ), { status: 'skipped' }, now); }
    expect(rehearsalDue(state, at('20:00'), TZ)).toBe(false); expect(state).toMatchObject({ failures: 0, last: null });
  });

  it('treats an earlier failed post as mended once a later rehearsal passes', () => {
    const item = { feature: 'wechat-moments' as const, state: 'failing' as const, errorCode: 'wechat.momentWindowError', failures: 1, lastSuccessAt: null, lastFailureAt: at('22:00', '15').toISOString(), sinceLaunch: false };
    const health = (patch: Partial<typeof item> = {}): HealthSnapshot => ({ checkedAt: at('08:00').toISOString(), issues: 1, items: [{ ...item, ...patch }] });
    const passed = { ...fresh(), passedAt: at('07:01').toISOString() };
    expect(healthAfterRehearsal(health(), fresh()).items).toHaveLength(1); expect(healthAfterRehearsal(health(), passed).items).toEqual([]);
    expect(healthAfterRehearsal(health({ lastFailureAt: at('09:00').toISOString() }), passed).items).toHaveLength(1);
    // Whether that post went out is still the owner's to check.
    expect(healthAfterRehearsal(health({ errorCode: 'wechat.momentUncertain' }), passed).items).toHaveLength(1);
  });

  let root = '';
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  it('follows a send test that passed, only while the owner uses Moments, and tells them the same morning', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-rehearsal-'));
    let now = at('07:05'), wanted = false, send: DoctorSelfTestResult['status'] = 'failed';
    const run = vi.fn(async (): Promise<DoctorMomentRehearsalResult> => ({ status: 'failed', stage: 'visibility' })), sent: string[] = [];
    const doctor = new DoctorService({ path: join(root, 'doctor.json'), timeZone: TZ, now: () => now, available: () => true, changed: () => undefined, diskFree: async () => null,
      inputs: async () => ({ health: { checkedAt: now.toISOString(), items: [], issues: 0 }, wechat: { configured: true } as WeChatChannelState }),
      sendQq: async text => { sent.push(text); return true; }, notifyDesktop: () => true, momentRehearsal: { wanted: async () => wanted, run },
      wechatSelfTest: async () => ({ status: send, code: send === 'passed' ? null : 'self_test_send', durationMs: 1,
        stages: { lock: true, open: true, title: true, paste: true, click: true, ocrReceipt: true, dbReceipt: send === 'passed' } }) });
    await doctor.initialize();
    const minutes = async (count: number) => { for (let n = 0; n < count; n++) { now = new Date(+now + 60_000); await doctor.check(); } };
    await minutes(2); expect(run).not.toHaveBeenCalled();
    send = 'passed'; now = at('07:40'); await minutes(2); expect(run).not.toHaveBeenCalled();
    wanted = true; await minutes(1); expect(run).toHaveBeenCalledOnce();
    now = at('08:20'); await minutes(32); expect(run).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(1); expect(sent[0]).toContain('朋友圈：卡在「设置可见范围」'); expect(sent[0]).toContain('怎么办：急着发的话先用手机发');
    await doctor.shutdown();
  });
});
