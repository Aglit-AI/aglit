/**
 * Subdomain Registration Model
 *
 * Represents a registered cryptographic subdomain for RSA verification
 */

export interface SubdomainRegistration {
  /** Hash of the subdomain (16 hex characters) */
  subdomainHash: string;

  /** RSA public key in PEM format */
  publicKey: string;

  /** Fingerprint of the public key */
  publicKeyFingerprint: string;

  /** User ID who registered this subdomain */
  userId: string;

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
}

/**
 * Subdomain registration request payload
 */
export interface SubdomainRegistrationRequest {
  /** Subdomain hash to register */
  subdomain: string;

  /** RSA public key */
  publicKey: string;

  /** Public key fingerprint */
  fingerprint: string;

  /** User ID */
  userId: string;

  /** Optional list of allowed agents */
  allowedAgents?: string[];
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