// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mergedDeadlineTable } from '../../../tests/support/merged-deadline-table';
import { DomainRepository } from '../domain';
import { webToolContent } from '../tools/web-content';
import { WorkspaceAccess } from '../tools/workspace';
import { AgentRuntime } from './agent-runtime';
import type { AgentRunControls, ModelDriver, ModelTurnMessage } from './agent-runtime';
import { EffectLedger } from './effect-ledger';
import { PermissionGate } from './permissions';
import { TaskEventStream } from './task-event-stream';
import { ToolFailure } from './tool-failure';
import { ToolRegistry } from './tool-registry';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const fixture = async (pageText = 'Example: deadline December 20, 2026.', contentType = 'text/plain') => {
  const root = await mkdtemp(join(tmpdir(), 'deskpet-file-delivery-')); roots.push(root);
  const repository = new DomainRepository(join(root, 'profile.enc.json'), { getVaultKey: async () => Buffer.alloc(32, 13) });
  await repository.initialize();
  const events = new TaskEventStream(join(root, 'events.jsonl')); await events.initialize();
  const tools = new ToolRegistry(), permissions = new PermissionGate(repository);
  await permissions.grant('web.read', 'session');
  const directory = join(root, 'workspace'); await mkdir(directory);
  const workspace = new WorkspaceAccess(directory);
  const write = vi.fn(async (input: { path: string; content: string }) => {
    await workspace.write(input.path, input.content);
    return { path: input.path, written: true, bytes: Buffer.byteLength(input.content),
      sha256: createHash('sha256').update(input.content).digest('hex') };
  });
  tools.register({ id: 'web.read', title: 'Read', capabilityId: 'web.read', risk: 'medium', sideEffect: false,
    inputSchema: z.object({ url: z.string() }), execute: async input => {
      if ((input as { url: string }).url.endsWith('/ok')) return webToolContent({ url: 'https://example.org/ok', text: pageText, contentType });
      throw new ToolFailure('tool.network');
    } });
  tools.register({ id: 'workspace.write', title: 'Write', capabilityId: 'workspace.write', risk: 'high', sideEffect: true,
    inputSchema: z.object({ path: z.string(), content: z.string() }), execute: input => write(input as { path: string; content: string }) });
  tools.register({ id: 'task.update', title: 'Plan', capabilityId: 'task.records', risk: 'low', sideEffect: false,
    inputSchema: z.object({}), execute: async () => ({}) });
  const runtime = new AgentRuntime(tools, permissions, new EffectLedger(repository), events, 12);
  const controls: AgentRunControls = { fileDelivery: true, wrapUpOnLimit: true };
  return { runtime, permissions, workspace, write, controls };
};
const read = (id: number) => ({ type: 'tools' as const, calls: [{ id: 'read-' + id, toolId: 'web.read', input: { url: 'https://example.org/' + (id === 1 ? 'ok' : id) } }] });
const writeCall = () => ({ type: 'tools' as const, calls: [{ id: 'write', toolId: 'workspace.write', effectKey: 'file-delivery-write', input: { path: 'reports/research.md', content: 'Verified fact. Other sources failed; further comparison is unverified.' } }] });

it('reserves an approved write after four web failures and marks the result as a partial draft', async () => {
  const f = await fixture(); let round = 0;
  const authorizeTool = vi.fn<NonNullable<AgentRunControls['authorizeTool']>>(async tool => f.permissions.authorizeOperation(tool.capabilityId, f.permissions.revision(tool.capabilityId)));
  const next = vi.fn<ModelDriver['next']>(async input => {
    round += 1;
    if (round <= 5) return read(round);
    expect(input.tools.map(tool => tool.id)).toEqual(['workspace.write', 'task.update']);
    expect(input.wrapUp).not.toBe(true);
    return round === 6 ? writeCall() : { type: 'final', content: 'The draft is saved with unresolved claims marked.' };
  });
  const result = await f.runtime.run('Research the sources and save reports/research.md.', { next }, randomUUID(), [], undefined, undefined, { ...f.controls, authorizeTool });
  expect(result).toMatchObject({ status: 'succeeded', limitReached: true, failuresExhausted: true, draftDelivered: true });
  expect(authorizeTool).toHaveBeenCalledOnce(); expect(f.write).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledTimes(7);
});

it('keeps the real write approval mandatory and never executes a denied closeout', async () => {
  const f = await fixture(); let round = 0;
  const authorizeTool = vi.fn(async () => undefined);
  const next: ModelDriver['next'] = async () => ++round <= 5 ? read(round) : writeCall();
  await expect(f.runtime.run('Research and save reports/research.md.', { next }, randomUUID(), [], undefined, undefined, { ...f.controls, authorizeTool })).rejects.toMatchObject({ code: 'tool.permission.workspace.write' });
  expect(authorizeTool).toHaveBeenCalledOnce(); expect(f.write).not.toHaveBeenCalled();
});

