import type {CustomerVmDiskResizeResourceWrite} from '../contracts/customer-host-vm-control';
import type { CustomerHostVmControlState } from '../contracts/customer-host-vm-control';
import type { ComputerSetupInput } from '../contracts/customer-computer-setup';
import type { CustomerVmResources, CustomerVmResourceState } from '../contracts/customer-vm-resources';
import type { CustomerOAuthAccountRequest, CustomerOAuthAccountView } from '../contracts/customer-oauth-account';
import type { components } from '@aglit-ai/types';
import type { UnmanagedProviderAccount } from '../../../shared-ui/src/components/UnmanagedEmployeeSetup';

export type CustomerSetupState = {
  ownerEmail: string;
  configurationAvailable: boolean;
  accounts: UnmanagedProviderAccount[];
  setup: unknown | null;
  vm: {
    state: 'new' | 'creating' | 'setup' | 'enrolled';
    vmId?: string;
    phase?: string;
    downloadedBytes?: number;
    runtime?: { state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; error?: string };
    configuration?: { state: 'waiting-for-login' | 'ready' | 'error'; employeeId?: string };
  };
};

export type CustomerSetupBridge = {
  getVmControlState?(): Promise<CustomerHostVmControlState>;
  resizeVmDisk?(input:{disk_gb:number}):Promise<CustomerHostVmControlState>;
  startVm?(): Promise<unknown>;
  restartVm?(): Promise<unknown>;
  getState(): Promise<CustomerSetupState>;
  saveConfiguration(input: components['schemas']['LocalGuestSetupInput']): Promise<unknown>;
  connectProvider(input: { provider: 'codex' | 'grok' | 'claude'; source?: 'new-login' }): Promise<unknown>;
  createVm(input: ComputerSetupInput): Promise<unknown>;
  openSetupTerms?(input: { term: string }): Promise<unknown>;
  openVmSetup(): Promise<{ vmId: string }>;
  getVmInstructions(): Promise<{ publicKey: string; command: string; instructions: string }>;
  enrollVm(input: { sshUser: string }): Promise<unknown>;
  activateVm(): Promise<unknown>;
  stopVm(): Promise<unknown>;
  openDevices(): Promise<unknown>;
};

export function getCustomerSetupBridge(): CustomerSetupBridge | null {
  const bridge = (window as unknown as {
    electronAPI?: { customerSetup?: CustomerSetupBridge };
  }).electronAPI?.customerSetup;
  return bridge && typeof bridge.getState === 'function' &&
    typeof bridge.saveConfiguration === 'function' &&
    typeof bridge.connectProvider === 'function' ? bridge : null;
}


import type { CustomerLocalDraft, CustomerLocalSetupState, CustomerLocalProviderConnection } from '../contracts/customer-local-setup-contract';
export type { CustomerLocalDraft, CustomerLocalSetupState, CustomerLocalDetection, CustomerLocalProvider } from '../contracts/customer-local-setup-contract';

export type CustomerLocalSetupBridge = {
  getVmControlState?(): Promise<CustomerHostVmControlState>;
  resizeVmDisk?(input:{disk_gb:number}):Promise<CustomerHostVmControlState>;
  startVm?(): Promise<unknown>;
  restartVm?(): Promise<unknown>;
  getVmResources?(): Promise<CustomerVmResourceState>;
  saveVmResources?: {
    (input:CustomerVmResources):Promise<CustomerVmResourceState>;
    (input:CustomerVmDiskResizeResourceWrite):Promise<CustomerHostVmControlState>;
  };
  stopVmForResources?(): Promise<unknown>;
  getState(): Promise<CustomerLocalSetupState>;
  detectAccounts(): Promise<unknown>;
  connectProvider?(input: CustomerLocalProviderConnection): Promise<unknown>;
  completeOAuthCode?(input: {provider:'grok';code:string}): Promise<unknown>;
  oauthProvider?(input: CustomerOAuthAccountRequest): Promise<CustomerOAuthAccountView>;
  chooseDownloadedFactory?(): Promise<{ selected: boolean }>;
  saveConfiguration(input: CustomerLocalDraft): Promise<unknown>;
  prepareWindows(): Promise<unknown>;
  installVmEngine(): Promise<unknown>;
  openWindowsDownload(): Promise<unknown>;
  enrollWindowsVm(): Promise<unknown>;
  createVm(input: ComputerSetupInput): Promise<unknown>;
  openSetupTerms?(input: { term: string }): Promise<unknown>;
  openVmSetup(): Promise<{ vmId: string }>;
  getVmInstructions(): Promise<{ publicKey: string; command: string; instructions: string }>;
  enrollVm(input: { sshUser: string }): Promise<unknown>;
  activateVm(): Promise<unknown>;
  stopVm(): Promise<unknown>;
  openDevices(): Promise<unknown>;
  checkNativeSetup(): Promise<unknown>;
};

export function getCustomerLocalSetupBridge(): CustomerLocalSetupBridge | null {
  const bridge = (window as unknown as { electronAPI?: { customerSetup?: CustomerLocalSetupBridge } }).electronAPI?.customerSetup;
  return bridge && ['getState', 'detectAccounts', 'saveConfiguration', 'createVm', 'openVmSetup',
    'getVmInstructions', 'enrollVm', 'activateVm', 'stopVm', 'openDevices', 'checkNativeSetup']
    .every(method => typeof bridge[method as keyof CustomerLocalSetupBridge] === 'function') ? bridge : null;
}
