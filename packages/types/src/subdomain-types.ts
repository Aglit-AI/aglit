/**
 * Subdomain and signature verification types for API communication
 */

/**
 * Signature verification request
 */
export type SignatureVerificationRequest = {
  /** Challenge nonce */
  nonce: string;
  /** Signature to verify */
  signature: string;
  /** User ID making the request */
  userId?: string;
};

/**
 * Signature verification response
 */
export type SignatureVerificationResponse = {
  /** Whether signature is valid */
  verified: boolean;
  /** Subdomain hash that was verified */
  subdomainHash?: string;
  /** Error message if verification failed */
  error?: string;
  /** Timestamp of verification */
  verifiedAt?: string;
};

/**
 * Subdomain registration data
 */
export type SubdomainRegistration = {
  subdomainHash: string;
  publicKey: string;
  publicKeyFingerprint: string;
  allowedAgents: string[];
  registeredAt: string;
  lastVerified: string;
  accessCount: number;
  status: 'pending' | 'verified' | 'active' | 'revoked';
  verificationMethod: 'rsa-sha256';
  routeKind?: 'tunnel' | 'workspace-vanity';
  managedByRegistry?: boolean;
  vanitySubdomain?: string;
  workspaceId?: string;
  companyId?: string;
  companyName?: string;
  lastUpdated?: string;
  mcpServerInfo: {
    localPort: number;
    tunnelUrl: string;
    tunnelStartedAt: string;
    lastHeartbeat: string;
    tunnelStatus: 'active' | 'inactive' | 'error';
  };
};

/**
 * Subdomain registration request
 */
export type SubdomainRegistrationRequest = {
  publicKey: string;
  fingerprint: string;
  signature: string;
  timestamp: number;
  employeeId?: string;
  allowedAgents?: string[];
  deviceTunnel?: {
    private_transport_version?: 1;
    deviceId: string;
    deviceName?: string;
    localPort?: number;
    runtimeMode?: 'development' | 'production' | string;
    isPackaged?: boolean;
    managedDevice?: boolean;
    runtimeInstanceId?: string;
    appVersion?: string;
  };
  mcpServerInfo?: {
    localPort?: number;
    tunnelUrl?: string;
    tunnelStartedAt?: string;
    tunnelStatus?: 'active' | 'inactive' | 'error';
  };
};

/**
 * Subdomain unregistration request
 */
export type SubdomainUnregistrationRequest = {
  subdomainHash: string;
  publicKey: string;
  fingerprint: string;
  signature: string;
  timestamp: number;
  employeeId: string;
};

/**
 * Subdomain status response
 */
export type SubdomainStatus = {
  exists: boolean;
  status?: 'pending' | 'verified' | 'active' | 'revoked';
  registeredAt?: string;
  lastVerified?: string;
  accessCount?: number;
};

export type DeviceTunnelTokenResponse = {
  success: true;
  deviceId: string;
  tunnelId: string;
  tunnelName: string;
  hostname: string;
  tunnelUrl: string;
  connectorToken: string;
  transport?: 'private' | 'public';
};

export type DeviceTunnelTokenErrorResponse = {
  success: false;
  error: string;
  message?: string;
};

export type DeviceTunnelTokenApiResponse =
  | DeviceTunnelTokenResponse
  | DeviceTunnelTokenErrorResponse;
