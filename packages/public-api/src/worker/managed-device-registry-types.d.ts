export { projectRegisteredDevice } from '@aglit-ai/types/device-registration';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
export type ManagedRegistryPlatform = 'mac' | 'win' | 'linux';
export type ManagedRegistryWorkspace = {
  slug: string;
  notes?: string;
  workspaceId?: string;
  taskIdPrefix?: string;
  companyId?: string;
  companyName?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  runtimeConfig?: Record<string, unknown>;
  remoteAccessAllowedEmailPatterns?: string[];
};
export type ManagedRegistryRemoteAccess = {
  enabled?: boolean;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  ownerUserId?: string;
  ownerEmail?: string;
  registeredByUserId?: string;
  registeredByEmail?: string;
  registeredByRole?: string;
};
export type ManagedRegistryDeviceIdentity = {
  keyAlgorithm?: string;
  keySize?: number;
  publicKey?: string;
  publicKeyFingerprint?: string;
};
export type ManagedRegistryEmailTaskTriggers = {
  enabled?: boolean;
};
export type ManagedRegistryIosDevice = {
  name?: string;
  udid: string;
  bridgeUrl?: string;
  bundleId?: string;
  passcode?: string;
};
export type ManagedRegistryDeviceSpecs = {
  modelName?: string;
  model?: string;
  hardwareModel?: string;
  productName?: string;
  marketingName?: string;
  architecture?: string;
  osVersion?: string;
  cpuModel?: string;
  cpuCores?: number;
  memoryGb?: number;
  storageGb?: number;
  battery?: {
    available?: boolean;
    status?: 'unknown' | 'not_supported';
    percentage?: number;
    charging?: boolean;
    powerSource?: string;
  };
};
export type ManagedRegistryMacosVmOptimizations = {
  disableWifiDaemon?: boolean;
};
export type ManagedDeviceRegistryEntry = {
  /** Internal provisioning designation; never authentication or authorization proof. */
  productionDeployment?: boolean;
  /** Demo runtimes cannot retain proprietary repositories or production signing identities. */
  sourceAccess?: 'engineering' | 'demo-only';
  /** Stable employee identity, independent of the primary laptop deviceId. */
  employeeId?: string;
  /** Additional registered devices. Private connection details are never projected. */
  registeredDevices?: RegisteredDeviceDescriptor[];
  deviceId?: string;
  deviceName: string;
  notes?: string;
  agentEmailBoxes?: Array<{
    agentId?: string;
    actualEmail?: string;
    emailAlias?: string;
  }>;
  dns?: string;
  rolloutHostDns?: string;
  tags?: string[];
  platform: ManagedRegistryPlatform;
  specs?: ManagedRegistryDeviceSpecs;
  remoteAccess?: ManagedRegistryRemoteAccess;
  runtimeTarget?: 'vm' | 'host';
  rolloutEnabled?: boolean;
  emailTaskTriggers?: ManagedRegistryEmailTaskTriggers;
  iosDevices?: ManagedRegistryIosDevice[];
  vmName?: string;
  macosVmOptimizations?: ManagedRegistryMacosVmOptimizations;
  remoteAccessAllowedEmailPatterns?: string[];
  workspaces?: ManagedRegistryWorkspace[];
  deviceIdentity?: ManagedRegistryDeviceIdentity;
};
export type ManagedDeviceRegistry = ManagedDeviceRegistryEntry[];
/** The user-facing agent identity on a managed device is always the device identity. */
export declare const getManagedDeviceAgentName: (device: ManagedDeviceRegistryEntry) => string;
export declare const assertManagedDeviceRegistryInvariants: (
  registry: ManagedDeviceRegistry
) => ManagedDeviceRegistry;
export declare const normalizeManagedDeviceRegistry: (value: unknown) => ManagedDeviceRegistry;
//# sourceMappingURL=managed-device-registry-types.d.ts.map
