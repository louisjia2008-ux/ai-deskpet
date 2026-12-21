import { createServer } from 'node:http';
import { appendFile } from 'node:fs/promises';

interface WireToolCall {
  id: string;
  function: { name: string; arguments: string };
}

interface WireMessage {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: WireToolCall[];
}

interface WireRequest {
  messages?: WireMessage[];
  tools?: Array<{ function: { name: string; description: string } }>;
}

/** A local scripted model. It chooses tools; the real app and Mod execute them. */
export async function herLifeModel(evidencePath: string, localModel?: string) {
  const requests: Array<{ at: string; kind: string; instruction: string; tool?: string }> = [];
  let farm: { x: number; y: number; z: number } | undefined;
  let chest = { x: 0, y: 64, z: 0 };
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url?.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: localModel ?? 'her-life-fixture' }] })); return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2_000_000) throw Error('Fixture request too large');
        chunks.push(Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireRequest;
      if (localModel && req.method === 'POST' && req.url === '/api/show' && (body as {model?: string}).model === localModel) {
        const inspection = await fetch('http://127.0.0.1:11434/api/show', {
          method: 'POST', body: JSON.stringify({ model: localModel, verbose: false }),
          headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        res.writeHead(inspection.status, { 'content-type': 'application/json' });
        res.end(await inspection.text());
        return;
      }
      const messages = body.messages ?? [];
      const instruction: string = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
      const summary = messages.some(m => m.role === 'system' && /Summarize the owner|recent plans/u.test(String(m.content)));
      const event = /Minecraft 事件|Minecraft event/u.test(instruction);
      const record = { at: new Date().toISOString(), kind: summary ? 'summary' : event ? 'event' : 'owner', instruction };
      requests.push(record);
      await appendFile(evidencePath, JSON.stringify(record) + '\n');
      // In real-model acceptance, relay the unmodified native Ollama stream. Never synthesize a tool call.
      if (localModel) {
        if (req.url !== '/api/chat' || req.method !== 'POST' || (body as {model?: string}).model !== localModel
          || summary || event || !/来自 Minecraft 游戏内聊天|From Minecraft in-game chat/u.test(instruction))
          throw Error('Unexpected request in owner-only local inference test');
        const upstream = await fetch('http://127.0.0.1:11434/api/chat', {
          method: 'POST', body: Buffer.concat(chunks), headers: { 'content-type': 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(150_000),
        });
        if (!upstream.ok || !upstream.body) throw Error('Local chat returned ' + upstream.status);
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const decoder = new TextDecoder();
        let output = '';
        const reader = upstream.body.getReader();
        for (;;) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          output += decoder.decode(chunk, { stream: true });
          res.write(chunk);
        }
        res.end();
        const frames = (output + decoder.decode()).trim().split('\n').map(line => JSON.parse(line));
        await appendFile(evidencePath, JSON.stringify({ model: localModel, tools: body.tools?.map(t => t.function.name),
          actions: frames.flatMap(frame => frame.message?.tool_calls ?? []),
          tokenCount: frames.at(-1)?.eval_count, done: frames.at(-1)?.done }) + '\n');
        return;
      }
      const send = (delta: Record<string, unknown>) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: Object.hasOwn(delta, 'tool_calls') ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
      };
      if (summary) { send({ content: JSON.stringify({ summary: '主人在隔离世界中测试陪玩。' }) }); return; }
      if (event) { send({ content: '我把刚才的情况记下了。' }); return; }
      const lastUser = messages.map(message => message.role).lastIndexOf('user');
      const turn = messages.slice(lastUser + 1);
      const calls = new Map<string, string>(turn.flatMap(m => m.tool_calls ?? []).map(c => [c.id, c.function.name]));
      const resultFor = (name: string) => turn.find(m => m.role === 'tool' && calls.get(m.tool_call_id ?? '') === name);
      const tools = body.tools ?? [];
      const discovery = tools.find(t => t.function.description.startsWith('Load more tools.'));
      const start = tools.find(t => t.function.description.startsWith('Start a basic Minecraft task.'));
      const call = (name: string, args: unknown) => send({ tool_calls: [{ index: 0, id: 'life-fixture-' + requests.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
      if (!start) {
        if (!discovery) throw Error('Production Minecraft tool discovery unavailable');
        call(discovery.function.name, { group: 'minecraft' }); return;
      }
      if (!resultFor(start.function.name)) {
        const task = /跟|过来/u.test(instruction) ? { name: 'followOwner', parameters: { stay: false } }
          : /箱/u.test(instruction) ? { name: 'gatherMaterials', parameters: { chest, requirements: [{ key: 'log', count: 1 }] } }
          : /农|种/u.test(instruction) ? { name: 'farm', parameters: { plots: 1, center: farm } }
          : { name: 'giveOwner', parameters: { key: 'log', count: 3 } };
        call(start.function.name, task); return;
      }
      send({ content: '我收到你的请求了，先去试试看。' });
    } catch (error) {
      await appendFile(evidencePath, JSON.stringify({ error: String(error) }) + '\n');
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'her-life fixture contract failed' }));
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Expected fixture TCP port');
  return {
    base: `http://127.0.0.1:${address.port}`, requests,
    setFarm: (position: typeof farm) => { farm = position; },
    setChest: (position: typeof chest) => { chest = position; },
    close: async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); },
  };
}
