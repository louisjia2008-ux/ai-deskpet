import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { expect, test } from 'vitest';
import { MinecraftDedicatedConsole } from './dedicated-console';
import { minecraftWorldRequestSchema } from '../../shared/minecraft-world';

test('correlates the console reply and refuses chat, mismatched IDs and malformed data', async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const connection = new MinecraftDedicatedConsole(child as unknown as ChildProcessWithoutNullStreams, () => undefined);
  const pending = connection.worldRequest({ action: 'watch' });
  const command = String(child.stdin.read()).trim();
  const request = JSON.parse(Buffer.from(command.slice('deskpet world '.length), 'base64url').toString()) as { requestId: string; action: string };
  expect(request.action).toBe('watch');
  const reply = JSON.stringify({ requestId: request.requestId, ok: true });
  child.stdout.write(`[12:01:00] [Server thread/INFO]: <Visitor> DeskPet world response ${reply}\n`);
  child.stdout.write(`[12:01:00] [Server thread/INFO]: DeskPet world response {"requestId":"different","ok":true}\n`);
  child.stdout.write(`[12:01:00] [Server thread/INFO]: DeskPet world response ${JSON.stringify({ requestId: request.requestId, ok: 'yes' })}\n`);
  child.stdout.write(`[12:01:00] [Server thread/INFO]: DeskPet world response ${reply}\n`);
  await expect(pending).resolves.toEqual({ requestId: request.requestId, ok: true });
  const interrupted = connection.worldRequest({ action: 'state' });
  child.emit('close', 1, null);
  await expect(interrupted).rejects.toThrow('世界已经关闭');
});

test('the UI cannot send raw commands or unbounded item quantities', () => {
  for (const input of [{ action: 'command', command: 'op Visitor' }, { action: 'watch', command: 'stop' },
    { action: 'prepare', operation: 'give', target: 'her', count: 2305 },
    { action: 'prepare', operation: 'summon', target: 'her', kind: 'zombie\nstop' }]) {
    expect(minecraftWorldRequestSchema.safeParse(input).success).toBe(false);
  }
});
