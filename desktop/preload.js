const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onChampion: (callback) => ipcRenderer.on('champion', (event, champion) => callback(champion)),
  onPanel: (callback) => ipcRenderer.on('panel', (event, panel) => callback(panel)),
  onLeagueWindow: (callback) => ipcRenderer.on('league-window', (event, bounds) => callback(bounds)),
  onDead: (callback) => ipcRenderer.on('dead', (event, dead) => callback(dead)),
  onWatch: (callback) => ipcRenderer.on('watch', (event, reason) => callback(reason)),
  onCaptureAllowed: (callback) => ipcRenderer.on('capture-allowed', (event, allowed) => callback(allowed)),
  onProfile: (callback) => ipcRenderer.on('profile', () => callback()),
  readNames: (images) => ipcRenderer.invoke('read-names', images),
  captureError: (message) => ipcRenderer.send('capture-error', message),
  watching: (on) => ipcRenderer.send('watching', on),
});
