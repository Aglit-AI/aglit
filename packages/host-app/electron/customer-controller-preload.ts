import { contextBridge, ipcRenderer } from 'electron';
const request = (action: string, input?: unknown) => ipcRenderer.invoke('customer-first-party-setup',
  input === undefined ? { action } : { action, input });
// Only the fixed first-party setup API. There is no generic API/auth/inference IPC.
contextBridge.exposeInMainWorld('electronAPI', Object.freeze({
  platform: process.platform,
  customerSetup: Object.freeze({
    getState: () => request('state'), detectAccounts: () => request('detect-accounts'),
    saveConfiguration: (input: unknown) => request('save', input),
    prepareWindows: () => request('prepare-windows'), installVmEngine: () => request('install-vm-engine'),
    openWindowsDownload: () => request('open-windows-download'), enrollWindowsVm: () => request('enroll-windows-vm'),
    createVm: () => request('create-vm'), getVmInstructions: () => request('vm-instructions'),
    openVmSetup: () => request('open-vm-setup'), enrollVm: (input: { sshUser: string }) => request('enroll-vm', input),
    activateVm: () => request('activate-vm'), stopVm: () => request('stop-vm'), openDevices: () => request('open-devices'),
    checkNativeSetup: () => request('check-native-setup'),
  }),
}));