it('makes one bounded correction for a false final claim and reports a missing deliverable without looping', async () => {
  const f = await fixture();
  const next = vi.fn<ModelDriver['next']>(async () => ({ type: 'final', content: 'Saved successfully.' }));
  const result = await f.runtime.run('Write reports/research.md.', { next }, randomUUID(), [], undefined, undefined, f.controls);
  expect(result).toMatchObject({ status: 'succeeded', limitReached: true, deliveryIncomplete: true });
  expect(next).toHaveBeenCalledTimes(2); expect(f.write).not.toHaveBeenCalled();
  expect(next.mock.calls[1]![0].tools.map(tool => tool.id)).toEqual(['workspace.write', 'task.update']);
});

it('honours a follow-up cancelling the file while approval is pending', async () => {
  const f = await fixture(); let round = 0;
  const queued: ModelTurnMessage[] = [];
  const next: ModelDriver['next'] = async input => {
    round += 1;
    if (round <= 5) return read(round);
    if (round === 6) return writeCall();
    expect(input.messages.some(message => message.role === 'user' && message.content.includes('不要写文件'))).toBe(true);
    expect(input.messages.some(message => message.content.startsWith('The host is closing'))).toBe(false);
    return { type: 'final', content: 'One verified fact. The requested file was cancelled.' };
  };
  const result = await f.runtime.run('Research and save reports/research.md.', { next }, randomUUID(), [], undefined, undefined, {
    ...f.controls, drainFollowups: async () => queued.splice(0), authorizeTool: async () => { queued.push({ role: 'user', content: '不要写文件，只告诉我读到了什么。' }); return undefined; },
  });
  expect(result).toMatchObject({ status: 'succeeded' }); expect(result.limitReached).toBeUndefined(); expect(f.write).not.toHaveBeenCalled();
});

it('does not open a file delivery phase for a read-only answer', async () => {
  const f = await fixture(); let round = 0;
  const next: ModelDriver['next'] = async input => {
    round += 1;
    if (round <= 5) return read(round);
    expect(input.tools.some(tool => tool.id === 'web.read')).toBe(true);
    return { type: 'final', content: 'One verified fact; some sources could not be read.' };
  };
  const result = await f.runtime.run('Research and answer here.', { next }, randomUUID(), [], undefined, undefined, f.controls);
  expect(result.limitReached).toBeUndefined(); expect(f.write).not.toHaveBeenCalled();
});

it('resumes an unnamed file under the same path, requires approval, and reports a partial citation count from actual receipts', async () => {
  const f = await fixture(), id = randomUUID(), path = `reports/comparison-${id}.csv`;
  const goal = '查三所学校的报名截止日期，保存对比表。';
  const controls = { ...f.controls, fileRequest: { id, goal, followups: ['这次查两所学校的截止日期就好。'] } };
  const input = { path, content: 'Example,2026-12-20,https://example.org/ok' };
  const call = { type: 'tools' as const, calls: [{ id: 'save', toolId: 'workspace.write', effectKey: id, input }] };
  let round = 0;
  const next: ModelDriver['next'] = async request => {
    expect(request.holdFileReply).toBe(true);
    expect(request.messages.some(message => message.content.includes(path))).toBe(true);
    round++;
    if (round === 1) return read(1);
    if (round === 2) return call;
    return { type: 'final', content: 'All done.' };
  };
  await expect(f.runtime.run(goal, { next }, randomUUID(), [], undefined, undefined, {
    ...controls, authorizeTool: async () => undefined,
  })).rejects.toMatchObject({ code: 'tool.permission.workspace.write' });
  expect(f.write).not.toHaveBeenCalled();
  f.write.mockResolvedValueOnce({ path, written: true, bytes: Buffer.byteLength(input.content), sha256: createHash('sha256').update(input.content).digest('hex') });
  round = 0;
  const result = await f.runtime.run(goal, { next }, randomUUID(), [], undefined, undefined, { ...controls,
    authorizeTool: async tool => f.permissions.authorizeOperation(tool.capabilityId, f.permissions.revision(tool.capabilityId)) });
  expect(result).toMatchObject({ savedPaths: [path], draftDelivered: true, evidenceShortfall: { kind: 'deadlines', found: 1, expected: 2 } });
  expect(round).toBe(4);
});

