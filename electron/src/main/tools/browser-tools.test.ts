// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { BrowserRefusal, OwnerNod } from '../browser/companion-browser';
import type { PilotReport } from '../browser/page-pilot';
import { PilotModelError } from '../browser/pilot-model';
import { ToolRegistry } from '../runtime/tool-registry';
import type { ToolContext } from '../runtime/tool-registry';
import { registerBrowserTools } from './browser-tools';

const context = { runId: 'owner', signal: new AbortController().signal, assertAuthorized: () => undefined } as unknown as ToolContext;
const nod: OwnerNod = { ref: 'e7', name: '提交预约', words: '提交预约', url: 'https://golf.example/book', host: 'golf.example' };
const report = (change: Partial<PilotReport>): PilotReport => ({ outcome: 'done', answer: '周日开到 18:00。', did: ['点了「下一个」'], url: 'https://golf.example/book', title: '预约', ...change });
const setup = (run: () => Promise<PilotReport>, onPhone = false) => {
  const registry = new ToolRegistry(), pilot = { run: vi.fn(run) }, waiting = vi.fn(async () => true);
  registerBrowserTools(registry, {} as never, { active: () => onPhone, waiting, show: async () => true }, pilot);
  return { pilot, waiting, work: (input: object) => registry.get('browser.work').execute(input, context) as Promise<Record<string, unknown>> };
};

describe('a whole task in her browser', () => {
  it('hands the task on as given and brings back only the result', async () => {
    const { pilot, work } = setup(async () => report({}));
    expect(await work({ task: '查周日开到几点', url: 'https://golf.example/' })).toEqual({ done: true, found: '周日开到 18:00。', did: ['点了「下一个」'], url: 'https://golf.example/book', title: '预约' });
    expect(pilot.run).toHaveBeenCalledExactlyOnceWith('owner', { task: '查周日开到几点', url: 'https://golf.example/' }, context.signal);
    await work({ task: '接着填' }); expect(pilot.run).toHaveBeenLastCalledWith('owner', { task: '接着填' }, context.signal);
    for (const bad of [{ url: 'https://golf.example/' }, { task: '看看', url: 'http://golf.example/' }, { task: '看看', ref: 'e1' }]) await expect(work(bad)).rejects.toThrow();
  });

  it('leaves the last click to the owner: at the desk in the window, on the phone with a picture', async () => {
    const refusal: BrowserRefusal = { ok: false, reason: 'owner-step', step: 'commit', name: '提交预约', nod };
    const stopped = async (): Promise<PilotReport> => report({ outcome: 'owner-step', answer: '', refusal });
    const desk = setup(stopped), phone = setup(stopped, true);
    const here = await desk.work({ task: '约周日' }), there = await phone.work({ task: '约周日' });
    expect(here).toMatchObject({ done: false, step: 'commit', name: '提交预约' }); expect(here).not.toHaveProperty('nod'); expect(here.hint).toContain('outlined in the browser window'); expect(desk.waiting).not.toHaveBeenCalled();
    expect(phone.waiting).toHaveBeenCalledExactlyOnceWith('owner', nod); expect(there.hint).toContain('点吧');
    // Signing in and proving to be a person cannot be done from the phone at all.
    const { nod: _nod, ...alone } = refusal; void _nod;
    const human = setup(async () => report({ outcome: 'owner-step', refusal: { ...alone, step: 'human' } as BrowserRefusal }), true);
    expect((await human.work({ task: '查票价' })).hint).toContain('at the Mac'); expect(human.waiting).not.toHaveBeenCalled();
  });

  it('says how far it got, and that the model did not answer, instead of making something up', async () => {
    expect(await setup(async () => report({ outcome: 'stuck', answer: '要先登录。' })).work({ task: '看订单' })).toMatchObject({ done: false, stoppedBecause: '要先登录。', hint: expect.stringContaining('Never ask for a password') });
    const silent = await setup(async () => { throw new PilotModelError('provider.unavailable'); }).work({ task: '看订单' });
    expect(silent).toMatchObject({ done: false, hint: expect.stringContaining('did not answer') }); expect(silent).not.toHaveProperty('found');
    await expect(setup(async () => { throw new DOMException('stopped', 'AbortError'); }).work({ task: '看订单' })).rejects.toThrow('stopped');
  });
});
