import { contextBridge, ipcRenderer } from 'electron';
// Narrow setup bridge: no renderer credentials, arbitrary API paths, window IDs or launchers.
contextBridge.exposeInMainWorld(
  'electronAPI',
  Object.freeze({
    invoke: (channel: string, request: unknown) =>
      channel === 'api'
        ? ipcRenderer.invoke('customer-local-host-api', request)
        : Promise.reject(new Error('Customer host channel unavailable')),
  })
);