it.each([
  { scenario: 'open days', dates: ['01', '02', '03'], verified: false },
  { scenario: 'application deadlines', dates: ['20', '21', '22'], verified: true },
])('checks a real saved CSV against the merged HTML table: $scenario', async ({ dates, verified }) => {
  const f = await fixture(mergedDeadlineTable, 'text/html');
  const id = randomUUID(), path = `reports/comparison-${id}.csv`;
  const goal = '查三所学校的报名截止日期，保存对比表。';
  const content = ['Alpha', 'Beta', 'Gamma'].map((name, i) => `${name},2026-12-${dates[i]},https://example.org/ok`).join('\n');
  const claim = `三校截止日期均已核实，已保存到 ${path}。`;
  let round = 0;
  const next: ModelDriver['next'] = async request => {
    expect(request.holdFileReply).toBe(true);
    if (++round === 1) return read(1);
    if (round === 2) return { type: 'tools', calls: [{ id: 'write', toolId: 'workspace.write', effectKey: id, input: { path, content } }] };
    if (round === 4) expect(request.messages.some(message => message.role === 'system' && message.content.includes('0/3'))).toBe(true);
    return { type: 'final', content: claim };
  };
  const result = await f.runtime.run(goal, { next }, id, [], undefined, undefined, {
    ...f.controls, fileRequest: { id, goal },
    authorizeTool: async tool => f.permissions.authorizeOperation(tool.capabilityId, f.permissions.revision(tool.capabilityId)),
  });
  expect(f.write).toHaveBeenCalledExactlyOnceWith({ path, content });
  expect(result).toMatchObject({ status: 'succeeded', savedPaths: [path] });
  expect(await f.workspace.read(path)).toBe(content);
  if (verified) {
    expect(result.evidenceShortfall).toBeUndefined(); expect(result.draftDelivered).toBeUndefined();
    expect(result.content).toBe(claim); expect(round).toBe(3);
  } else {
    expect(result).toMatchObject({ evidenceShortfall: { kind: 'deadlines', expected: 3, found: 0 }, content: '', draftDelivered: true });
    expect(round).toBe(4);
  }
});

it('refuses a stale write even if the model repeats it under a standing grant after cancellation', async () => {
  const f = await fixture(); await f.permissions.grant('workspace.write', 'session');
  let calls = 0;
  const result = await f.runtime.run('保存一份报告', { next: async () => ++calls === 1 ? writeCall() : { type: 'final', content: '好的。' } },
    randomUUID(), [], undefined, undefined, { ...f.controls, fileRequest: { id: 'turn', goal: '保存一份报告', followups: ['算了，不用保存。'] } });
  expect(result.status).toBe('succeeded');
  expect(result.savedPaths).toBeUndefined();
  expect(f.write).not.toHaveBeenCalled();
});

it.each([
  { description: 'only Alpha has a cited deadline', names: ['Alpha', 'Beta', 'Gamma'],
    source: 'Alpha University application deadline: December 20, 2026. No deadline is given for Beta University or Gamma University.' },
  { description: 'three names on the page explicitly refer to the same school', names: ['Alpha University (AU)', 'Alpha University', 'AU'],
    source: 'Alpha University (AU) application deadline: 20 December 2026.\nAlpha University application deadline: 20 December 2026.\nAU application deadline: 20 December 2026.' },
  { description: 'the adjacent HTML table is about open days', names: ['Alpha University', 'Beta University', 'Gamma University'],
    days: [20, 21, 22], contentType: 'text/html', source: '<table><tr><th>School</th><th>Application deadline</th></tr>' +
      '<tr><td>Alpha University</td><td>20 December 2026</td></tr></table><table><tr><th>Name</th><th>Open day</th></tr>' +
      '<tr><td>Beta University</td><td>21 December 2026</td></tr><tr><td>Gamma University</td><td>22 December 2026</td></tr></table>' },
])('returns a partial receipt and withholds the final claim when $description', async ({ names, source, days, contentType }) => {
  const f = await fixture(source, contentType);
  const id = randomUUID(), path = `reports/comparison-${id}.csv`;
  const goal = '查三所学校的报名截止日期，保存对比表。';
  const input = { path, content: names.map((school, i) => `${school},2026-12-${days?.[i] ?? 20},https://example.org/ok`).join('\n') };
  const claim = '三所学校的截止日期均已核实并保存。';
  let round = 0;
  const next: ModelDriver['next'] = async request => {
    expect(request.holdFileReply).toBe(true);
    round++;
    if (round === 1) return read(1);
    if (round === 2) return { type: 'tools', calls: [{ id: 'write', toolId: 'workspace.write', effectKey: id, input }] };
    if (round === 4) expect(request.messages.some(message => message.role === 'system' && message.content.includes('1/3'))).toBe(true);
    return { type: 'final', content: claim };
  };
  const result = await f.runtime.run(goal, { next }, randomUUID(), [], undefined, undefined, {
    ...f.controls, fileRequest: { id, goal },
    authorizeTool: async tool => f.permissions.authorizeOperation(tool.capabilityId, f.permissions.revision(tool.capabilityId)),
  });
  expect(f.write).toHaveBeenCalledExactlyOnceWith(input);
  expect(result).toMatchObject({ savedPaths: [path], content: '', draftDelivered: true, limitReached: true,
    evidenceShortfall: { kind: 'deadlines', expected: 3, found: 1 } });
  expect(round).toBe(4);
});
