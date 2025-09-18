/**
 * Subdomain Verification Service
 *
 * Core business logic for cryptographic subdomain verification
 * Ported from MockCloudflareWorkersService to use pluggable storage
 */

import { StorageInterface } from '../interfaces/storage.interface';
import {
  SubdomainRegistration,
  SubdomainRegistrationRequest,
  SubdomainStatus
} from '../models/subdomain.model';
import {
  VerificationChallenge,
  ChallengeRequest,
  ChallengeResponse,
  SignatureVerificationRequest,
  SignatureVerificationResponse
} from '../models/challenge.model';

export interface VerificationServiceConfig {
  /** Challenge expiry time in minutes */
  challengeExpiryMinutes?: number;
  /** Rate limit window in minutes */
  rateLimitWindowMinutes?: number;
  /** Max requests per rate limit window */
  maxRequestsPerWindow?: number;
  /** Enable debug logging */
  debug?: boolean;
}

export interface APIResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  timestamp: string;
  version: string;
}

export class VerificationService {
  private storage: StorageInterface;
  private config: Required<VerificationServiceConfig>;

  constructor(storage: StorageInterface, config: VerificationServiceConfig = {}) {
    this.storage = storage;
    this.config = {
      challengeExpiryMinutes: config.challengeExpiryMinutes ?? 5,
      rateLimitWindowMinutes: config.rateLimitWindowMinutes ?? 15,
      maxRequestsPerWindow: config.maxRequestsPerWindow ?? 100,
      debug: config.debug ?? false
    };
  }

  /**
   * Register a new subdomain
   */
  async register(request: SubdomainRegistrationRequest): Promise<APIResponse> {
    try {
      this.log(`Registering subdomain: ${request.subdomain}`);

      // Validate required fields
      if (!request.subdomain || !request.publicKey || !request.fingerprint || !request.userId) {
        return this.createErrorResponse('Missing required fields', 400);
      }

      // Validate subdomain format (16 hex characters)
      if (!/^[a-f0-9]{16}$/.test(request.subdomain)) {
        return this.createErrorResponse('Invalid subdomain format', 400);
      }

      // Check if subdomain already exists
      const existing = await this.storage.get<SubdomainRegistration>(`subdomain:${request.subdomain}`);
      if (existing && existing.status === 'active') {
        return this.createErrorResponse('Subdomain already registered', 409);
      }

      // Validate public key format
      if (!request.publicKey.includes('-----BEGIN PUBLIC KEY-----')) {
        return this.createErrorResponse('Invalid public key format', 400);
      }

      // Verify subdomain hash matches public key
      const expectedHash = await this.generateSubdomainHash(request.publicKey);
      if (expectedHash !== request.subdomain) {
        return this.createErrorResponse('Subdomain hash does not match public key', 400);
      }

      // Create registration record
      const registration: SubdomainRegistration = {
        subdomainHash: request.subdomain,
        publicKey: request.publicKey,
        publicKeyFingerprint: request.fingerprint,
        userId: request.userId,
        allowedAgents: request.allowedAgents || [],
        registeredAt: new Date().toISOString(),
        accessCount: 0,
        status: 'active',
        verificationMethod: 'rsa-sha256'
      };

      // Store registration
      await this.storage.put(`subdomain:${request.subdomain}`, registration);

      this.log(`✅ Registered: ${request.subdomain}.aglit.ai`);

      return this.createSuccessResponse({
        registrationId: request.subdomain,
        subdomain: `${request.subdomain}.aglit.ai`,
        status: 'registered',
        method: 'rsa-sha256'
      });

    } catch (error) {
      this.log(`❌ Registration error: ${error}`);
      return this.createErrorResponse('Internal server error', 500);
    }
  }

