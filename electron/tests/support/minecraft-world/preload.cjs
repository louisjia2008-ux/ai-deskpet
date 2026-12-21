const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('deskpet', {
  minecraftWorld: {
    mapReady: async () => true, // The fixture serves a static test button instead of terrain tiles.
    getState: () => ipcRenderer.invoke('fixture:world:get-state'),
    request: input => ipcRenderer.invoke('fixture:world:request', input),
    setPaused: paused => ipcRenderer.invoke('fixture:world:set-paused', paused),
  },
});
contextBridge.exposeInMainWorld('minecraftWorldFixture', {
  inspect: () => ipcRenderer.invoke('fixture:inspect'),
  setOwnerOnline: online => ipcRenderer.invoke('fixture:set-owner', online),
  setHerOnline: online => ipcRenderer.invoke('fixture:set-her', online),
  emptyEvents: () => ipcRenderer.invoke('fixture:empty-events'),
});
