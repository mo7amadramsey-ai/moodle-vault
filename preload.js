const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  cfg: () => ipcRenderer.invoke('cfg'),
  begin: d => ipcRenderer.invoke('begin', d),
  state: () => ipcRenderer.invoke('state'),
  sync: () => ipcRenderer.invoke('sync'),
  act: op => ipcRenderer.invoke('act', op),
  open: o => ipcRenderer.invoke('open', o),
  lockMeta: () => ipcRenderer.invoke('lock:meta'),
  lockGet: () => ipcRenderer.invoke('lock:get'),
  lockStart: (t, m) => ipcRenderer.invoke('lock:start', t, m),
  lockExtend: m => ipcRenderer.invoke('lock:extend', m),
  on: (ch, cb) => ipcRenderer.on(ch, (_, d) => cb(d)),
});