  /**
   * Create a verification challenge
   */
  async createChallenge(request: ChallengeRequest): Promise<ChallengeResponse> {
    try {
      this.log(`Creating challenge for: ${request.subdomainHash}`);

      // Check if subdomain exists
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${request.subdomainHash}`);
      if (!registration) {
        return {
          success: false,
          error: `Subdomain not found: ${request.subdomainHash}`
        };
      }

      if (registration.status !== 'active') {
        return {
          success: false,
          error: 'Subdomain is not active'
        };
      }

      // Generate challenge
      const nonce = this.generateNonce();
      const challengeData = this.generateChallengeData(registration.subdomainHash, nonce);
      const expiresAt = new Date(Date.now() + this.config.challengeExpiryMinutes * 60 * 1000).toISOString();

      const challenge: VerificationChallenge = {
        nonce,
        subdomainHash: request.subdomainHash,
        challengeData,
        expiresAt,
        algorithm: 'RSA-SHA256',
        createdAt: new Date().toISOString()
      };

      // Store challenge with TTL
      const ttlSeconds = this.config.challengeExpiryMinutes * 60;
      await this.storage.put(`challenge:${nonce}`, challenge, ttlSeconds);

      this.log(`✅ Challenge created: ${nonce}`);

      return {
        success: true,
        nonce,
        challengeData,
        expiresAt
      };

    } catch (error) {
      this.log(`❌ Challenge creation error: ${error}`);
      return {
        success: false,
        error: 'Failed to create challenge'
      };
    }
  }

  /**
   * Verify a cryptographic signature
   */
  async verifySignature(request: SignatureVerificationRequest): Promise<SignatureVerificationResponse> {
    try {
      this.log(`Verifying signature for nonce: ${request.nonce}`);

      // Get challenge
      const challenge = await this.storage.get<VerificationChallenge>(`challenge:${request.nonce}`);
      if (!challenge) {
        return {
          verified: false,
          error: 'Challenge not found or expired'
        };
      }

      // Check if challenge is expired
      if (new Date() > new Date(challenge.expiresAt)) {
        await this.storage.delete(`challenge:${request.nonce}`);
        return {
          verified: false,
          error: 'Challenge expired'
        };
      }

      // Get subdomain registration
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${challenge.subdomainHash}`);
      if (!registration) {
        return {
          verified: false,
          error: 'Subdomain not found'
        };
      }

      // Verify user ownership
      if (registration.userId !== request.userId) {
        return {
          verified: false,
          error: 'User not authorized for this subdomain'
        };
      }

      // Verify signature
      const isValid = await this.verifyRSASignature(
        challenge.challengeData,
        request.signature,
        registration.publicKey
      );

      if (!isValid) {
        return {
          verified: false,
          error: 'Invalid signature'
        };
      }

      // Update registration stats
      registration.lastVerified = new Date().toISOString();
      registration.accessCount++;
      await this.storage.put(`subdomain:${registration.subdomainHash}`, registration);

      // Clean up challenge
      await this.storage.delete(`challenge:${request.nonce}`);

      this.log(`✅ Signature verified for: ${challenge.subdomainHash}`);

      return {
        verified: true,
        subdomainHash: challenge.subdomainHash,
        verifiedAt: new Date().toISOString()
      };

    } catch (error) {
      this.log(`❌ Signature verification error: ${error}`);
      return {
        verified: false,
        error: 'Verification failed'
      };
    }
  }

  /**
   * Get subdomain status
   */
  async getStatus(subdomainHash: string): Promise<SubdomainStatus> {
    try {
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${subdomainHash}`);

      if (!registration) {
        return { exists: false };
      }

      return {
        exists: true,
        status: registration.status,
        registeredAt: registration.registeredAt,
        lastVerified: registration.lastVerified,
        accessCount: registration.accessCount
      };

    } catch (error) {
      this.log(`❌ Status check error: ${error}`);
      return { exists: false };
    }
  }

  /**
   * Revoke a subdomain
   */
  async revoke(subdomainHash: string, userId: string): Promise<APIResponse> {
    try {
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${subdomainHash}`);

      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      if (registration.userId !== userId) {
        return this.createErrorResponse('Not authorized', 403);
      }

      registration.status = 'revoked';
      await this.storage.put(`subdomain:${subdomainHash}`, registration);

      this.log(`✅ Revoked: ${subdomainHash}`);

      return this.createSuccessResponse({
        subdomainHash,
        status: 'revoked',
        revokedAt: new Date().toISOString()
      });

    } catch (error) {
      this.log(`❌ Revocation error: ${error}`);
      return this.createErrorResponse('Internal server error', 500);
    }
  }

  /**
   * Generate subdomain hash from public key
   */
  private async generateSubdomainHash(publicKey: string): Promise<string> {
    const crypto = await import('node:crypto');
    const hash = crypto.createHash('sha256');
    hash.update(publicKey);
    return hash.digest('hex').substring(0, 16);
  }

  /**
   * Generate random nonce
   */
  private generateNonce(): string {
    const crypto = require('node:crypto');
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Generate challenge data
   */
  private generateChallengeData(subdomainHash: string, nonce: string): string {
    return `${subdomainHash}:${nonce}:${Date.now()}`;
  }

  /**
   * Verify RSA signature
   */
  private async verifyRSASignature(data: string, signature: string, publicKey: string): Promise<boolean> {
    try {
      const crypto = await import('node:crypto');
      const verify = crypto.createVerify('RSA-SHA256');
      verify.update(data, 'utf8');
      return verify.verify(publicKey, signature, 'hex');
    } catch (error) {
      this.log(`❌ RSA verification error: ${error}`);
      return false;
    }
  }

  /**
   * Create success response
   */
  private createSuccessResponse<T>(data: T): APIResponse<T> {
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
      version: '1.0.0'
    };
  }

  /**
   * Create error response
   */
  private createErrorResponse(error: string, statusCode?: number): APIResponse {
    return {
      success: false,
      error,
      timestamp: new Date().toISOString(),
      version: '1.0.0'
    };
  }

  /**
   * Debug logging
   */
  private log(message: string): void {
    if (this.config.debug) {
      console.log(`[VerificationService] ${message}`);
    }
  }
}