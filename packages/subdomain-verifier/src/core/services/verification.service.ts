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
  SignatureVerificationResponse
} from '../models/challenge.model';

export interface VerificationServiceConfig {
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

      // Validate subdomain format (40 hex characters)
      if (!/^[a-f0-9]{40}$/.test(request.subdomain)) {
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

      this.log(`✅ Registered: ${request.subdomain}.mcp.aglit.ai`);

      return this.createSuccessResponse({
        registrationId: request.subdomain,
        subdomain: `${request.subdomain}.mcp.aglit.ai`,
        status: 'registered',
        method: 'rsa-sha256'
      });

    } catch (error) {
      this.log(`❌ Registration error: ${error}`);
      return this.createErrorResponse('Internal server error', 500);
    }
  }


  /**
   * Verify ownership via direct RSA signature verification
   */
  async verifyOwnership(request: { subdomainHash: string; signature: string; userId: string; timestamp: number }): Promise<SignatureVerificationResponse> {
    try {
      this.log(`Verifying ownership for subdomain: ${request.subdomainHash}`);

      // Get subdomain registration
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${request.subdomainHash}`);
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

      // Check timestamp to prevent replay attacks (5 minute window)
      const now = Date.now();
      const timestampAge = now - request.timestamp;
      if (timestampAge > 5 * 60 * 1000 || timestampAge < 0) {
        return {
          verified: false,
          error: 'Request timestamp is invalid or too old'
        };
      }

      // Create challenge data from subdomain and timestamp
      const challengeData = `${request.subdomainHash}:${request.timestamp}`;

      // Verify signature
      const isValid = await this.verifyRSASignature(
        challengeData,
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

      this.log(`✅ Ownership verified for: ${request.subdomainHash}`);

      return {
        verified: true,
        subdomainHash: request.subdomainHash,
        verifiedAt: new Date().toISOString()
      };

    } catch (error) {
      this.log(`❌ Ownership verification error: ${error}`);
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

    // Remove PEM headers and whitespace for consistent hashing (matches client implementation)
    const keyData = publicKey
      .replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');

    const hash = crypto.createHash('sha256');
    hash.update(keyData, 'utf8');
    return hash.digest('hex').substring(0, 40);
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