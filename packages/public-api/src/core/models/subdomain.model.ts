/**
 * Subdomain Registration Model
 *
 * Represents a registered cryptographic subdomain for RSA verification
 */

export interface SubdomainRegistration {
  /** Hash of the subdomain (40 hex characters) */
  subdomainHash: string;

  /** RSA public key in PEM format */
  publicKey: string;

  /** Fingerprint of the public key */
  publicKeyFingerprint: string;

  /** List of agent IDs allowed to use this subdomain */
  allowedAgents: string[];

  /** Timestamp when subdomain was registered */
  registeredAt: string;

  /** Timestamp of last successful verification */
  lastVerified?: string;

  /** Number of successful verifications */
  accessCount: number;

  /** Current status of the subdomain */
  status: 'active' | 'suspended' | 'revoked';

  /** Verification method used */
  verificationMethod: 'rsa-sha256';

  /** Registry-managed route kind. Omitted legacy records are tunnel routes. */
  routeKind?: 'tunnel' | 'workspace-vanity';

  /** True when this record is generated from managed deploy data. */
  managedByRegistry?: boolean;

  /** Workspace vanity token for workspace-vanity records. */
  vanitySubdomain?: string;

  /** Workspace route target for workspace-vanity records. */
  workspaceId?: string;

  /** Optional company route context for workspace-vanity records. */
  companyId?: string;

  /** Optional display name for debugging workspace-vanity records. */
  companyName?: string;

  /** Last registry sync timestamp. */
  lastUpdated?: string;

  /** MCP server connection information */
  mcpServerInfo: {
    /** Port the MCP server runs on locally */
    localPort: number;
    /** TryCloudflare tunnel URL (e.g., 'abc123-def456.trycloudflare.com') */
    tunnelUrl: string;
    /** When tunnel was started */
    tunnelStartedAt: string;
    /** Last successful tunnel heartbeat */
    lastHeartbeat?: string;
    /** Current tunnel status */
    tunnelStatus: 'active' | 'inactive' | 'expired';
  };
}

/**
 * Subdomain registration request payload
 */
export interface SubdomainRegistrationRequest {
  /** RSA public key */
  publicKey: string;

  /** Public key fingerprint */
  fingerprint: string;

  /** Agent ID for unique subdomain generation */
  employeeId: string;

  /** Optional list of allowed agents */
  allowedAgents?: string[];

  /** RSA signature of (publicKey + timestamp) for ownership verification */
  signature: string;

  /** Timestamp being signed for replay protection */
  timestamp: number;

  /** MCP server connection information */
  mcpServerInfo?: {
    /** Port the MCP server runs on locally */
    localPort: number;
    /** TryCloudflare tunnel URL (e.g., 'abc123-def456.trycloudflare.com') */
    tunnelUrl: string;
    /** When tunnel was started */
    tunnelStartedAt?: string;
    /** Current tunnel status */
    tunnelStatus?: 'active' | 'inactive' | 'expired';
  };
}

/**
 * Subdomain unregistration request payload
 */
export interface SubdomainUnregistrationRequest {
  /** RSA public key */
  publicKey: string;

  /** Public key fingerprint */
  fingerprint: string;

  /** Agent ID being unregistered */
  employeeId: string;

  /** Subdomain hash to unregister */
  subdomainHash: string;

  /** RSA signature of (publicKey + timestamp) for ownership verification */
  signature: string;

  /** Timestamp being signed for replay protection */
  timestamp: number;

  /** Action type for verification */
  action: 'unregister';
}

/**
 * Subdomain status response
 */
export interface SubdomainStatus {
  /** Whether subdomain exists and is active */
  exists: boolean;

  /** Current status if exists */
  status?: 'active' | 'suspended' | 'revoked';

  /** Registration timestamp if exists */
  registeredAt?: string;

  /** Last verification timestamp if exists */
  lastVerified?: string;

  /** Access count if exists */
  accessCount?: number;
}
