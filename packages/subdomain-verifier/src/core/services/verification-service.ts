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
  SubdomainUnregistrationRequest,
  SubdomainStatus
} from '../models/subdomain.model';
import {
  ChallengeRequest,
  ChallengeResponse,
  SignatureVerificationRequest,
  SignatureVerificationResponse,
  VerificationChallenge
} from '../models/challenge.model';

export interface VerificationServiceConfig {
  /** Rate limit window in minutes */
  rateLimitWindowMinutes?: number;
  /** Max requests per rate limit window */
  maxRequestsPerWindow?: number;
  /** Enable debug logging */
  debug?: boolean;
  /** Minutes before a challenge expires */
  challengeExpiryMinutes?: number;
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
  private readonly challengePrefix = 'challenge:';

  constructor(storage: StorageInterface, config: VerificationServiceConfig = {}) {
    this.storage = storage;
    this.config = {
      rateLimitWindowMinutes: config.rateLimitWindowMinutes ?? 15,
      maxRequestsPerWindow: config.maxRequestsPerWindow ?? 100,
      debug: config.debug ?? false,
      challengeExpiryMinutes: config.challengeExpiryMinutes ?? 5
    };
  }

  /**
   * Register a new subdomain with immediate ownership verification
   */
  async register(request: SubdomainRegistrationRequest): Promise<APIResponse> {
    try {
      this.log(`Registering subdomain for public key fingerprint: ${request.fingerprint}`);

      // Validate required fields
      if (!request.publicKey || !request.fingerprint || !request.signature || !request.timestamp || !request.agentId) {
        return this.createErrorResponse('Missing required fields (publicKey, fingerprint, agentId, signature, timestamp)', 400);
      }

      // Validate public key format
      if (!request.publicKey.includes('-----BEGIN PUBLIC KEY-----')) {
        return this.createErrorResponse('Invalid public key format', 400);
      }

      // Validate public key strength (must be at least 2048 bits)
      if (!this.validateKeyStrength(request.publicKey)) {
        return this.createErrorResponse('Public key must be at least 2048 bits', 400);
      }

      // Validate timestamp (must be within 5 minutes, not future)
      const now = Date.now();
      const timestampAge = now - request.timestamp;
      if (timestampAge > 5 * 60 * 1000 || timestampAge < 0) {
        return this.createErrorResponse('Request timestamp is invalid or too old', 400);
      }

      // Derive subdomain hash from public key
      const subdomainHash = await this.generateSubdomainHash(request.publicKey, request.agentId);

      // Check if subdomain already exists - if so, we'll update it instead of creating new
      const existing = await this.storage.get<SubdomainRegistration>(`subdomain:${subdomainHash}`);
      const isUpdate = existing && existing.status === 'active';

      if (isUpdate) {
        this.log(`Updating existing registration for subdomain: ${subdomainHash}`);
      }

      // Verify signature of (publicKey + timestamp)
      const isValidSignature = await this.verifySignature(
        request.publicKey,
        request.signature,
        request.timestamp
      );

      if (!isValidSignature) {
        return this.createErrorResponse('Invalid signature - ownership verification failed', 401);
      }

      // Create or update registration record
      const registration: SubdomainRegistration = {
        subdomainHash,
        publicKey: request.publicKey,
        publicKeyFingerprint: request.fingerprint,
        allowedAgents: request.allowedAgents || [],
        registeredAt: existing?.registeredAt || new Date().toISOString(),
        lastVerified: new Date().toISOString(), // Mark as verified immediately
        accessCount: existing?.accessCount || 0,
        status: 'active',
        verificationMethod: 'rsa-sha256',
        mcpServerInfo: {
          localPort: request.mcpServerInfo?.localPort || 8081,
          trycloudflareUrl: request.mcpServerInfo?.trycloudflareUrl || '',
          tunnelStartedAt: request.mcpServerInfo?.tunnelStartedAt || new Date().toISOString(),
          lastHeartbeat: new Date().toISOString(),
          tunnelStatus: request.mcpServerInfo?.tunnelStatus || 'active'
        }
      };

      // Store registration
      await this.storage.put(`subdomain:${subdomainHash}`, registration);

      this.log(`✅ ${isUpdate ? 'Updated' : 'Registered'} and verified: ${subdomainHash}.aglit.ai`);

      return this.createSuccessResponse({
        registrationId: subdomainHash,
        subdomainHash,
        subdomain: `${subdomainHash}.aglit.ai`,
        status: isUpdate ? 'updated' : 'verified',
        method: 'rsa-sha256'
      });

    } catch (error) {
      this.log(`❌ Registration error: ${error}`);
      return this.createErrorResponse('Internal server error', 500);
    }
  }


