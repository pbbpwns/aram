const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aram', {
  getState: () => ipcRenderer.invoke('settings:state'),
  onMatch: (callback) => ipcRenderer.on('settings:match', (event, match) => callback(match)),
  onResult: (callback) => ipcRenderer.on('settings:result', (event, result) => callback(result)),
  share: (rect) => ipcRenderer.invoke('settings:share', rect),
  dismissResult: () => ipcRenderer.send('settings:dismiss-result'),
  onState: (callback) => ipcRenderer.on('settings:state', (event, state) => callback(state)),
  set: (key, value) => ipcRenderer.send('settings:set', key, value),
  open: (target) => ipcRenderer.send('settings:open', target),
  quit: () => ipcRenderer.send('settings:quit'),
});
