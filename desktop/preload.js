const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onChampion: (callback) => ipcRenderer.on('champion', (event, champion) => callback(champion)),
  onLeagueWindow: (callback) => ipcRenderer.on('league-window', (event, bounds) => callback(bounds)),
  onWatch: (callback) => ipcRenderer.on('watch', (event, reason) => callback(reason)),
  onTests: (callback) => ipcRenderer.on('tests', (event, tests) => callback(tests)),
  onProfile: (callback) => ipcRenderer.on('profile', () => callback()),
  readNames: (images) => ipcRenderer.invoke('read-names', images),
  status: (text) => ipcRenderer.send('status', text),
});
