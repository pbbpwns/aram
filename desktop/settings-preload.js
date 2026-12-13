const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aram', {
  getState: () => ipcRenderer.invoke('settings:state'),
  onState: (callback) => ipcRenderer.on('settings:state', (event, state) => callback(state)),
  set: (key, value) => ipcRenderer.send('settings:set', key, value),
  open: (target) => ipcRenderer.send('settings:open', target),
  quit: () => ipcRenderer.send('settings:quit'),
});
