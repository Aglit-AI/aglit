import { contextBridge, ipcRenderer } from 'electron';

// The physical customer host bridges setup only; it exposes no generic IPC,
// local chat, terminal, browser, screen capture or computer-control capability.
const port = process.env.SERVER_PORT || '49117';
if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
  throw new Error('Customer setup API unavailable');
contextBridge.exposeInMainWorld('__API_BASE_URL__', `http://localhost:${port}`);
const request = (action: string, input?: unknown) => ipcRenderer.invoke('customer-first-party-setup',
  input === undefined ? { action } : { action, input });
contextBridge.exposeInMainWorld('electronAPI', Object.freeze({
  platform: process.platform,
  // Existing shared auth calls use invoke; admit only the fixed auth API surface.
  invoke: (channel: string, input: { method: string; path: string; body?: unknown }) => {
    if (channel !== 'api' || !input || !['GET', 'POST'].includes(input.method))
      return Promise.reject(new Error('Customer setup capability unavailable'));
    if (input.path === '/system/open-external' && input.method === 'POST') {
      const url = (input.body as { url?: unknown })?.url;
      if (typeof url !== 'string') return Promise.reject(new Error('Invalid authentication URL'));
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
          !['accounts.google.com', 'appleid.apple.com', 'www.facebook.com', 'facebook.com',
            'twitter.com', 'api.twitter.com', 'x.com', 'login.microsoftonline.com'].includes(parsed.hostname))
        return Promise.reject(new Error('Invalid authentication URL'));
      return ipcRenderer.invoke('openExternal', url);
    }
    if (!/^\/oauth\/(user|users\/me|logout|users\/refresh-token|(?:google|apple|facebook|microsoft|x)\/(?:auth-url|callback)|apple\/poll)$/.test(input.path))
      return Promise.reject(new Error('Customer setup capability unavailable'));
    return ipcRenderer.invoke('api', { method: input.method, path: input.path, body: input.body });
  },
  customerSetup: Object.freeze({
    openDevices: () => request('open-devices'), getState: () => request('state'),
    detectAccounts: () => request('detect-accounts'),
    saveConfiguration: (input: unknown) => request('save', input),
    connectProvider: (input: { provider: 'codex' | 'grok' | 'gemini' | 'claude'; source?: 'new-login' | 'existing-login' }) => request('connect-provider', input),
    prepareWindows: () => request('prepare-windows'), installVmEngine: () => request('install-vm-engine'),
    openWindowsDownload: () => request('open-windows-download'), enrollWindowsVm: () => request('enroll-windows-vm'),
    createVm: () => request('create-vm'), getVmInstructions: () => request('vm-instructions'),
    openVmSetup: () => request('open-vm-setup'),
    checkNativeSetup: () => request('check-native-setup'),
    enrollVm: (input: { sshUser: string }) => request('enroll-vm', input),
    activateVm: () => request('activate-vm'), stopVm: () => request('stop-vm'),
  }),
  focusApp: () => ipcRenderer.invoke('app:focus'),
  getRuntimeProfile: () => ipcRenderer.invoke('app:get-runtime-profile'),
  onOAuthComplete: (callback: (value: unknown) => void) => {
    const listener = (_event: unknown, value: { provider?: unknown }) => {
      if (typeof value?.provider === 'string') callback({ provider: value.provider });
    };
    ipcRenderer.on('oauth-complete', listener);
    return () => ipcRenderer.removeListener('oauth-complete', listener);
  },
  onOAuthError: (callback: (value: unknown) => void) => {
    const listener = (_event: unknown, value: { provider?: unknown }) => {
      if (typeof value?.provider === 'string') callback({ provider: value.provider, error: 'Authentication failed' });
    };
    ipcRenderer.on('oauth-error', listener);
    return () => ipcRenderer.removeListener('oauth-error', listener);
  },
}));
