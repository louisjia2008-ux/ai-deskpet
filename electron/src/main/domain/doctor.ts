import type { HealthItem, HealthSnapshot } from '../../shared/attention';
import { DOCTOR_FEATURES, closesWithoutRecovery, describeDoctorCase, doctorClock, safeDoctorCode, safeDoctorDetail, safeDoctorFeature, type DoctorCase } from '../../shared/doctor';
import type { WeChatChannelState } from '../../shared/wechat-channel';
import { doctorRunbook, doctorStaticAdvice, groupDoctorProblems } from './doctor-runbook';

/** What one check found. Codes, counts and times only. */
export interface DoctorFinding {
  key: string; feature: string; code: string; severity: 'error' | 'warning'; event: boolean; detail: string | null;
}
export interface DoctorExtras {
  /** null when the free space could not be read. */
  diskFreeBytes: number | null;
  /** When the previous run started, if it never reached a normal shutdown. */
  uncleanExitOf: string | null;
  wechat: WeChatChannelState | null;
}

const GB = 1024 ** 3;
export const DISK_WARNING_BYTES = 10 * GB;
export const DISK_CRITICAL_BYTES = 3 * GB;
/** Proactive QQ messages a day; anything beyond goes to a desktop notification. */
export const DOCTOR_DAILY_LIMIT = 6;
const MAX_CASES = 200;
// Owner messages she is not expected to answer; skipping them is normal.
const UNREMARKABLE_KINDS = new Set(['sticker', 'system', 'recall', 'call', 'friend_rate_limited']);
const SERIOUS = /^(?:wechat\.(?:stale|stopped|degraded|[a-z_]+)|qq\.offline|telegram\.offline|provider\.(?:authentication|quota)|asr\.(?:worker|runtime)|diary\.storage)$/u;
// Worth knowing about, not about to stop her answering.
const MINOR = new Set(['wechat.uncertain', 'wechat.send_receipt_unconfirmed', 'wechat.send_receipt_unstored', 'wechat.friend_rate_limited', 'wechat.friend_send_uncertain', 'wechat.momentPreviewFallback', 'provider.rateLimit', 'proactive.screenUnknown', 'proactive.speechBusy']);

function healthFinding(item: HealthItem, wechat: WeChatChannelState | null): DoctorFinding | null {
  if (item.state !== 'failing' || !item.errorCode) return null;
  if (item.errorCode === 'wechat.dropped') {
    // Dropped messages are events, projected once from the listener below.
    return wechat?.droppedAt ? droppedFinding(wechat) : null;
  }
  if (item.feature === 'knowledge') {
    const code = item.errorCode === 'knowledge.embeddingModelMissing' ? item.errorCode
      : item.failures >= 2 ? 'knowledge.indexRepeatedFailures' : null;
    return code ? { key: `knowledge:${code}`, feature: 'knowledge', code,
      severity: 'warning', event: false, detail: item.failures ? String(item.failures) : null } : null;
  }
  const feature = safeDoctorFeature(item.feature);
  const reconnectable = item.connectionOffline && (feature === 'qq' || feature === 'telegram') &&
    !/(?:auth|credential|storage|targetBlocked|processing|invalid|rateLimit|quota|http4)/iu.test(item.errorCode);
  const code = safeDoctorCode(reconnectable ? `${feature}.offline` : item.errorCode);
  const scope = item.ordinal === undefined || !Number.isSafeInteger(item.ordinal) || item.ordinal < 1 ? feature : `${feature}:${item.ordinal}`;
  const stage = feature === 'wechat-moments' ? item.momentStage : undefined;
  return { key: `${scope}:${code}${stage ? `:${stage}` : ''}`, feature, code, event: false,
    severity: MINOR.has(code) || !SERIOUS.test(code) ? 'warning' : 'error', detail: safeDoctorDetail(stage ?? (item.failures ? String(item.failures) : null)) };
}

const droppedFinding = (wechat: WeChatChannelState): DoctorFinding => ({ key: `wechat.dropped@${wechat.droppedAt}`, feature: 'wechat', code: 'wechat.dropped',
  severity: 'error', event: true, detail: String(wechat.dropped) });

export const acknowledgedDoctorKeys = (health: HealthSnapshot, wechat: WeChatChannelState | null): ReadonlySet<string> =>
  new Set(health.items.flatMap(item => {
    const finding = item.acknowledged ? healthFinding(item, wechat) : null;
    return finding ? [finding.key] : [];
  }));

