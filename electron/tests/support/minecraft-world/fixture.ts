import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import webpack from 'webpack';
import type { MinecraftWorldRequest, MinecraftWorldSnapshot } from '../../../src/shared/minecraft-world';

export function minecraftWorldBrowserBackend(state: MinecraftWorldSnapshot) {
  const metrics = { requests: [] as MinecraftWorldRequest[], pauses: [] as boolean[], getState: 0 };
  let token: string | null = null;
  return { call(method: string, input?: unknown): unknown {
    if (method === 'getState') { metrics.getState++; return state; }
    if (method === 'inspect') return metrics;
    if (method === 'setOwnerOnline') { state.status!.ownerOnline = input === true; return undefined; }
    if (method === 'setHerOnline') { state.status!.herOnline = input === true; return undefined; }
    if (method === 'emptyEvents') { state.events = []; return undefined; }
    if (method === 'setPaused') { metrics.pauses.push(input === true); state.running = input !== true; return state; }
    if (method === 'request') {
      const request = input as MinecraftWorldRequest;
      metrics.requests.push(request);
      if (!state.running || !state.status!.ownerOnline || !state.status!.herOnline) return { requestId: 'fixture', ok: false, error: '请先进入游戏。' };
      if (request.action === 'prepare') {
        token = 'synthetic-preview-' + metrics.requests.length;
        return { requestId: 'fixture', ok: true, preview: { token, description: request.operation === 'structure' ? '在她附近生成一座平原村庄，预计范围 160 × 160 格。'
          : request.operation === 'lightning' ? '在离她八格的位置打一次雷。' : '给她 16 块面包。', requiresSecondConfirmation: false } };
      }
      if (request.action === 'confirm') {
        if (!token || request.token !== token) return { requestId: 'fixture', ok: false, error: '请重新选一次。' };
        token = null;
      }
      return { requestId: 'fixture', ok: true };
    }
    throw new Error('Unexpected synthetic fixture method');
  } };
}

export const MAP_HTML = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>编造的本机地图</title>
<style>body{margin:0;background:#d6e5b5;font:16px sans-serif;overflow:hidden}svg{width:100vw;height:100vh}button{position:fixed;right:20px;top:20px;padding:12px}p{position:fixed;left:20px;bottom:0;background:white;padding:10px}</style></head>
<body><svg viewBox="0 0 800 400"><rect width="800" height="400" fill="#c5dfa1"/><path d="M0 250 Q200 100 360 230 T800 100" fill="none" stroke="#77bce7" stroke-width="70"/>
<g fill="#769b58"><circle cx="100" cy="90" r="45"/><circle cx="220" cy="80" r="34"/><circle cx="650" cy="290" r="65"/></g>
<rect x="360" y="105" width="90" height="65" fill="#b8895b"/><path d="M345 105 L405 60 L465 105" fill="#785543"/>
<circle cx="480" cy="220" r="12" fill="#c067bd"/><text x="500" y="224">她</text><text x="390" y="195">家</text></svg>
<button aria-label="放大测试地图" onclick="this.textContent='已放大';document.querySelector('svg').style.transform='scale(1.2)'">＋</button><p>编造的地图 · 可拖动、缩放的画面测试</p></body></html>`;

export async function prepareMinecraftWorldFixture(): Promise<{ root: string; state: MinecraftWorldSnapshot; main: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deskpet-minecraft-world-e2e-')));
  const today = new Date(); today.setHours(15, 20, 0, 0);
  const at = today.toISOString(), worldId = '11111111-1111-4111-8111-111111111111';
  const photo = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="800" height="400" fill="#c5dfa1"/><path d="M0 250 Q200 100 360 230 T800 100" fill="none" stroke="#77bce7" stroke-width="70"/><rect x="360" y="105" width="90" height="65" fill="#b8895b"/><circle cx="480" cy="220" r="12" fill="#c067bd"/></svg>`;
  const state: MinecraftWorldSnapshot = {
    running: true, status: { worldId, ownerOnline: true, herOnline: true, ownerMode: 'god', health: 18, food: 16,
      gameDay: 31, gameTime: 6000, dimension: 'minecraft:overworld', position: { x: 32, y: 65, z: 48 } },
    activity: '正在家附近采集原木。', error: null, mapUrl: 'http://127.0.0.1:38271/?world=minecraft_overworld&x=32&z=48',
    mapImage: { dataUrl: 'data:image/svg+xml;base64,' + Buffer.from(photo).toString('base64'), at },
    events: [{ version: 1, id: '22222222-2222-4222-8222-222222222222', worldId, at, gameDay: 31, gameTime: 6000,
      dimension: 'minecraft:overworld', position: { x: 32, y: 65, z: 48 }, actor: 'her', type: 'block_break', description: '采集了原木', count: 8 },
    { version: 1, id: '33333333-3333-4333-8333-333333333333', worldId, at: new Date(today.getTime() + 60_000).toISOString(), gameDay: 32, gameTime: 1000,
      dimension: 'minecraft:overworld', position: { x: 96, y: 65, z: 48 }, actor: 'god', type: 'structure_generated', description: '主人在家旁边放了一座村庄' }],
  };
  await writeFile(join(root, 'state.json'), JSON.stringify(state));
  await writeFile(join(root, 'index.html'), `<!doctype html><html lang="zh"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src http://127.0.0.1:38271; connect-src 'none'">
    <title>她的世界 · 编造的测试</title></head><body><div id="root"></div><script src="renderer.js"></script></body></html>`);
  const project = resolve(__dirname, '../../..');
  await new Promise<void>((done, reject) => {
    const compiler = webpack({ mode: 'development', devtool: false, target: 'web', context: project,
      entry: join(__dirname, 'renderer.tsx'), output: { path: root, filename: 'renderer.js' }, parallelism: 1,
      module: { rules: [{ test: /\.tsx?$/u, exclude: /node_modules/u, use: { loader: 'ts-loader', options: {
        transpileOnly: true, compilerOptions: { module: 'ESNext' },
      } } }, { test: /\.css$/u, use: ['style-loader', 'css-loader'] }] },
      resolve: { extensions: ['.js', '.ts', '.tsx', '.css', '.json'] } });
    if (!compiler) { reject(new Error('E2E renderer compiler unavailable')); return; }
    compiler.run((error, stats) => compiler.close(closeError => {
      if (error || closeError || stats?.hasErrors()) reject(error ?? closeError ?? new Error(stats!.toString({ all: false, errors: true })));
      else done();
    }));
  });
  return { root, state, main: join(__dirname, 'main.cjs') };
}
