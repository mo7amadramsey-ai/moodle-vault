const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  cfg: () => ipcRenderer.invoke('cfg'),
  begin: d => ipcRenderer.invoke('begin', d),
  resume: () => ipcRenderer.invoke('resume'),
  ls: r => ipcRenderer.invoke('ls', r),
  open: r => ipcRenderer.invoke('open', r),
  on: (ch, cb) => ipcRenderer.on(ch, (_, d) => cb(d)),
});