/** Turn one health snapshot and the doctor's own checks into findings. */
export const doctorFindings = (health: HealthSnapshot, extras: DoctorExtras): DoctorFinding[] => {
  const findings: DoctorFinding[] = health.items.flatMap(item => {
    const finding = !item.acknowledged && item.errorCode !== 'wechat.dropped' ? healthFinding(item, extras.wechat) : null;
    return finding ? [finding] : [];
  });
  const wechat = extras.wechat;
  if (wechat?.configured && !wechat.paused) {
    if (wechat.dropped && wechat.droppedAt && !health.items.some(item => item.acknowledged && item.errorCode === 'wechat.dropped'))
      findings.push(droppedFinding(wechat));
    // One notice per kind while it stays in the listener's last-day window.
    for (const kind of wechat.skipped ? wechat.skippedKinds ?? [] : []) {
      if (!UNREMARKABLE_KINDS.has(kind)) {
        const safeKind = safeDoctorDetail(kind) ?? 'other';
        findings.push({ key: `wechat.skipped:${safeKind}`, feature: 'wechat', code: 'wechat.skipped', severity: 'warning', event: true, detail: safeKind });
      }
    }
  }
  if (extras.diskFreeBytes !== null && extras.diskFreeBytes < DISK_WARNING_BYTES) {
    const critical = extras.diskFreeBytes < DISK_CRITICAL_BYTES;
    findings.push({ key: critical ? 'system:diskCritical' : 'system:diskLow', feature: 'system', code: critical ? 'system.diskCritical' : 'system.diskLow',
      severity: critical ? 'error' : 'warning', event: false, detail: `${(extras.diskFreeBytes / GB).toFixed(1)} GB` });
  }
  if (extras.uncleanExitOf) findings.push({ key: `app.uncleanExit@${extras.uncleanExitOf}`, feature: 'app', code: 'app.uncleanExit',
    severity: 'warning', event: true, detail: extras.uncleanExitOf });
  return findings;
};

// These hold several unrelated checks, so a new code there is a new problem rather than the old one in other words.
const MIXED_FEATURES = new Set(['wechat', 'system', 'provider', 'app', 'minecraft']);
const scopeOf = (entry: Pick<DoctorCase, 'key' | 'code'>): string => entry.key.split(`:${entry.code}`)[0]!;

/** Open, update and close cases. A problem must still be there at the next check before it is reported, except one-off events. */
export const reconcileDoctor = (cases: readonly DoctorCase[], findings: readonly DoctorFinding[], now: Date,
  acknowledged: ReadonlySet<string> = new Set()): DoctorCase[] => {
  const at = now.toISOString(), current = new Map(findings.filter(finding => !acknowledged.has(finding.key)).map(finding => [finding.key, finding]));
  const gone: DoctorCase[] = [];
  const next = cases.map(entry => {
    if (entry.resolvedAt !== null) return entry;
    if (acknowledged.has(entry.key)) return { ...entry, resolvedAt: at, acknowledged: true as const };
    const finding = current.get(entry.key);
    if (!finding) { const closed = { ...entry, resolvedAt: at }; gone.push(closed); return closed; }
    current.delete(entry.key);
    return { ...entry, seen: entry.seen + 1, lastSeenAt: at, detail: finding.detail, severity: finding.severity };
  });
  for (const finding of current.values()) {
    // A feature that fails at another step has still been broken since the first one.
    const before = finding.event || MIXED_FEATURES.has(finding.feature) ? undefined
      : gone.find(entry => !entry.event && !entry.recoveryReported && entry.feature === finding.feature && scopeOf(entry) === scopeOf(finding));
    if (before) before.recoveryReported = true;
    next.push({ ...finding, openedAt: before?.openedAt ?? at, lastSeenAt: at, resolvedAt: null, seen: before ? before.seen + 1 : 1,
      reported: before && doctorPatience(before) === doctorPatience(finding) ? before.reported : null,
      reportedAt: before && doctorPatience(before) === doctorPatience(finding) ? before.reportedAt : null, recoveryReported: false });
  }
  return retainDoctorCases(next);
};

export const retainDoctorCases = (next: DoctorCase[]): DoctorCase[] => {
  // Keep every open case and the newest closed ones.
  const closed = next.filter(entry => entry.resolvedAt !== null).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const keep = new Set(closed.slice(0, Math.max(0, MAX_CASES - next.filter(entry => entry.resolvedAt === null).length)));
  return next.filter(entry => entry.resolvedAt === null || keep.has(entry));
};

