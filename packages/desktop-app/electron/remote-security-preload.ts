import { contextBridge, ipcRenderer } from 'electron';
// Protected approval windows need no generic Desktop IPC or runtime bootstrap.
const actions = new Set(['get', 'approve', 'copy', 'hide', 'cancel']);
contextBridge.exposeInMainWorld('aglitRemoteSecurity', Object.freeze({
  request(action: string, challengeId?: string) {
    if (!actions.has(action)) return Promise.reject(new Error('Invalid security window action'));
    return ipcRenderer.invoke('remote-security-window', action, challengeId);
  },
}));
