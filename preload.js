const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  cfg: () => ipcRenderer.invoke('cfg'),
  begin: d => ipcRenderer.invoke('begin', d),
  resume: () => ipcRenderer.invoke('resume'),
  ls: r => ipcRenderer.invoke('ls', r),
  open: r => ipcRenderer.invoke('open', r),
  stats: () => ipcRenderer.invoke('stats'),
  lockMeta: () => ipcRenderer.invoke('lock:meta'),
  lockGet: () => ipcRenderer.invoke('lock:get'),
  lockStart: (t, m) => ipcRenderer.invoke('lock:start', t, m),
  lockExtend: m => ipcRenderer.invoke('lock:extend', m),
  on: (ch, cb) => ipcRenderer.on(ch, (_, d) => cb(d)),
});