export interface DoctorReport { problems: DoctorCase[]; recovered: DoctorCase[] }

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const URGENT = new Set(['system.diskCritical', 'wechat.vmDiskCritical']);
/** Nothing repairs these by itself, so waiting only costs the owner time. */
const TELL_NOW = new Set([...URGENT, 'provider.authentication', 'provider.quota', 'wechat.dropped', 'wechat.momentRestricted']);
/** Already seen on two days or tries before it becomes a finding, or it stays broken until someone looks. */
const TELL_SOON = new Set(['provider.selfTestFailed', 'provider.selfTestSlow', 'wechat.selfTestSkipped', 'wechat.selfTestUncertain', 'minecraft.gaveUp', 'diary.storage', 'wechat.momentRehearsalFailed']);
/** The owner can do nothing with these. They stay on the 运行状态 page. */
const PAGE_ONLY = new Set(['app.uncleanExit', 'wechat.skipped', 'qq.uncertain']);

/** How long a problem may last before the owner hears of it, or null for never. Most faults mend themselves within minutes,
 * and something that runs once a day has only failed twice in a row after a little more than a day. */
export const doctorPatience = (entry: Pick<DoctorCase, 'code' | 'feature' | 'severity' | 'event'>): number | null =>
  PAGE_ONLY.has(entry.code) ? null : TELL_NOW.has(entry.code) ? 0
    : TELL_SOON.has(entry.code) || !entry.event && entry.severity === 'error' && ['wechat', 'qq', 'telegram'].includes(entry.feature) ? 30 * MINUTE : 26 * 60 * MINUTE;

/** Told once, then again after 1, 3 and 7 days and weekly from there. */
const reminders = (age: number): number => age < DAY ? 0 : age < 3 * DAY ? 1 : age < 7 * DAY ? 2 : 3 + Math.floor((age - 7 * DAY) / (7 * DAY));
const due = (entry: DoctorCase, now: number): boolean => {
  const patience = doctorPatience(entry), opened = Date.parse(entry.openedAt);
  if (entry.resolvedAt !== null || patience === null || now - opened < patience) return false;
  // A night asleep is not half an hour of trouble: those minutes must have been watched.
  if (!entry.event && !URGENT.has(entry.code) && entry.seen < (patience === 30 * MINUTE ? 15 : 2)) return false;
  if (entry.reported === null || entry.reported === 'held' || !entry.reportedAt) return true;
  return !entry.event && reminders(now - opened) > reminders(Date.parse(entry.reportedAt) - opened);
};

/** A newly confirmed symptom may belong to a root cause whose older symptom was already reported. */
const rootCauseContext = (selected: DoctorCase[], cases: readonly DoctorCase[]): DoctorCase[] => {
  const result = new Set(selected);
  for (const group of groupDoctorProblems(cases.filter(entry => entry.resolvedAt === null || selected.includes(entry))))
    if (group.title && group.entries.some(entry => result.has(entry))) group.entries.forEach(entry => result.add(entry));
  return [...result];
};

/** What to tell the owner now. During quiet hours only a nearly full disk; whatever is still broken in the morning comes then,
 * and what mended itself overnight is never mentioned. */
export const planDoctorReport = (cases: readonly DoctorCase[], quiet: boolean, now: Date): DoctorReport => {
  const ripe = cases.filter(entry => due(entry, now.getTime()));
  if (quiet) return { problems: ripe.filter(entry => URGENT.has(entry.code)), recovered: [] };
  return { problems: rootCauseContext(ripe, cases),
    recovered: cases.filter(entry => entry.resolvedAt !== null && !entry.event && !closesWithoutRecovery(entry.code) && !entry.recoveryReported && !entry.acknowledged
      && (entry.reported === 'qq' || entry.reported === 'desktop')) };
};

const brokenFor = (entry: DoctorCase, now: Date, timeZone?: string): string => {
  const age = now.getTime() - Date.parse(entry.openedAt);
  return entry.event || age < DAY ? '' : `已经 ${Math.floor(age / DAY)} 天了（${doctorClock(entry.openedAt, timeZone)} 起）。`;
};