  /**
   * Create a verification challenge for a registered subdomain.
   */
  async createChallenge(request: ChallengeRequest): Promise<APIResponse<ChallengeResponse>> {
    try {
      const subdomainHash = request.subdomainHash ?? request.subdomain;

      if (!subdomainHash) {
        return this.createErrorResponse('subdomainHash is required', 400);
      }

      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${subdomainHash}`);
      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      if (registration.status !== 'active') {
        return this.createErrorResponse('Subdomain is not active', 403);
      }

      const crypto = await import('node:crypto');
      const nonce = crypto.randomBytes(32).toString('hex');
      const challengeData = `subdomain=${request.subdomainHash}&nonce=${nonce}&timestamp=${Date.now()}`;
      const expiresAt = new Date(Date.now() + this.config.challengeExpiryMinutes * 60 * 1000).toISOString();

      const challenge: VerificationChallenge = {
        nonce,
        subdomainHash,
        challengeData,
        expiresAt,
        algorithm: 'RSA-SHA256',
        createdAt: new Date().toISOString()
      };

      await this.storage.put(`${this.challengePrefix}${nonce}`, challenge, this.config.challengeExpiryMinutes * 60);

      this.log(`🔐 Challenge generated for subdomain: ${subdomainHash}`);

      return this.createSuccessResponse({
        nonce,
        challengeData,
        expiresAt,
        algorithm: challenge.algorithm
      });

    } catch (error) {
      this.log(`❌ Challenge generation error: ${error}`);
      return this.createErrorResponse('Challenge generation failed', 500);
    }
  }

  /**
   * Verify ownership via direct RSA signature verification.
   */
  async verifyOwnership(request: { subdomainHash: string; signature: string; timestamp: number }): Promise<SignatureVerificationResponse> {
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

      // Skip user ownership check since userId is no longer used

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
  async revoke(subdomainHash: string): Promise<APIResponse> {
    try {
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${subdomainHash}`);

      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      // Note: Authorization now relies on cryptographic verification rather than userId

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
   * Unregister a subdomain with RSA signature verification
   */
  async unregister(request: SubdomainUnregistrationRequest): Promise<APIResponse> {
    try {
      // Validate required fields
      if (!request.publicKey || !request.fingerprint || !request.signature || !request.timestamp || !request.subdomainHash || !request.agentId) {
        return this.createErrorResponse('Missing required fields for unregistration', 400);
      }

      // Validate timestamp (prevent replay attacks)
      const now = Date.now();
      const requestTime = request.timestamp;
      const timeDiff = Math.abs(now - requestTime);
      const maxTimeDiff = 5 * 60 * 1000; // 5 minutes

      if (timeDiff > maxTimeDiff) {
        return this.createErrorResponse('Request timestamp is too old or too far in future', 400);
      }

      // Check if subdomain exists
      const registration = await this.storage.get<SubdomainRegistration>(`subdomain:${request.subdomainHash}`);
      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      // Verify ownership by checking public key matches
      if (registration.publicKey !== request.publicKey) {
        return this.createErrorResponse('Public key does not match registered subdomain', 403);
      }

      // Verify RSA signature for authorization
      const isValidSignature = await this.verifySignature(
        request.publicKey,
        request.signature,
        request.timestamp
      );

      if (!isValidSignature) {
        return this.createErrorResponse('Invalid signature - ownership verification failed', 401);
      }

      // Verify agent ID matches if specified in registration
      if (registration.allowedAgents && !registration.allowedAgents.includes(request.agentId)) {
        return this.createErrorResponse('Agent ID not authorized for this subdomain', 403);
      }

      // Delete the registration completely (unlike revoke which marks as revoked)
      await this.storage.delete(`subdomain:${request.subdomainHash}`);

      this.log(`✅ Unregistered: ${request.subdomainHash} for agent: ${request.agentId}`);

      return this.createSuccessResponse({
        subdomainHash: request.subdomainHash,
        agentId: request.agentId,
        status: 'unregistered',
        unregisteredAt: new Date().toISOString()
      });

    } catch (error) {
      this.log(`❌ Unregistration error: ${error}`);
      return this.createErrorResponse('Internal server error', 500);
    }
  }

  /**
   * Generate subdomain hash from public key (consistent with crypto package)
   */
  private async generateSubdomainHash(publicKey: string, agentId: string): Promise<string> {
    const crypto = await import('node:crypto');

    // Use consistent algorithm with crypto package - include agentId for unique per-agent subdomains
    const keyBody = publicKey.trim().split(/\r?\n/).slice(1, -1).join('\n');

    // Combine public key and agent ID for unique hash (same as backend)
    const combinedData = `${keyBody}:${agentId}`;
    const hash = crypto.createHash('sha256');
    hash.update(combinedData, 'utf8');
    return hash.digest('hex').substring(0, 40);
  }


  /**
   * Validate RSA public key strength (must be at least 2048 bits)
   */
  private validateKeyStrength(publicKey: string): boolean {
    try {
      // Extract the key size from the public key
      // This is a basic check - in production you might want more thorough validation
      const keyBody = publicKey
        .replace(/-----BEGIN PUBLIC KEY-----/, '')
        .replace(/-----END PUBLIC KEY-----/, '')
        .replace(/\s/g, '');

      // Base64 decode and check approximate size
      // 2048-bit RSA public key is approximately 270-300 bytes when DER encoded
      const keyBytes = Buffer.from(keyBody, 'base64').length;

      // Rough validation: 2048-bit keys should be at least 270 bytes
      // 4096-bit keys are around 550 bytes
      return keyBytes >= 270;
    } catch (error) {
      this.log(`❌ Key strength validation error: ${error}`);
      return false;
    }
  }

  /**
   * Verify signature of (publicKey + timestamp) - UPDATED to match crypto package format
   */
  private async verifySignature(publicKey: string, signature: string, timestamp: number): Promise<boolean> {
    try {
      // Normalize public key format to match client signing (consistent with crypto package)
      const normalizedPublicKey = publicKey.replace(/\r\n/g, '\n').trim();

      // Create the data that should have been signed: publicKey + timestamp (consistent with crypto package)
      const signedData = normalizedPublicKey + timestamp.toString();

      console.log(`🔍 [DEBUG] Signature verification attempt:`, {
        dataLength: signedData.length,
        signatureLength: signature.length,
        timestamp,
        timestampAsString: timestamp.toString(),
        currentTime: Date.now(),
        timeDiff: timestamp - Date.now(),
        publicKeyStart: publicKey.substring(0, 100) + '...',
        signatureStart: signature.substring(0, 50) + '...',
        signedDataPreview: signedData.substring(0, 200) + '...',
        originalPublicKeyPreview: publicKey.substring(0, 100) + '...',
        normalizedPublicKeyPreview: normalizedPublicKey.substring(0, 100) + '...'
      });

      const result = await this.verifyRSASignature(signedData, signature, normalizedPublicKey);

      console.log(`🔍 [DEBUG] Signature verification result: ${result}`);

      return result;
    } catch (error) {
      console.error(`❌ [DEBUG] Signature verification error:`, error);
      this.log(`❌ Signature verification error: ${error}`);
      return false;
    }
  }

  /**
   * Verify RSA signature using Web Crypto API (Cloudflare Workers compatible)
   */
  private async verifyRSASignature(data: string, signature: string, publicKey: string): Promise<boolean> {
    try {
      console.log(`🔍 [DEBUG] Using Web Crypto API for RSA verification`);

      // Convert PEM public key to CryptoKey
      const pemHeader = '-----BEGIN PUBLIC KEY-----';
      const pemFooter = '-----END PUBLIC KEY-----';
      const pemContents = publicKey.replace(pemHeader, '').replace(pemFooter, '').replace(/\s/g, '');

      // Decode base64 to ArrayBuffer
      const binaryDer = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));

      // Import the public key
      const cryptoKey = await crypto.subtle.importKey(
        'spki',
        binaryDer,
        {
          name: 'RSASSA-PKCS1-v1_5',
          hash: 'SHA-256'
        },
        false,
        ['verify']
      );

      console.log(`🔍 [DEBUG] Successfully imported public key`);

      // Convert data and signature to ArrayBuffer
      const dataBuffer = new TextEncoder().encode(data);
      const signatureBuffer = new Uint8Array(signature.match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));

      console.log(`🔍 [DEBUG] Verifying with RSASSA-PKCS1-v1_5...`);

      // Verify signature using PKCS1 v1.5 (matches our client)
      const isValid = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        cryptoKey,
        signatureBuffer,
        dataBuffer
      );

      console.log(`🔍 [DEBUG] Web Crypto verification result: ${isValid}`);
      return isValid;

    } catch (error) {
      console.error(`❌ [DEBUG] Web Crypto RSA verification error:`, error);
      this.log(`❌ RSA verification error: ${error}`);
      return false;
    }
  }

  /**
   * Create success response
   */
  private createSuccessResponse<T extends Record<string, any>>(data: T): APIResponse<T> {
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
