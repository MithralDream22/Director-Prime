// A small, safe API for the app (window.desktop). Without it (web / Android) the app uses its own storage.
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  info: call('lib:info'),
  scan: call('lib:scan'),
  readMeta: call('lib:read-meta'),
  writeMeta: call('lib:write-meta'),
  importFiles: call('lib:import'),
  importPick: call('lib:import-paths'),
  writeExport: call('lib:write-export'),
  read: call('lib:read'),
  trash: call('lib:trash'),
  open: call('lib:open'),
  show: call('lib:show'),
  choose: call('lib:choose'),
  resetExports: call('lib:reset-exports'),
  removeExtra: call('lib:remove-extra'),
  saveFile: (name, data, filters) => ipcRenderer.invoke('dialog:save-file', { name, data, filters }),
  openText: (title, extensions) => ipcRenderer.invoke('dialog:open-text', { title, extensions }),
  gifskiAvailable: call('gifski:available'),
  gifski: call('gifski:encode'),
  log: call('log'),
  clearSelection: () => ipcRenderer.sendSync('clipboard:clear-selection'),
  onChanged: (fn) => ipcRenderer.on('lib:changed', () => fn()),
  onFlush: (fn) => ipcRenderer.on('app:flush', () => fn()),
  flushed: () => ipcRenderer.send('app:flushed'),
});
