const { contextBridge, ipcRenderer } = require('electron')

// Used by the chat UI (window.salmanDesktop) and by the first-run setup page (window.salmanSetup).
contextBridge.exposeInMainWorld('salmanDesktop', {
  changeFolder: () => ipcRenderer.invoke('desktop:change-folder'),
  openFolder: () => ipcRenderer.invoke('desktop:open-folder'),
  openSettings: () => ipcRenderer.invoke('desktop:open-settings'),
})
contextBridge.exposeInMainWorld('salmanSetup', {
  load: () => ipcRenderer.invoke('setup:load'),
  pickFolder: () => ipcRenderer.invoke('setup:pick-folder'),
  save: (data) => ipcRenderer.invoke('setup:save', data),
})
