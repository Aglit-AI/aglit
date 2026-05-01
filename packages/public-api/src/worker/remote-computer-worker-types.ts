export type AgentEmailBox = {
  agentId?: string;
  actualEmail?: string;
  emailAlias?: string;
};

export type DeviceRegistration = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  tunnelUrl: string;
  enabled: boolean;
  registeredAt: string;
  lastUpdated: string;
  lastSeen?: string;
};

export type UserTunnelRecord = {
  userId: string;
  tunnelUrl?: string;
  enabled?: boolean;
  registeredAt?: string;
  devices?: DeviceRegistration[];
};

export type ScopedRemoteDeviceListRowLike = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  enabled?: boolean;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  ownerUserId?: string;
  ownerEmail?: string;
};

export type RemoteComputerContext = {
  viewerUserId: string;
  viewerEmail: string;
  selectedDeviceId: string | null;
  ownerUserId: string;
  ownerEmail: string | null;
  isSharedDevice: boolean;
  tunnelRecord: UserTunnelRecord;
  deviceRecord: DeviceRegistration | null;
  sharedDeviceRecord: ScopedRemoteDeviceListRowLike | null;
};

export type ProxyRequestFactory = (tunnelUrl: string) => { url: string; init: RequestInit };

export type ProxyAttemptResult =
  | { ok: true; status: number; data: unknown }
  | { ok: false; reason: string; details: string };

export type ProxyAttemptRawResult =
  | { ok: true; response: Response }
  | { ok: false; reason: string; details: string };
