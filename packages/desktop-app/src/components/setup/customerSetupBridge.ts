import type { components } from '@aglit-ai/types';
import type { UnmanagedProviderAccount } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';

export type CustomerSetupState = {
  ownerEmail: string;
  configurationAvailable: boolean;
  accounts: UnmanagedProviderAccount[];
  setup: unknown | null;
  vm: { state: string; vmId?: string; error?: string };
};

export type CustomerSetupBridge = {
  getState(): Promise<CustomerSetupState>;
  saveConfiguration(input: components['schemas']['LocalGuestSetupInput']): Promise<unknown>;
  connectProvider(input: { provider: 'codex' }): Promise<unknown>;
};

export function getCustomerSetupBridge(): CustomerSetupBridge | null {
  const bridge = (window as unknown as {
    electronAPI?: { customerSetup?: CustomerSetupBridge };
  }).electronAPI?.customerSetup;
  return bridge && typeof bridge.getState === 'function' &&
    typeof bridge.saveConfiguration === 'function' &&
    typeof bridge.connectProvider === 'function' ? bridge : null;
}
