'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widget', {
  onState(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('widget:state', listener);
    return () => ipcRenderer.removeListener('widget:state', listener);
  },
  onExpand(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('widget:expand', listener);
    return () => ipcRenderer.removeListener('widget:expand', listener);
  },
  resize(payload) {
    if (payload && typeof payload === 'object') ipcRenderer.send('widget:resize', payload);
    else if (Number.isFinite(payload)) ipcRenderer.send('widget:resize', payload);
  },
  openSession(payload) {
    return ipcRenderer.invoke('widget:open-session', payload && typeof payload === 'object'
      ? { sessionID: payload.sessionID, directory: payload.directory }
      : {});
  },
  dismiss(id) {
    if (typeof id === 'string' && id) ipcRenderer.send('widget:dismiss', id);
  },
  dismissFamily(id) {
    if (typeof id === 'string' && id) ipcRenderer.send('widget:dismiss-family', id);
  },
  clearFinished() {
    ipcRenderer.send('widget:clear-finished');
  },
  ready() {
    ipcRenderer.send('widget:ready');
  },
});
