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

const REQUIRED_FLEET_ACCESS_EMAIL = 'allen@aglit.ai';
const normalizeRegistryIdentity = (value: string): string => value.trim().toLocaleLowerCase();

/** The user-facing agent identity on a managed device is always the device identity. */
export const getManagedDeviceAgentName = (device: ManagedDeviceRegistryEntry): string =>
  device.deviceName.trim();

export const assertManagedDeviceRegistryInvariants = (
  registry: ManagedDeviceRegistry
): ManagedDeviceRegistry => {
  const deviceNames = new Map<string, string>();
  const agentNames = new Map<string, string>();
  const employeeIds = new Set<string>();
  const registeredDeviceIds = new Set<string>();

  for (const device of registry) {
    if (device.employeeId) {
      if (employeeIds.has(device.employeeId)) {
        throw new Error(`Duplicate registered employee: ${device.employeeId}`);
      }
      employeeIds.add(device.employeeId);
      if (!device.deviceId) throw new Error('A registered employee requires a primary laptop identity');
    }
    for (const deviceId of [device.deviceId, ...(device.registeredDevices ?? []).map(entry => entry.deviceId)]) {
      if (!deviceId) continue;
      if (registeredDeviceIds.has(deviceId)) {
        throw new Error(`Duplicate registered device: ${deviceId}`);
      }
      registeredDeviceIds.add(deviceId);
    }
    const deviceNameKey = normalizeRegistryIdentity(device.deviceName);
    const existingDeviceName = deviceNames.get(deviceNameKey);
    if (existingDeviceName) {
      throw new Error(
        `Managed device registry device names must be unique: "${device.deviceName}" conflicts with "${existingDeviceName}".`
      );
    }
    deviceNames.set(deviceNameKey, device.deviceName);

    const workspaces = device.workspaces ?? [];
    if (workspaces.length !== 1) {
      throw new Error(
        `Managed employee "${device.deviceName}" must have exactly one workspace; found ${workspaces.length}. Register each additional workspace under a uniquely named employee.`
      );
    }

    const deviceAllowedEmails = new Set(
      (device.remoteAccessAllowedEmailPatterns ?? []).map(normalizeRegistryIdentity)
    );
    if (!deviceAllowedEmails.has(REQUIRED_FLEET_ACCESS_EMAIL)) {
      throw new Error(
        `Managed employee "${device.deviceName}" must allow ${REQUIRED_FLEET_ACCESS_EMAIL} at the device level.`
      );
    }

    const workspaceAllowedEmails = new Set(
      (workspaces[0]?.remoteAccessAllowedEmailPatterns ?? []).map(normalizeRegistryIdentity)
    );
    if (!workspaceAllowedEmails.has(REQUIRED_FLEET_ACCESS_EMAIL)) {
      throw new Error(
        `Managed employee "${device.deviceName}" must allow ${REQUIRED_FLEET_ACCESS_EMAIL} for its workspace.`
      );
    }

    const configuredAgentName = workspaces[0]?.primaryAssistantName?.trim();
    if (configuredAgentName && normalizeRegistryIdentity(configuredAgentName) !== deviceNameKey) {
      throw new Error(
        `Managed employee agent name must match its device name: "${configuredAgentName}" does not match "${device.deviceName}".`
      );
    }
    const agentName = getManagedDeviceAgentName(device);
    const agentNameKey = normalizeRegistryIdentity(agentName);
    const existingAgentName = agentNames.get(agentNameKey);
    if (existingAgentName) {
      throw new Error(
        `Managed registry agent names must be unique: "${agentName}" conflicts with "${existingAgentName}".`
      );
    }
    agentNames.set(agentNameKey, agentName);
  }

  return registry;
};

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
    if (record.employeeId !== undefined || record.registeredDevices !== undefined) {
      throw new Error('Registered employees require a valid primary laptop platform and name');
    }
    return null;
  }
  if (record.employeeId !== undefined && !normalizeOptionalString(record.employeeId)) {
    throw new Error('Registered employees require a nonempty identity');
  }
  if (record.registeredDevices !== undefined && !Array.isArray(record.registeredDevices)) {
    throw new Error('Registered devices must be an array');
  }
  return {
    employeeId: normalizeOptionalString(record.employeeId) || undefined,
    ...(Array.isArray(record.registeredDevices)
      ? { registeredDevices: record.registeredDevices.map(projectRegisteredDevice) }
      : {}),
    deviceId: normalizeOptionalString(record.deviceId) || undefined,
    deviceName,
    ...(normalizeOptionalString(record.notes)
      ? { notes: normalizeOptionalString(record.notes) }
      : {}),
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
    ...(record.macosVmOptimizations && typeof record.macosVmOptimizations === 'object'
      ? {
          macosVmOptimizations: {
            disableWifiDaemon:
              (record.macosVmOptimizations as Record<string, unknown>).disableWifiDaemon === true,
          },
        }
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

  const registry = value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') {
      return [];
    }
    const record = entry as Record<string, unknown>;
    const device = normalizeFlatDevice(record);
    return device ? [device] : [];
  });

  return assertManagedDeviceRegistryInvariants(registry);
};


/** Strip private connection/credential fields before worker or UI consumption. */
export function projectRegisteredDevice(value: unknown): RegisteredDeviceDescriptor {
  if (!value || typeof value !== 'object') throw new Error('Invalid device registration');
  const device = value as Record<string, unknown>;
  const deviceId = normalizeOptionalString(device.deviceId);
  const displayName = normalizeOptionalString(device.displayName);
  const kinds = ['laptop', 'phone', 'tablet', 'printer', 'peripheral'];
  const capabilities = ['screen_view', 'pointer_input', 'text_input', 'hardware_buttons', 'terminal', 'files', 'print', 'scan'];
  if (!deviceId || !displayName || !kinds.includes(String(device.kind)) ||
      !Array.isArray(device.capabilities) || device.capabilities.some(capability => !capabilities.includes(String(capability)))) {
    throw new Error(`Invalid device registration: ${deviceId || 'missing identity'}`);
  }
  if (device.platform !== undefined && !['mac', 'win', 'linux', 'ios', 'android', 'other'].includes(String(device.platform))) {
    throw new Error(`Invalid device platform: ${deviceId}`);
  }
  return {
    deviceId,
    displayName,
    kind: device.kind as RegisteredDeviceDescriptor['kind'],
    capabilities: [...new Set(device.capabilities)] as RegisteredDeviceDescriptor['capabilities'],
    ...(device.platform ? { platform: device.platform as RegisteredDeviceDescriptor['platform'] } : {}),
    ...(normalizeOptionalString(device.icon) ? { icon: normalizeOptionalString(device.icon) } : {}),
  };
}
