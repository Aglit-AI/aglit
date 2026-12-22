export type RemoteDesktopDevice = {
  deviceId: string;
  deviceName: string;
  publicKeyFingerprint?: string;
  employeeId?: string;
  employeeTeam?: { id: string; name: string; role: 'Manager' | 'IC' };
  agentEmailBoxes?: Array<{
    employeeId?: string;
    actualEmail?: string;
    emailAlias?: string;
  }>;
  lastDesktopFrameUrl?: string;
  lastDesktopFrameUpdatedAt?: string;
  platform?: 'mac' | 'win' | 'linux';
  enabled?: boolean;
  isHealthy?: boolean;
  shared?: boolean;
  registrationType?: 'personal' | 'shared' | 'managed';
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  tags?: string[];
  registeredAt?: string;
  lastSeen?: string;
  lastUpdated?: string;
  specs?: {
    architecture?: string;
    osVersion?: string;
    cpuModel?: string;
    cpuCores?: number;
    memoryGb?: number;
    storageGb?: number;
    storageFreeGb?: number;
  };
};

export type RemoteSessionRecord = {
  sessionId: string;
  sessionToken: string;
  /** When the computer issued sessionToken, on the computer's own clock. Orders renewals of one session. */
  tokenIssuedAt?: number;
  serverPublicKey?: string;
  verifiedIdentityFingerprint?: string;
  verifiedIdentityPublicKey?: string;
  verifiedAccountId?: string;
};

export const isRemoteDesktopDeviceUnavailable = (
  device: Pick<RemoteDesktopDevice, 'enabled' | 'isHealthy'> | null | undefined
): boolean => device?.enabled === false || device?.isHealthy === false;

export const hasStoredRemoteSessionForDevice = (
  sessionMap: Record<string, RemoteSessionRecord>,
  deviceId: string | null | undefined
): boolean => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return false;
  }
  const record = sessionMap[normalizedDeviceId];
  return Boolean(
    record?.sessionId &&
    record?.sessionToken &&
    typeof record.serverPublicKey === 'string' &&
    record.serverPublicKey.trim().length > 0
  );
};

export const pickPreferredRemoteDesktopDeviceId = (
  devices: RemoteDesktopDevice[],
  sessionMap: Record<string, RemoteSessionRecord>,
  excludeId?: string | null
): string | null => {
  const normalizedExcludeId = typeof excludeId === 'string' ? excludeId.trim() : '';
  const enabledCandidates = devices.filter(device => {
    const deviceId = device.deviceId?.trim();
    return Boolean(deviceId) && device.enabled !== false && deviceId !== normalizedExcludeId;
  });
  const candidates = enabledCandidates.filter(device => device.isHealthy !== false);
  const sortedCandidates = (candidates.length > 0 ? candidates : enabledCandidates).sort(
    (left, right) => {
      const leftIsManager = left.employeeTeam?.role === 'Manager';
      const rightIsManager = right.employeeTeam?.role === 'Manager';
      if (leftIsManager !== rightIsManager) {
        return rightIsManager ? 1 : -1;
      }
      const leftHasSession = hasStoredRemoteSessionForDevice(sessionMap, left.deviceId);
      const rightHasSession = hasStoredRemoteSessionForDevice(sessionMap, right.deviceId);
      if (leftHasSession !== rightHasSession) {
        return rightHasSession ? 1 : -1;
      }
      const leftTime = new Date(
        left.lastSeen || left.lastUpdated || left.registeredAt || 0
      ).getTime();
      const rightTime = new Date(
        right.lastSeen || right.lastUpdated || right.registeredAt || 0
      ).getTime();
      return rightTime - leftTime;
    }
  );

  return sortedCandidates[0]?.deviceId ?? null;
};
