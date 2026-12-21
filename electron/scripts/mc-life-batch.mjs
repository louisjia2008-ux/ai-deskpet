import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { parseThresholds, thresholdOptions } from './mc-life-thresholds.mjs';
import { knowledgeEnv, knowledgeOptions, knowledgePlan, recordLearning } from './mc-life-knowledge.mjs';

const script = fileURLToPath(import.meta.url);
const electron = dirname(dirname(script));
const defaultTemplate = resolve(electron, '../../output/codex-mc-body-spike-20261120/runs/nav-plains');

export function parseBatch(args) {
  // parseArgs otherwise treats a signed Minecraft seed following --seeds as another flag.
  const cliArgs = [...args];
  const seedFlag = cliArgs.indexOf('--seeds');
  if (seedFlag >= 0 && /^-\d/u.test(cliArgs[seedFlag + 1] ?? ''))
    cliArgs.splice(seedFlag, 2, `--seeds=${cliArgs[seedFlag + 1]}`);
  const { values } = parseArgs({ args: cliArgs, options: {
    out: { type: 'string' }, seeds: { type: 'string', default: '22,20261209,33,7,101' },
    repeats: { type: 'string', default: '1' }, days: { type: 'string', default: '3' },
    'restart-after-days': { type: 'string' }, 'tick-rate': { type: 'string', default: '60' }, concurrency: { type: 'string', default: '3' },
    'port-base': { type: 'string', default: '25701' }, 'mod-dir': { type: 'string' }, template: { type: 'string' },
    'timeout-minutes': { type: 'string', default: '50' }, label: { type: 'string', default: '' },
    compare: { type: 'string' }, ...thresholdOptions, ...knowledgeOptions,
  } });
  if (!values.out) throw new Error('请用 --out 指定本轮的输出目录。');
  function positiveInteger(flag) {
    const n = Number(values[flag]);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--${flag} 需要正整数。`);
    return n;
  }
  const seeds = values.seeds.split(',').map(seed => seed.trim());
  if (seeds.some(seed => !/^[\p{L}\p{N}_-]+$/u.test(seed)) || new Set(seeds).size !== seeds.length)
    throw new Error('--seeds 需要逗号分隔的不重复种子，可使用数字、字母、下划线和短横线。');
  const days = positiveInteger('days');
  const restartAfter = values['restart-after-days'] === undefined ? null : positiveInteger('restart-after-days');
  if (restartAfter !== null && restartAfter >= days) throw new Error('--restart-after-days 必须小于 --days。');
  const repeats = positiveInteger('repeats');
  const portBase = positiveInteger('port-base');
  const lastPort = portBase + 2 * seeds.length * repeats - 1;
  if (portBase < 1024 || lastPort > 65535 || (portBase <= 25662 && lastPort >= 25661))
    throw new Error('本轮所有端口须在 1024 至 65535 之间，并避开 25661 和 25662。');
  const timeoutMs = Number(values['timeout-minutes']) * 60_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new Error('--timeout-minutes 超出计时范围。');
  const jobs = [];
  for (const seed of seeds) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      jobs.push({ seed, repeat, name: `${seed}-${repeat}`, port: portBase + 2 * jobs.length });
    }
  }
  const concurrency = Math.min(4, positiveInteger('concurrency'));
  return {
    out: resolve(values.out), jobs, days, restartAfter, tickRate: positiveInteger('tick-rate'),
    // Each world is a JVM of about 3 GB plus world generation: four at once at most.
    concurrency: values.sequential ? 1 : concurrency, timeoutMs, label: values.label,
    knowledge: knowledgePlan(values, jobs),
    modDir: resolve(values['mod-dir'] ?? join(electron, '../minecraft-mod')),
    template: resolve(values.template ?? defaultTemplate), compare: values.compare,
    thresholds: parseThresholds(values),
  };
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function stopGroup(pid) {
  // The detached Node harness is the group leader. Python and its JVM inherit that group,
  // including when the harness exits before its server.
  if (!pid) return;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (!signalGroup(pid, signal)) return;
    const deadline = Date.now() + 5000;
    for (;;) {
      const expired = Date.now() >= deadline;
      try {
        if (!signalGroup(pid, 0)) return;
      } catch (error) {
        // A probe can be denied while a detached child is exiting. Only ESRCH
        // proves it is gone. Never escalate a signal on an inconclusive probe.
        if (error.code !== 'EPERM' || expired) throw error;
      }
      if (expired) break;
      await delay(100);
    }
  }
  throw new Error(`无法确认本轮进程组 ${pid} 已退出。`);
}

export async function runHarness({ args, env, log, timeoutMs, signal }) {
  if (signal.aborted) return { status: 'crashed', reason: String(signal.reason) };
  const fd = openSync(log, 'wx');
  let child;
  try {
    child = spawn(process.execPath, args, { cwd: electron, env, detached: true, stdio: ['ignore', fd, fd] });
  } finally {
    closeSync(fd);
  }
  let timer;
  let onAbort;
  try {
    return await new Promise(resolveResult => {
      child.once('error', error => resolveResult({ status: 'crashed', reason: error.message }));
      child.once('close', (code, exitSignal) => resolveResult(code === 0
        ? { status: 'ok' }
        : { status: 'crashed', reason: `运行中断（${exitSignal ?? code}），详见 ${basename(log)}。` }));
      timer = setTimeout(() => resolveResult({ status: 'timed-out', reason: `超过 ${timeoutMs / 60_000} 分钟。` }), timeoutMs);
      onAbort = () => resolveResult({ status: 'crashed', reason: String(signal.reason) });
      signal.addEventListener('abort', onAbort, { once: true });
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    await stopGroup(child.pid);
  }
}

/** The second process sees the same world's absolute tick counter. Only sample counters are additive. */
export function combineAfterRestart(first, second) {
  const a = first.end, b = second.initial;
  if (first.seed !== second.seed || !a?.worldId || a.worldId !== b?.worldId || !a.dimension || a.dimension !== b.dimension)
    throw new Error('重启后进入了不同的世界或维度。');
  if (!(b.tick >= a.tick && second.ticks > b.tick) || !Object.keys(second.skills).length)
    throw new Error('重启后时间倒退或没有继续行动。');
  if (!a.at || !b.at || !(Math.hypot(...a.at.map((v, i) => v - b.at[i])) <= 3))
    throw new Error('重启后位置不符。');
  for (const key of ['inventory', 'home', 'stats', 'farm']) {
    if (a[key] === undefined || !isDeepStrictEqual(a[key], b[key])) throw new Error(`重启前后记录不符（${key}）。`);
  }
  // Older harnesses omit these fields. Once recorded, they must survive the same-world restart.
  for (const key of ['pantry', 'granary', 'ironSearchDay', 'stoneSearchDay', 'mine', 'production', 'furnaceWork', 'stationWork', 'giftCount']) {
    if (!isDeepStrictEqual(a[key], b[key])) throw new Error(`重启前后记录不符（${key}）。`);
  }
  const skills = globalThis.structuredClone(first.skills);
  for (const [skill, entry] of Object.entries(second.skills)) {
    const total = skills[skill] ??= { ok: 0, failed: 0, reasons: {} };
    total.ok += entry.ok;
    total.failed += entry.failed;
    for (const [reason, count] of Object.entries(entry.reasons)) total.reasons[reason] = (total.reasons[reason] ?? 0) + count;
  }
  const checks = first.checks + second.checks, idleChecks = first.idleChecks + second.idleChecks;
  return {
    ...second, initial: first.initial, restart: { before: a, after: b }, skills, checks, idleChecks,
    aliveChecks: first.aliveChecks + second.aliveChecks, idleShare: checks ? idleChecks / checks : null,
    deaths: [...first.deaths, ...second.deaths], modelCalls: first.modelCalls + second.modelCalls,
    remarks: first.remarks + second.remarks,
  };
}

async function runWorld(batch, compiled, job, dir, signal) {
  const deadline = Date.now() + batch.timeoutMs;
  const targets = batch.restartAfter === null ? [batch.days] : [batch.restartAfter, batch.days];
  const path = join(dir, 'report.json');
  let first;
  for (const target of targets) {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) return { status: 'timed-out', reason: '已用完本轮时限。' };
    const result = await runHarness({
      args: [join(compiled, 'main/minecraft/life/run-harness.js'), dir, job.seed, String(target), String(batch.tickRate), batch.template],
      env: { ...knowledgeEnv(batch, electron),
        ...(process.env.DESKPET_LIFE_DECISIONS ? { DESKPET_LIFE_DECISIONS: join(dir, 'decisions.jsonl') } : {}),
        DESKPET_MOD_DIR: batch.modDir, DESKPET_HARNESS_PORT: String(job.port) },
      log: join(dir, first ? 'resume.log' : 'harness.log'), timeoutMs, signal,
    });
    if (result.status !== 'ok') return result;
    try {
      const report = JSON.parse(readFileSync(path, 'utf8'));
      if (report.seed !== job.seed || !Number.isFinite(report.ticks) || report.ticks < target * 24_000)
        throw new Error('运行提前结束，记录的种子或游戏时长与本轮不符。');
      if (!first && (!report.initial?.inventory || Object.keys(report.initial.inventory).length))
        throw new Error('新世界缺少空背包起点。');
      if (target !== batch.days) {
        first = report;
        renameSync(path, join(dir, 'before-restart.json'));
      } else if (first) {
        renameSync(path, join(dir, 'after-restart.json'));
        const combined = combineAfterRestart(first, report);
        writeFileSync(path, JSON.stringify(combined, null, 2) + '\n', { flag: 'wx' });
      }
    } catch (error) {
      return { status: 'crashed', reason: error.message };
    }
  }
  recordLearning(batch, electron, compiled, dir);
  return { status: 'ok' };
}

function prepare(batch) {
  mkdirSync(batch.out, { recursive: true });
  const destinations = ['summary.json', 'summary.md', 'deaths.md', 'learning-curve.json', 'learning-curve.md',
    ...batch.jobs.map(job => job.name)];
  const conflict = destinations.find(name => existsSync(join(batch.out, name)));
  if (conflict) throw new Error(`${join(batch.out, conflict)} 已存在，请为本轮选择新的输出目录。`);
  const compiled = join(batch.out, '.harness');
  mkdirSync(compiled); // Reserve this batch before creating worlds. Never reuse timelines or saves.
  for (const job of batch.jobs) mkdirSync(join(batch.out, job.name));
  return compiled;
}

async function main(args) {
  const batch = parseBatch(args);
  const compiled = prepare(batch);
  const controller = new globalThis.AbortController();
  const interrupted = signal => controller.abort(`本轮收到 ${signal}，运行已中止。`);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const sig of signals) process.on(sig, interrupted);
  try {
    try {
      // Use the project's already installed tsc, with the same arguments as the single-run harness.
      execFileSync(process.execPath, [
        join(electron, 'node_modules/typescript/bin/tsc'), '--outDir', compiled, '--rootDir', 'src',
        '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--resolveJsonModule', '--skipLibCheck', '--types', 'node',
        'src/main/minecraft/life/run-harness.ts',
      ], { cwd: electron, stdio: 'inherit' });
    } catch {
      controller.abort('编译失败，本轮未开始。');
    }
    const jobs = batch.jobs.values();
    async function worker() {
      for (const job of jobs) {
        const dir = join(batch.out, job.name);
        const startedAt = controller.signal.aborted ? null : new Date().toISOString();
        let result;
        try {
          result = await runWorld(batch, compiled, job, dir, controller.signal);
          if (batch.knowledge && result.status !== 'ok') controller.abort('学习序列中断。');
        } catch (error) {
          // In particular, don't start another world if cleanup of this group failed.
          result = { status: 'crashed', reason: error.message };
          controller.abort(error.message);
        }
        const record = { ...job, ...result, startedAt, finishedAt: new Date().toISOString() };
        writeFileSync(join(dir, 'run-status.json'), JSON.stringify(record, null, 2) + '\n');
        process.stdout.write(`${job.name}  ${result.status}\n`);
      }
    }
    // Wait for every worker to release its group even if another worker loses write access.
    const workers = Array.from({ length: Math.min(batch.concurrency, batch.jobs.length) }, () =>
      worker().catch(error => { controller.abort(error.message); throw error; }));
    const outcomes = await Promise.allSettled(workers);
    const rejected = outcomes.find(outcome => outcome.status === 'rejected');
    if (rejected) throw rejected.reason;

    const { writeSummary } = await import('./mc-life-summary.mjs');
    const summary = await writeSummary({ runsDir: batch.out, runNames: batch.jobs.map(job => job.name),
      label: batch.label, compare: batch.compare, thresholds: batch.thresholds });
    process.stdout.write([summary.acceptance.passed ? 'PASS' : 'FAIL', ...summary.acceptance.reasons].join('\n') + '\n');
    return summary.acceptance.passed && !controller.signal.aborted ? 0 : 1;
  } finally {
    for (const sig of signals) process.removeListener(sig, interrupted);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write(error.message + '\n');
    process.exitCode = 2;
  });
}
