import { contextBridge, ipcRenderer } from 'electron';
import {
  PERSISTENT_DESKTOP_PUBLISHER_CHANNELS as channels,
  type PersistentDesktopPublisherBridge,
} from './persistent-desktop-publisher-contract';

const bridge: PersistentDesktopPublisherBridge = {
  onOrchestrate(listener) {
    const handler = (_event: Electron.IpcRendererEvent, request: Parameters<typeof listener>[0]) =>
      listener(request);
    ipcRenderer.on(channels.orchestrate, handler);
    return () => ipcRenderer.removeListener(channels.orchestrate, handler);
  },
  onSuspend(listener) {
    const handler = () => listener();
    ipcRenderer.on(channels.suspend, handler);
    return () => ipcRenderer.removeListener(channels.suspend, handler);
  },
  prepareCapture: request => ipcRenderer.invoke(channels.prepareCapture, request),
  getManagedDeviceIdentity: () => ipcRenderer.invoke(channels.identity),
  invokeManagedDevice: request => ipcRenderer.invoke(channels.invokeManagedDevice, request),
  discoverOrchestration: request => ipcRenderer.invoke(channels.discoverOrchestration, request),
  dispatchInput: (request, packet) =>
    ipcRenderer.invoke(channels.dispatchInput, { request, packet }),
  reportStatus: status => ipcRenderer.send(channels.status, status),
};

contextBridge.exposeInMainWorld('persistentDesktopPublisher', bridge);
