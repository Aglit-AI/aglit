import type { DeviceDirectoryEntry } from '@aglit-ai/types/device-registration';
export type AgentEmailBox = {
  employeeId?: string;
  actualEmail?: string;
  emailAlias?: string;
};

export type RegisteredDevicePlatform = 'mac' | 'win' | 'linux';

export type RegisteredDeviceSpecs = {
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
  storageFreeGb?: number;
  battery?: {
    available?: boolean;
    status?: 'unknown' | 'not_supported';
    percentage?: number;
    charging?: boolean;
    powerSource?: string;
  };
};

export type DeviceRegistration = {
  deviceId: string;
  deviceName: string;
  attachedDevices?: DeviceDirectoryEntry[];
  publicKey?: string;
  publicKeyFingerprint?: string;
  agentEmailBoxes?: AgentEmailBox[];
  appVersion?: string;
  platform?: RegisteredDevicePlatform;
  specs?: RegisteredDeviceSpecs;
  managedWorkspaces?: Array<Record<string, unknown>>;
  enabled: boolean;
  registeredAt: string;
  lastUpdated: string;
  lastSeen?: string;
};

export type UserTunnelRecord = {
  userId: string;
  enabled?: boolean;
  registeredAt?: string;
  devices?: DeviceRegistration[];
};
