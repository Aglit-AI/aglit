/**
 * Verification Challenge Model
 *
 * Represents a cryptographic challenge for subdomain verification
 */

export interface VerificationChallenge {
  /** Unique nonce for this challenge */
  nonce: string;

  /** Subdomain hash this challenge is for */
  subdomainHash: string;

  /** Challenge data to be signed */
  challengeData: string;

  /** Expiration timestamp */
  expiresAt: string;

  /** Cryptographic algorithm used */
  algorithm: 'RSA-SHA256';

  /** Timestamp when challenge was created */
  createdAt: string;
}

/**
 * Challenge creation request
 */
export interface ChallengeRequest {
  /** Subdomain hash to create challenge for */
  subdomainHash?: string;

  /** Legacy alias for subdomain hash */
  subdomain?: string;
}

/**
 * Challenge response containing the challenge data
 */
export interface ChallengeResponse {
  /** Challenge nonce */
  nonce?: string;

  /** Challenge data to sign */
  challengeData?: string;

  /** Expiration timestamp */
  expiresAt?: string;

  /** Cryptographic algorithm used */
  algorithm?: 'RSA-SHA256';

  /** Error message if unsuccessful */
  error?: string;
}

/**
 * Signature verification request
 */
export interface SignatureVerificationRequest {
  /** Challenge nonce */
  nonce: string;

  /** Signature to verify */
  signature: string;

  /** User ID making the request */
  userId?: string;
}

/**
 * Signature verification response
 */
export interface SignatureVerificationResponse {
  /** Whether signature is valid */
  verified: boolean;

  /** Subdomain hash that was verified */
  subdomainHash?: string;

  /** Error message if verification failed */
  error?: string;

  /** Timestamp of verification */
  verifiedAt?: string;
}
