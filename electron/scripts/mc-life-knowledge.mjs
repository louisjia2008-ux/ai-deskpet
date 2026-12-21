import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import process from 'node:process';

export const knowledgeOptions = {
  'knowledge-file': { type: 'string' },
  'knowledge-frozen': { type: 'boolean' },
  sequential: { type: 'boolean' },
};

export function knowledgePlan(values, jobs) {
  const frozen = !!values['knowledge-frozen'];
  if (frozen && !values['knowledge-file']) throw new Error('冻结时请用 --knowledge-file 指定已有的常识文件。');
  if (!values.sequential && !values['knowledge-file']) return null;
  if (!frozen && !values.sequential && jobs.length > 1)
    throw new Error('多个世界共用可写常识时需要 --sequential。');
  const file = resolve(values['knowledge-file'] || join(values.out, 'knowledge.json'));
  if (jobs.some(job => file === resolve(values.out, job.name) || file.startsWith(resolve(values.out, job.name) + sep)))
    throw new Error('请把常识文件放在各个世界目录之外。');
  return { file, frozen, digest: frozen ? digest(file) : null };
}

function digest(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function knowledgeEnv(batch, electron) {
  return { ...process.env, NODE_PATH: join(electron, 'node_modules'),
    DESKPET_BATCH_KNOWLEDGE: batch.knowledge?.file ?? '', DESKPET_BATCH_FROZEN: batch.knowledge?.frozen ? '1' : '0' };
}

export function recordLearning(batch, electron, compiled, dir) {
  if (!batch.knowledge) return;
  const { frozen, file, digest: expected } = batch.knowledge;
  if (frozen && digest(file) !== expected) throw new Error('常识快照已变化。');
  const restart = batch.restartAfter === null ? 'single' : 'restart';
  execFileSync(process.execPath, [join(compiled, 'main/minecraft/life/run-harness.js'), '--finish-knowledge', dir, restart],
    { cwd: electron, env: knowledgeEnv(batch, electron), stdio: 'inherit' });
  if (frozen && digest(file) !== expected) throw new Error('冻结的常识文件发生了写入。');
  writeCurve(batch);
}

export function writeCurve(batch) {
  const rows = [];
  for (const [i, job] of batch.jobs.entries()) {
    const path = join(batch.out, job.name, 'knowledge-summary.json');
    if (existsSync(path)) rows.push({ index: i + 1, ...JSON.parse(readFileSync(path, 'utf8')) });
  }
  const lines = ['# 跨世界学习曲线', '', '|序号|死亡|受伤|事故|事故组|规则|生效|矛盾|新增/合并/退役|',
    '|---:|---:|---:|---:|---:|---:|---:|---:|---|'];
  for (const r of rows) {
    const c = r.changes, delta = c ? [c.added, c.merged, c.retired].join('/') : '冻结';
    lines.push('|' + [r.index, r.deaths, r.hits, r.incidents, r.entries, r.rules, r.active, r.conflicts, delta].join('|') + '|');
  }
  writeFileSync(join(batch.out, 'learning-curve.json'), JSON.stringify(rows, null, 2) + '\n');
  writeFileSync(join(batch.out, 'learning-curve.md'), lines.join('\n') + '\n');
}
