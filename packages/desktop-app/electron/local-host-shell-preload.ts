import { contextBridge, ipcRenderer } from 'electron';

// Actual isolated Electron bridge. Credentials and owner are never renderer inputs.
contextBridge.exposeInMainWorld(
  'electronAPI',
  Object.freeze({
    invoke: (channel: string, request: unknown) => {
      if (channel !== 'api') return Promise.reject(new Error('Isolated host channel unavailable'));
      return ipcRenderer.invoke('isolated-local-host-api', request);
    },
  })
);
