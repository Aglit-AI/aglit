export type ManagedRegistryPlatform = 'mac' | 'win' | 'linux';

export type ManagedRegistryWorkspace = {
  slug: string;
  workspaceId?: string;
  companyId?: string;
  companyName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
};

export type ManagedRegistryDesktopRollout = {
  enabled?: boolean;
  vmName?: string;
  remotePort?: number;
  workspaceAuthUrls?: string[];
  remoteAccessAllowedEmailPatterns?: string[];
  workspaces?: ManagedRegistryWorkspace[];
};

export type ManagedRegistryHost = {
  hostId?: string;
  deviceName: string;
  tags?: string[];
  platform: ManagedRegistryPlatform;
  user: string;
  endpoint: string;
  desktopRollout?: ManagedRegistryDesktopRollout;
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

export type ManagedDeviceRegistryEntry = {
  deviceId?: string;
  deviceName: string;
  tags?: string[];
  platform: ManagedRegistryPlatform;
  host?: ManagedRegistryHost;
  remoteAccess?: ManagedRegistryRemoteAccess;
  desktopRollout?: ManagedRegistryDesktopRollout;
  deviceIdentity?: ManagedRegistryDeviceIdentity;
};

export type ManagedDeviceRegistry = ManagedDeviceRegistryEntry[];

const normalizeOptionalString = (value: unknown): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const normalizeStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(normalizeOptionalString).filter(Boolean) : [];

const isManagedRegistryPlatform = (value: unknown): value is ManagedRegistryPlatform =>
  value === 'mac' || value === 'win' || value === 'linux';

const normalizeDesktopRollout = (value: unknown): ManagedRegistryDesktopRollout | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const remotePort =
    typeof record.remotePort === 'number'
      ? record.remotePort
      : typeof record.remotePort === 'string'
        ? Number.parseInt(record.remotePort, 10)
        : undefined;
  return {
    ...record,
    enabled: record.enabled === true,
    ...(normalizeOptionalString(record.vmName)
      ? { vmName: normalizeOptionalString(record.vmName) }
      : {}),
    ...(Number.isFinite(remotePort) ? { remotePort } : {}),
    workspaceAuthUrls: normalizeStringArray(record.workspaceAuthUrls),
    remoteAccessAllowedEmailPatterns: normalizeStringArray(record.remoteAccessAllowedEmailPatterns),
    workspaces: Array.isArray(record.workspaces)
      ? record.workspaces.filter(
          (workspace): workspace is ManagedRegistryWorkspace =>
            !!workspace &&
            typeof workspace === 'object' &&
            normalizeOptionalString((workspace as Record<string, unknown>).slug).length > 0
        )
      : [],
  };
};

const normalizeHost = (
  value: unknown,
  fallback: Partial<ManagedRegistryHost> = {}
): ManagedRegistryHost | undefined => {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const platform = isManagedRegistryPlatform(record.platform) ? record.platform : fallback.platform;
  const deviceName = normalizeOptionalString(record.deviceName) || fallback.deviceName || '';
  const user = normalizeOptionalString(record.user) || fallback.user || '';
  const endpoint = normalizeOptionalString(record.endpoint) || fallback.endpoint || '';
  if (!platform || !deviceName || !user || !endpoint) {
    return undefined;
  }
  return {
    hostId: normalizeOptionalString(record.hostId) || fallback.hostId,
    deviceName,
    tags:
      normalizeStringArray(record.tags).length > 0
        ? normalizeStringArray(record.tags)
        : fallback.tags,
    platform,
    user,
    endpoint,
    desktopRollout: normalizeDesktopRollout(record.desktopRollout) || fallback.desktopRollout,
  };
};

const normalizeFlatDevice = (
  value: unknown,
  fallbackHost?: ManagedRegistryHost
): ManagedDeviceRegistryEntry | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const platform = isManagedRegistryPlatform(record.platform)
    ? record.platform
    : fallbackHost?.platform;
  const deviceName = normalizeOptionalString(record.deviceName);
  if (!platform || !deviceName) {
    return null;
  }
  const host =
    normalizeHost(record.host, fallbackHost) ||
    normalizeHost(
      record,
      fallbackHost ? { ...fallbackHost, desktopRollout: fallbackHost.desktopRollout } : {}
    );
  return {
    deviceId: normalizeOptionalString(record.deviceId) || undefined,
    deviceName,
    tags: normalizeStringArray(record.tags),
    platform,
    ...(host ? { host } : {}),
    ...(record.remoteAccess && typeof record.remoteAccess === 'object'
      ? { remoteAccess: record.remoteAccess as ManagedRegistryRemoteAccess }
      : {}),
    desktopRollout: normalizeDesktopRollout(record.desktopRollout),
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
    const legacyDevices = Array.isArray(record.devices) ? record.devices : null;
    if (!legacyDevices) {
      const device = normalizeFlatDevice(record);
      return device ? [device] : [];
    }

    const host = normalizeHost(record);
    return legacyDevices
      .map(device => normalizeFlatDevice(device, host))
      .filter((device): device is ManagedDeviceRegistryEntry => !!device);
  });
};