/** Each problem comes with its likely cause and what to do, so the owner need not look anything up. */
export const formatDoctorReport = (report: DoctorReport, now: Date, timeZone?: string, diagnosis?: string | null): string | null => {
  const lines: string[] = [];
  if (report.problems.length) {
    const groups = groupDoctorProblems(report.problems), long = report.problems.every(entry => brokenFor(entry, now, timeZone));
    lines.push(long ? `【医生】有 ${groups.length} 件事坏了一天以上：` : `【医生】发现 ${groups.length} 个问题：`);
    groups.forEach((group, index) => {
      if (group.title) {
        lines.push(`${index + 1}. ${group.title}：`);
        group.entries.forEach(entry => lines.push(`  - ${describeDoctorCase(entry, timeZone)}${brokenFor(entry, now, timeZone)}`));
      } else lines.push(`${index + 1}. ${describeDoctorCase(group.entries[0]!, timeZone)}${brokenFor(group.entries[0]!, now, timeZone)}`);
      const { causes, actions } = doctorRunbook(group.entries[0]!.code);
      lines.push(`   可能是：${causes.join('，或')}。`, `   怎么办：${actions[0]!}`);
    });
  }
  if (report.recovered.length) {
    const names = [...new Set(report.recovered.map(entry => DOCTOR_FEATURES[safeDoctorFeature(entry.feature)]))].join('、');
    lines.push(report.problems.length ? `已恢复：${names}。` : `【医生】已恢复：${names}。`);
  }
  if (!lines.length) return null;
  if (report.problems.length) { if (diagnosis) lines.push(`医生的看法：${diagnosis}`); lines.push('详情见桌宠「动态 → 医生」。'); }
  return lines.join('\n');
};

/** The owner's 「体检」: everything the doctor can see right now. */
export const formatCheckup = (health: HealthSnapshot, findings: readonly DoctorFinding[], diskFreeBytes: number | null, now: Date, timeZone?: string, diagnosis?: string | null): string => {
  const name = (feature: string): string => DOCTOR_FEATURES[safeDoctorFeature(feature)]!;
  const by = (state: string): string[] => health.items.filter(item => item.state === state).map(item => name(item.feature));
  const acknowledged = [...new Set(health.items.filter(item => item.state === 'failing' && item.acknowledged).map(item => name(item.feature)))];
  const lines = [`【医生】体检结果（${doctorClock(now.toISOString(), timeZone)}）`];
  const groups = groupDoctorProblems(findings);
  lines.push(groups.length ? `异常 ${groups.length} 项：` : '没有发现异常。');
  for (const group of groups) {
    if (group.title) lines.push(`- ${group.title}：`);
    for (const finding of group.entries) lines.push(`${group.title ? '  ' : ''}- ${describeDoctorCase(finding, timeZone)}`);
  }
  if (acknowledged.length) lines.push(`已知道：${acknowledged.join('、')}`);
  const ok = by('ok'), waiting = by('waiting'), off = by('off');
  if (ok.length) lines.push(`正常：${ok.join('、')}`);
  if (waiting.length) lines.push(`还没运行过：${waiting.join('、')}`);
  if (off.length) lines.push(`未开启：${off.join('、')}`);
  if (diskFreeBytes !== null) lines.push(`系统盘剩余 ${(diskFreeBytes / GB).toFixed(1)} GB。`);
  lines.push(diagnosis ? `医生的看法：${diagnosis}` : doctorStaticAdvice(findings));
  return lines.join('\n');
};

/** Migrate v1 case metadata without ever persisting arbitrary upstream error text. */
export const sanitizeDoctorCase = (entry: DoctorCase): DoctorCase => {
  const code = safeDoctorCode(entry.code), feature = safeDoctorFeature(entry.feature), detail = safeDoctorDetail(entry.detail);
  let key = `${feature}:${code}`;
  if (entry.key === key || new RegExp(`^${feature}:[0-9]{1,6}:` + code.replaceAll('.', '\\.') + '$', 'u').test(entry.key)) key = entry.key;
  if (code === 'system.diskCritical' || code === 'system.diskLow') key = code.replace('.', ':');
  if (code === 'app.uncleanExit') key = `app.uncleanExit@${detail ?? entry.openedAt}`;
  if (code === 'wechat.dropped' && /^wechat\.dropped@\d{1,16}$/u.test(entry.key)) key = entry.key;
  if (code === 'wechat.skipped') key = `wechat.skipped:${detail ?? 'other'}`;
  return { ...entry, code, feature, detail, key };
};

/** 23:00–08:00 on the Mac's clock. */
export const isDoctorQuiet = (now: Date, timeZone?: string): boolean => {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone }).format(now));
  return hour >= 23 || hour < 8;
};
