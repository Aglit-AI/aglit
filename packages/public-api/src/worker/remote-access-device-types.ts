export type AgentEmailBox = {
  agentId?: string;
  actualEmail?: string;
  emailAlias?: string;
};

export type RegisteredDevicePlatform = 'mac' | 'win' | 'linux';

export type RegisteredDeviceSpecs = {
  architecture?: string;
  osVersion?: string;
  cpuModel?: string;
  cpuCores?: number;
  memoryGb?: number;
  storageGb?: number;
};

export type DeviceRegistration = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  appVersion?: string;
  platform?: RegisteredDevicePlatform;
  specs?: RegisteredDeviceSpecs;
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
