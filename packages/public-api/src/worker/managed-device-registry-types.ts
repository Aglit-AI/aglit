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

export type ManagedDeviceRegistryEntry = {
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
  remoteAccessAllowedEmailPatterns?: string[];
  workspaces?: ManagedRegistryWorkspace[];
  deviceIdentity?: ManagedRegistryDeviceIdentity;
};

export type ManagedDeviceRegistry = ManagedDeviceRegistryEntry[];

const normalizeOptionalString = (value: unknown): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const normalizeStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(normalizeOptionalString).filter(Boolean) : [];

const isManagedRegistryPlatform = (value: unknown): value is ManagedRegistryPlatform =>
  value === 'mac' || value === 'win' || value === 'linux';

const normalizeFlatDevice = (value: unknown): ManagedDeviceRegistryEntry | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const platform = isManagedRegistryPlatform(record.platform) ? record.platform : null;
  const deviceName = normalizeOptionalString(record.deviceName);
  if (!platform || !deviceName) {
    return null;
  }
  return {
    deviceId: normalizeOptionalString(record.deviceId) || undefined,
    deviceName,
    ...(normalizeOptionalString(record.notes) ? { notes: normalizeOptionalString(record.notes) } : {}),
    ...(Array.isArray(record.agentEmailBoxes)
      ? {
          agentEmailBoxes: record.agentEmailBoxes.filter(
            box => box && typeof box === 'object'
          ) as ManagedDeviceRegistryEntry['agentEmailBoxes'],
        }
      : {}),
    dns: normalizeOptionalString(record.dns) || undefined,
    rolloutHostDns: normalizeOptionalString(record.rolloutHostDns) || undefined,
    tags: normalizeStringArray(record.tags),
    platform,
    ...(record.specs && typeof record.specs === 'object'
      ? { specs: record.specs as ManagedRegistryDeviceSpecs }
      : {}),
    ...(record.remoteAccess && typeof record.remoteAccess === 'object'
      ? { remoteAccess: record.remoteAccess as ManagedRegistryRemoteAccess }
      : {}),
    ...(normalizeOptionalString(record.runtimeTarget) === 'host' ? { runtimeTarget: 'host' } : {}),
    rolloutEnabled: record.rolloutEnabled === true,
    ...(record.emailTaskTriggers && typeof record.emailTaskTriggers === 'object'
      ? { emailTaskTriggers: record.emailTaskTriggers as ManagedRegistryEmailTaskTriggers }
      : {}),
    ...(normalizeOptionalString(record.vmName)
      ? { vmName: normalizeOptionalString(record.vmName) }
      : {}),
    remoteAccessAllowedEmailPatterns: normalizeStringArray(record.remoteAccessAllowedEmailPatterns),
    workspaces: Array.isArray(record.workspaces)
      ? record.workspaces.filter(
          (workspace): workspace is ManagedRegistryWorkspace =>
            !!workspace &&
            typeof workspace === 'object' &&
            normalizeOptionalString((workspace as Record<string, unknown>).slug).length > 0
        )
      : [],
    ...(record.deviceIdentity && typeof record.deviceIdentity === 'object'
      ? { deviceIdentity: record.deviceIdentity as ManagedRegistryDeviceIdentity }
      : {}),
  };
};

export const normalizeManagedDeviceRegistry = (value: unknown): ManagedDeviceRegistry => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') {
      return [];
    }
    const record = entry as Record<string, unknown>;
    const device = normalizeFlatDevice(record);
    return device ? [device] : [];
  });
};
