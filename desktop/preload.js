const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onChampion: (callback) => ipcRenderer.on('champion', (event, champion) => callback(champion)),
  readNames: (images) => ipcRenderer.invoke('read-names', images),
  status: (text) => ipcRenderer.send('status', text),
});
