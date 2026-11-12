import type {CustomerHostDiagnosticBinding} from '../../host-setup-shared/src/contracts/customer-host-diagnostic-binding';
import type {CustomerLocalProviderConnection} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { CustomerOAuthAccountRequest, CustomerOAuthAccountView } from '../../host-setup-shared/src/contracts/customer-oauth-account';
import type { CustomerHostConnectAction, CustomerHostRequest, CustomerHostStreamEvent, CustomerHostVoiceQuery, CustomerHostVoiceFrame, CustomerHostVoiceEvent } from '../../host-setup-shared/src/contracts/customer-host-sdk';
import { contextBridge, ipcRenderer } from 'electron';
import releasePolicy from '../../host-setup-shared/src/billing/release-policy.json';
// Only the host binary with overlaid native controls opts into their safe areas.
window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('aglit-native-host-window', `aglit-native-host-${process.platform}`);
}, { once: true });
const request = (action: string, input?: unknown) => ipcRenderer.invoke('customer-first-party-setup',
  input === undefined ? { action } : { action, input });
// Only the fixed first-party setup API. There is no generic API/auth/inference IPC.
contextBridge.exposeInMainWorld('electronAPI', Object.freeze({
  platform: process.platform,
  hostWindow: Object.freeze({showProduct:()=>ipcRenderer.invoke('customer-host-window-v1',{action:'show-product'})}),
  subscriptionLinks: Object.freeze({ open: (link: 'apple' | 'google' | 'microsoft' | 'terms' | 'privacy' | 'eula' | 'microsoftTerms') => ipcRenderer.invoke('customer-subscription-link-v1', { link }) }),
  windowsStoreBilling: releasePolicy.purchasesEnabled && process.platform === 'win32' ? Object.freeze({
    request: (input: import('../../host-setup-shared/src/contracts/windows-store-billing').WindowsStoreBillingRequest) => ipcRenderer.invoke('customer-windows-store-billing-v1', input),
  }) : undefined,
  macStoreBilling: releasePolicy.purchasesEnabled && process.platform === 'darwin' && process.mas === true ? Object.freeze({
    request: (input: import('../../host-setup-shared/src/contracts/mac-store-billing').MacStoreBillingRequest) => ipcRenderer.invoke('customer-mac-store-billing-v1', input),
  }) : undefined,
  hostComputers: Object.freeze({
    edit: (computerId: string) => ipcRenderer.invoke('customer-host-computers-v1', { action: 'edit', computerId }),
    create: () => ipcRenderer.invoke('customer-host-computers-v1', { action: 'create' }),
    delete: (computerId: string) => ipcRenderer.invoke('customer-host-computers-v1', { action: 'delete', computerId }),
    list: () => ipcRenderer.invoke('customer-host-computers-v1', { action: 'list' }),
    select: (computerId: string) => ipcRenderer.invoke('customer-host-computers-v1', { action: 'select', computerId }),
    shutdown: (computerId: string) => ipcRenderer.invoke('customer-host-computers-v1', { action: 'shutdown', computerId }),
  }),
  customerHost: Object.freeze({
    environment: process.argv.includes('--aglit-host-environment=development') ? 'development' : process.argv.includes('--aglit-host-environment=canary') ? 'canary' : 'production',
    supportsChatRead:()=>ipcRenderer.sendSync('customer-host-chat-read:supported')===true,
    chatReadScope:()=>ipcRenderer.sendSync('customer-host-chat-read:scope'),
    mediaReadScope:()=>ipcRenderer.sendSync('customer-host-media-read:scope'),
    onMediaReadInvalidated:(listener:()=>void)=>{const handler=()=>listener();ipcRenderer.on('customer-host-media-read:invalidated',handler);return()=>{ipcRenderer.removeListener('customer-host-media-read:invalidated',handler);};},
    onChatReadInvalidated:(listener:()=>void)=>{const handler=()=>listener();ipcRenderer.on('customer-host-chat-read:invalidated',handler);return()=>{ipcRenderer.removeListener('customer-host-chat-read:invalidated',handler);};},
    getConnectionState: (diagnosticBinding?:CustomerHostDiagnosticBinding) => ipcRenderer.invoke('customer-host-sdk-v1', { action:'state',...(diagnosticBinding?{diagnosticBinding}:{}) }),
    connect: () => ipcRenderer.invoke('customer-host-sdk-v1', {action:'connect'} satisfies CustomerHostConnectAction),
    request: (request:CustomerHostRequest) => ipcRenderer.invoke('customer-host-sdk-v1', { action:'request', request }),
    openVoice: async (query:CustomerHostVoiceQuery, listener:(event:CustomerHostVoiceEvent)=>void) => {
      const id=globalThis.crypto.randomUUID();
      const receive=(_event:unknown,value:CustomerHostVoiceEvent&{id:string})=>{if(value?.id===id){const {id:_id,...event}=value;listener(event as CustomerHostVoiceEvent);}};
      ipcRenderer.on('customer-host-sdk-voice-v1',receive);
      let closed=false;
      const close=()=>{if(closed)return;closed=true;ipcRenderer.removeListener('customer-host-sdk-voice-v1',receive);void ipcRenderer.invoke('customer-host-sdk-v1',{action:'close-voice',id}).catch(()=>undefined);};
      try{await ipcRenderer.invoke('customer-host-sdk-v1',{action:'open-voice',id,query});return Object.freeze({send:(frame:CustomerHostVoiceFrame)=>{if(closed)return Promise.reject(new Error('Voice connection closed'));return ipcRenderer.invoke('customer-host-sdk-v1',{action:'send-voice',id,frame});},close});}catch{close();throw new Error('Native voice unavailable');}
    },
    openStream: async (request:CustomerHostRequest, listener:(event:CustomerHostStreamEvent)=>void) => {
      const id=globalThis.crypto.randomUUID();
      const receive=(_event:unknown,value:CustomerHostStreamEvent&{id:string})=>{if(value?.id===id){const {id:_id,...event}=value;listener(event as CustomerHostStreamEvent);}};
      ipcRenderer.on('customer-host-sdk-stream-v1',receive);
      const close=()=>{ipcRenderer.removeListener('customer-host-sdk-stream-v1',receive);void ipcRenderer.invoke('customer-host-sdk-v1',{action:'close-stream',id}).catch(()=>undefined);};
      try{await ipcRenderer.invoke('customer-host-sdk-v1',{action:'open-stream',id,request});return close;}catch{close();throw new Error('Native product stream unavailable');}
    },
  }),
  customerSetup: Object.freeze({
    getVmControlState: () => request('read-vm-control'),
    resizeVmDisk: (input: {disk_gb:number}) => request('resize-vm-disk', input),
    startVm: () => request('start-vm'),
    restartVm: () => request('restart-vm'),
    getVmResources: () => request('read-resources'),
    saveVmResources: (input: unknown) => request('save-resources', input),
    stopVmForResources: () => request('stop-for-resources'),
    getState: () => request('state'), detectAccounts: () => request('detect-accounts'),
    connectProvider: (input: CustomerLocalProviderConnection) => request('connect-provider', input),
    completeOAuthCode: (input: {provider:'grok';code:string}) => request('complete-oauth-code', input),
    oauthProvider: (input: CustomerOAuthAccountRequest): Promise<CustomerOAuthAccountView> => request('oauth-provider', input),
    chooseDownloadedFactory: () => request('choose-downloaded-factory'),
    saveConfiguration: (input: unknown) => request('save', input),
    prepareWindows: () => request('prepare-windows'), installVmEngine: () => request('install-vm-engine'),
    openWindowsDownload: () => request('open-windows-download'), enrollWindowsVm: () => request('enroll-windows-vm'),
    createVm: (input: import('../../host-setup-shared/src/contracts/customer-computer-setup').ComputerSetupInput) => request('create-vm', input), getVmInstructions: () => request('vm-instructions'),
    openSetupTerms: (input: { term: string }) => request('open-setup-terms', input),
    openVmSetup: () => request('open-vm-setup'), enrollVm: (input: { sshUser: string }) => request('enroll-vm', input),
    activateVm: () => request('activate-vm'), stopVm: () => request('stop-vm'), openDevices: () => request('open-devices'),
    checkNativeSetup: () => request('check-native-setup'),
  }),
}));
