// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocked = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocked.spawn }));
import { runProcess } from './coding-process';

class SyntheticOutput extends EventEmitter {
  destroyed = false;
  setEncoding(): this { return this; }
  write(text: string): void { if (!this.destroyed) this.emit('data', text); }
  end(): void { this.emit('end'); this.destroy(); }
  destroy(): this { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } return this; }
}

function syntheticChild() {
  const child = Object.assign(new EventEmitter(), { pid: 12345, stdout: new SyntheticOutput(), stderr: new SyntheticOutput(),
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }) });
  let closed = false;
  const close = () => {
    if (!closed && child.stdout.destroyed && child.stderr.destroyed) { closed = true; child.emit('close', 0, null); }
  };
  child.stdout.on('close', close); child.stderr.on('close', close);
  mocked.spawn.mockReturnValue(child);
  return child;
}
const options = () => ({ cwd: '/synthetic', env: {}, signal: new AbortController().signal, timeout: 2000 });
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('already exited'), { code: 'ESRCH' }); }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); mocked.spawn.mockReset(); });

test('drains stdout through EOF after exit instead of losing a delayed final event under load', async () => {
  const child = syntheticChild(), lines: string[] = [];
  const result = runProcess('synthetic', [], { ...options(), onLine: line => lines.push(line) });
  child.stdout.write('{"type":"thread.started"}\n');
  child.emit('exit', 0, null);
  await vi.advanceTimersByTimeAsync(600);
  child.stdout.write('{"type":"turn.completed"}\n');
  child.stdout.end(); child.stderr.end();
  const completed = await result;
  expect(lines).toEqual(['{"type":"thread.started"}', '{"type":"turn.completed"}']);
  expect(completed).toMatchObject({ code: 0, timedOut: false, stdout: expect.stringContaining('turn.completed') });
});

test('accepts ESRCH for an already-gone process group after a complete turn', async () => {
  const child = syntheticChild();
  const result = runProcess('synthetic', [], options());
  child.stdout.write('complete\n'); child.emit('exit', 0, null); child.stdout.end(); child.stderr.end();
  await expect(result).resolves.toMatchObject({ code: 0, stdout: 'complete\n' });
  expect(process.kill).toHaveBeenCalledWith(-12345, 'SIGKILL');
});

test('does not swallow permission denial when killing descendants even if stdout contains a complete turn', async () => {
  vi.mocked(process.kill).mockImplementation(() => { throw Object.assign(new Error('kill denied'), { code: 'EPERM' }); });
  const child = syntheticChild();
  const result = runProcess('synthetic', [], options());
  const rejected = expect(result).rejects.toThrow('kill denied');
  child.stdout.write('complete\n'); child.emit('exit', 0, null); child.stdout.end(); child.stderr.end();
  await rejected;
});

test('still bounds inherited pipes by the configured deadline after the direct process exits', async () => {
  const child = syntheticChild();
  const result = runProcess('synthetic', [], options());
  child.emit('exit', 0, null);
  await vi.advanceTimersByTimeAsync(2000);
  await expect(result).resolves.toMatchObject({ code: 0, timedOut: true });
  expect(child.stdout.destroyed && child.stderr.destroyed).toBe(true);
});

test('cancels immediately after direct process exit while its inherited pipes are still open', async () => {
  const child = syntheticChild(), controller = new AbortController();
  const result = runProcess('synthetic', [], { ...options(), signal: controller.signal });
  const rejected = expect(result).rejects.toThrow('synthetic cancellation');
  child.emit('exit', 0, null);
  controller.abort(new Error('synthetic cancellation'));
  expect(child.stdout.destroyed && child.stderr.destroyed).toBe(true);
  await rejected;
});
