/* global process, __dirname */
const { app, BrowserWindow, ipcMain } = require('electron');
const { readFileSync, realpathSync, mkdirSync } = require('node:fs');
const { join, basename } = require('node:path');
const root = process.env.MINECRAFT_WORLD_E2E_ROOT;
if (!root || realpathSync(root) !== root || !basename(root).startsWith('deskpet-minecraft-world-e2e-')) throw Error('Synthetic E2E root required');
app.setName('DeskPet Minecraft Page E2E');
mkdirSync(join(root, 'profile'), { recursive: true });
app.setPath('userData', join(root, 'profile'));
app.setPath('sessionData', join(root, 'profile'));
const state = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
const metrics = { requests: [], pauses: [], getState: 0 };
let pending = null;
ipcMain.handle('fixture:world:get-state', () => { metrics.getState++; return state; });
ipcMain.handle('fixture:world:request', (_event, input) => {
  metrics.requests.push(input);
  if (!state.running || !state.status.ownerOnline || !state.status.herOnline) return { requestId: 'fixture', ok: false, error: '请先进入游戏。' };
  if (input.action === 'prepare') {
    pending = { token: 'synthetic-preview-' + metrics.requests.length, description: input.operation === 'structure' ? '在她附近生成一座平原村庄，预计范围 160 × 160 格。'
      : input.operation === 'lightning' ? '在离她八格的位置打一次雷。' : '给主人陪伴的她 16 块面包。', requiresSecondConfirmation: false };
    return { requestId: 'fixture', ok: true, preview: pending };
  }
  if (input.action === 'confirm') {
    if (!pending || input.token !== pending.token) return { requestId: 'fixture', ok: false, error: '请重新选一次。' };
    pending = null;
  }
  return { requestId: 'fixture', ok: true };
});
ipcMain.handle('fixture:world:set-paused', (_event, paused) => {
  metrics.pauses.push(paused); state.running = !paused; return state;
});
ipcMain.handle('fixture:inspect', () => metrics);
ipcMain.handle('fixture:set-owner', (_event, online) => { state.status.ownerOnline = online; });
ipcMain.handle('fixture:set-her', (_event, online) => { state.status.herOnline = online; });
ipcMain.handle('fixture:empty-events', () => { state.events = []; });
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1260, height: 1000, show: true, webPreferences: {
    preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
  } });
  await window.loadFile(join(root, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
