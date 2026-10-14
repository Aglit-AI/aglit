import type {
  AnalyticsEngineDataset,
  DurableObjectNamespace,
  KVNamespace,
} from '@cloudflare/workers-types';

import type { AgentEmailBox } from '../remote-access-device-types';

/**
 * Single device registration for multi-device support.
 */
export type DeviceRegistration = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  platform?: 'mac' | 'win' | 'linux';
  runtimeTarget?: 'vm' | 'host';
  managedByRegistry?: boolean;
  specs?: {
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
  enabled: boolean;
  registeredAt: string;
  lastUpdated: string;
  lastSeen?: string;
  managedWorkspaces?: ScopedRemoteDeviceRecord['managedWorkspaces'];
};

export type PublicRemoteBootstrapDevice = {
  deviceId: string;
  deviceName: string;
  isHealthy: boolean;
  isDemoComputer?: boolean;
  agentEmailBoxes?: AgentEmailBox[];
  platform?: 'mac' | 'win' | 'linux';
  specs?: DeviceRegistration['specs'];
  lastSeen?: string;
  lastDesktopFrameUrl: string;
  lastDesktopFrameUpdatedAt?: string;
  managedWorkspaces?: ScopedRemoteDeviceRecord['managedWorkspaces'];
};

export type DevicePlatform = DeviceRegistration['platform'];
export type DeviceSpecs = NonNullable<DeviceRegistration['specs']>;

/**
 * User tunnel registration from KV.
 */
export type TunnelRegistration = {
  userId: string;
  // Multi-device support
  devices?: DeviceRegistration[];
};

export type PublicRemoteBootstrapPayload = {
  availableDevices: Array<{
    deviceId: string;
    deviceName: string;
    isHealthy: boolean;
    isDemoComputer?: boolean;
    platform?: 'mac' | 'win' | 'linux';
    specs?: {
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
      battery?: DeviceSpecs['battery'];
    };
    lastSeen?: string;
    managedWorkspaces?: ScopedRemoteDeviceRecord['managedWorkspaces'];
  }>;
  selectedDeviceId: string | null;
  selectedDeviceName: string | null;
  authModeHint: 'email';
  requiresApiKey: boolean;
  requiresEmail: boolean;
  requiresTwoFactor?: boolean;
};

export type AuthenticatedUser = {
  id?: string;
  /** Internal user id proven by a validated session or a registry lookup. */
  registeredUserId?: string;
  email: string;
  source: 'oauth-token' | 'session' | 'remote-session' | 'public-email-session';
  sessionId?: string;
  sessionCsrfToken?: string;
  accessToken?: string;
  actorEmail?: string;
};

export type ProxiedRequestOptions = {
  stripRemoteSessionHeader?: boolean;
  suppressUserAuthHeaders?: boolean;
  workerIdentity?: {
    email?: string | null;
    userId?: string | null;
    deviceId?: string | null;
    authMode: 'oauth' | 'email';
  };
};

export interface RemoteChatEnv {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_TUNNELS: KVNamespace;
  USER_SESSIONS: KVNamespace;
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
  TEAM_ACCESS_STATE?: DurableObjectNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  SESSION_HMAC_SECRET?: string;
  AGLIT_CLOUDFLARE_TURN_KEY_ID?: string;
  AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN?: string;
  AGLIT_CLOUDFLARE_TURN_TTL_SECONDS?: string;
  CLOUDFLARE_REALTIME_APP_ID?: string;
  CLOUDFLARE_REALTIME_API_TOKEN?: string;
  DOMAIN_NAME?: string;
  ENVIRONMENT: string;
  DEBUG?: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?: string;
  AGLIT_EMAIL_LOGIN_SIGNING_KEY?: string;
  ASSETS?: Fetcher;
  __STATIC_CONTENT?: KVNamespace;
  __STATIC_CONTENT_MANIFEST?: string;
  /** Comma-separated list of allowed origins for dev (e.g., http://localhost:6173,http://localhost:8787) */
  DEV_ALLOWED_ORIGINS?: string;
  /** URL of the Vite dev server to proxy to in development (e.g., http://localhost:5174) */
  DEV_VITE_SERVER_URL?: string;
  /** Product origin from AGLIT_APP_ORIGIN. Publishers call this origin back. */
  AGLIT_APP_ORIGIN?: string;
  /** URL of the local remote access server in development (e.g., http://127.0.0.1:49218) */
  DEV_REMOTE_ACCESS_ORIGIN?: string;
  /** Installed managed-key identity bound to the local transport override. */
  DEV_REMOTE_ACCESS_DEVICE_ID?: string;
  /** Local subdomain host proxy port in development (e.g., 8788) */
  DEV_SUBDOMAIN_PROXY_PORT?: string;
  /** Local-only HTTP origin of the existing subdomain worker behind the TLS host proxy. */
  DEV_SUBDOMAIN_PROXY_UPSTREAM_ORIGIN?: string;
  /** Host for API endpoints in dev mode (e.g., localhost:8787) */
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  /** Local desktop API port in development (e.g., 49217) */
  SERVER_PORT?: string;
  /** Local remote access server port in development (e.g., 49218) */
  REMOTE_ACCESS_SERVER_PORT?: string;
  /** Optional production tunnel hostname suffix allowlist. */
  ALLOWED_TUNNEL_HOST_SUFFIXES?: string;
  AGLIT_APP_REVIEW_LOGIN_EMAILS?: string;
  AGLIT_APP_REVIEW_LOGIN_CODE?: string;
  AGLIT_INVITE_QA_LOGIN_ACCOUNTS?: string;
}

export type CompanyMembershipScopeRecord = {
  userId: string;
  userEmail?: string;
  scopeType: 'company' | 'organization' | 'team';
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role?: string;
};

export type ScopedRemoteDeviceRecord = {
  deviceId: string;
  deviceName?: string;
  platform?: DevicePlatform;
  specs?: DeviceSpecs;
  enabled?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  managedByRegistry?: boolean;
  runtimeTarget?: 'vm' | 'host';
  ownerUserId?: string;
  ownerEmail?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  managedWorkspaces?: Array<{
    slug?: string;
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
  }>;
};

export type ScopedRemoteDeviceByDeviceIndexRecord = {
  version?: number;
  deviceId?: string;
  scopedDevices?: ScopedRemoteDeviceRecord[];
  globalDevice?: ScopedRemoteDeviceRecord | null;
  updatedAt?: string;
};

export type ScopedRemoteDeviceScopeIndexRecord = {
  version?: number;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  devices?: ScopedRemoteDeviceRecord[];
  updatedAt?: string;
};

export type GlobalRemoteDeviceIndexRecord = {
  version?: number;
  devices?: ScopedRemoteDeviceRecord[];
  updatedAt?: string;
};

export type CompanyMembershipUserIndexRecord = {
  version?: number;
  userId?: string;
  memberships?: CompanyMembershipScopeRecord[];
  updatedAt?: string;
};

export type PublishedWorkspaceReferenceRecord = {
  id: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
};
