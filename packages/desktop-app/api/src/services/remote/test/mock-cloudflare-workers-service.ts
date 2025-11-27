/**
 * Mock Cloudflare Workers Service for Local Testing
 * Implements identical verification logic to production Cloudflare Workers
 */

import * as crypto from 'crypto';
import { EventEmitter } from 'events';

export interface MockSubdomainRegistration {
  subdomainHash: string;
  publicKey: string;
  publicKeyFingerprint: string;
  userId: string;
  allowedAgents: string[];
  registeredAt: string;
  lastVerified?: string;
  accessCount: number;
  status: 'active' | 'suspended' | 'revoked';
  verificationMethod: 'rsa-sha256';
}

export interface MockVerificationChallenge {
  nonce: string;
  subdomainHash: string;
  challengeData: string;
  expiresAt: string;
  algorithm: 'RSA-SHA256';
}

export interface MockAPIResponse {
  success: boolean;
  data?: any;
  error?: string;
  timestamp: string;
  version: string;
}

export interface MockRateLimitData {
  count: number;
  windowStart: number;
}

const API_VERSION = '1.0.0';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';
const CHALLENGE_EXPIRY_MINUTES = 5;
const RATE_LIMIT_WINDOW_MINUTES = 15;
const RATE_LIMIT_MAX_REQUESTS = 100;

/**
 * Mock Cloudflare Workers Service
 * Provides local testing environment with identical behavior to production
 */
export class MockCloudflareWorkersService extends EventEmitter {
  private registrations: Map<string, MockSubdomainRegistration> = new Map();
  private challenges: Map<string, MockVerificationChallenge> = new Map();
  private rateLimits: Map<string, MockRateLimitData> = new Map();
  private adminApiKey: string;
  private isRunning: boolean = false;

  constructor(adminApiKey: string = 'test-admin-key') {
    super();
    this.adminApiKey = adminApiKey;
    this.setupCleanupInterval();
  }

  /**
   * Start the mock service
   */
  start(): void {
    this.isRunning = true;
    this.emit('service-started');
    console.log('🔐 [MOCK-CF-WORKERS] Service started');
  }

  /**
   * Stop the mock service
   */
  stop(): void {
    this.isRunning = false;
    this.cleanup();
    this.emit('service-stopped');
    console.log('🛑 [MOCK-CF-WORKERS] Service stopped');
  }

  /**
   * Register a new subdomain
   */
  async register(data: {
    subdomain: string;
    publicKey: string;
    fingerprint: string;
    userId: string;
    allowedAgents?: string[];
  }): Promise<MockAPIResponse> {
    try {
      if (!this.isRunning) {
        return this.createErrorResponse('Service not running', 503);
      }

      // Validate required fields
      if (!data.subdomain || !data.publicKey || !data.fingerprint || !data.userId) {
        return this.createErrorResponse('Missing required fields', 400);
      }

      // Validate subdomain format (16 hex characters)
      if (!/^[a-f0-9]{16}$/.test(data.subdomain)) {
        return this.createErrorResponse('Invalid subdomain format', 400);
      }

      // Check if subdomain already exists - allow updates (matching production worker behavior)
      const existing = this.registrations.get(data.subdomain);
      const isUpdate = existing && existing.status === 'active';

      // Validate public key format
      if (!data.publicKey.includes('-----BEGIN PUBLIC KEY-----')) {
        return this.createErrorResponse('Invalid public key format', 400);
      }

      // Verify subdomain hash matches public key
      const expectedHash = await this.generateSubdomainHash(data.publicKey);
      if (expectedHash !== data.subdomain) {
        return this.createErrorResponse('Subdomain hash does not match public key', 400);
      }

      // Create or update registration record
      const registration: MockSubdomainRegistration = {
        subdomainHash: data.subdomain,
        publicKey: data.publicKey,
        publicKeyFingerprint: data.fingerprint,
        userId: data.userId,
        allowedAgents: data.allowedAgents || [],
        registeredAt: existing?.registeredAt || new Date().toISOString(),
        accessCount: existing?.accessCount || 0,
        status: 'active',
        verificationMethod: 'rsa-sha256',
      };

      // Store registration
      this.registrations.set(data.subdomain, registration);

      this.emit('subdomain-registered', registration);
      console.log(
        `✅ [MOCK-CF-WORKERS] ${isUpdate ? 'Updated' : 'Registered'}: ${data.subdomain}.aglit.ai`
      );

      return this.createSuccessResponse({
        registrationId: data.subdomain,
        subdomain: `${data.subdomain}.aglit.ai`,
        status: isUpdate ? 'updated' : 'registered',
        allowedAgents: registration.allowedAgents,
      });
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Registration error:', error);
      return this.createErrorResponse('Registration failed', 500);
    }
  }

  /**
   * Generate verification challenge
   */
  async generateChallenge(data: { subdomain: string }): Promise<MockAPIResponse> {
    try {
      if (!this.isRunning) {
        return this.createErrorResponse('Service not running', 503);
      }

      if (!data.subdomain) {
        return this.createErrorResponse('Subdomain required', 400);
      }

      // Get subdomain registration
      const registration = this.registrations.get(data.subdomain);
      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      if (registration.status !== 'active') {
        return this.createErrorResponse('Subdomain not active', 403);
      }

      // Generate cryptographically secure challenge
      const nonce = this.generateSecureNonce();
      const challengeData = `subdomain=${data.subdomain}&nonce=${nonce}&timestamp=${Date.now()}`;

      const challenge: MockVerificationChallenge = {
        nonce,
        subdomainHash: data.subdomain,
        challengeData,
        expiresAt: new Date(Date.now() + CHALLENGE_EXPIRY_MINUTES * 60 * 1000).toISOString(),
        algorithm: SIGNATURE_ALGORITHM,
      };

      // Store challenge temporarily
      this.challenges.set(nonce, challenge);

      this.emit('challenge-generated', challenge);
      console.log(`🔐 [MOCK-CF-WORKERS] Challenge generated for: ${data.subdomain}`);

      return this.createSuccessResponse({
        nonce,
        challengeData,
        algorithm: SIGNATURE_ALGORITHM,
        expiresAt: challenge.expiresAt,
      });
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Challenge generation error:', error);
      return this.createErrorResponse('Challenge generation failed', 500);
    }
  }

  /**
   * Verify signature
   */
  async verify(data: { nonce: string; signature: string }): Promise<MockAPIResponse> {
    try {
      if (!this.isRunning) {
        return this.createErrorResponse('Service not running', 503);
      }

      if (!data.nonce || !data.signature) {
        return this.createErrorResponse('Nonce and signature required', 400);
      }

      // Get challenge
      const challenge = this.challenges.get(data.nonce);
      if (!challenge) {
        return this.createErrorResponse('Challenge not found or expired', 404);
      }

      // Check expiration
      if (new Date() > new Date(challenge.expiresAt)) {
        this.challenges.delete(data.nonce);
        return this.createErrorResponse('Challenge expired', 410);
      }

      // Get subdomain registration
      const registration = this.registrations.get(challenge.subdomainHash);
      if (!registration) {
        return this.createErrorResponse('Subdomain registration not found', 404);
      }

      // Verify signature using Node.js crypto (simulating Web Crypto API)
      const isValid = await this.verifyRSASignature(
        challenge.challengeData,
        data.signature,
        registration.publicKey
      );

      if (isValid) {
        // Update registration stats
        registration.lastVerified = new Date().toISOString();
        registration.accessCount += 1;
        this.registrations.set(challenge.subdomainHash, registration);

        // Clean up challenge
        this.challenges.delete(data.nonce);

        this.emit('signature-verified', {
          subdomainHash: challenge.subdomainHash,
          userId: registration.userId,
        });
        console.log(`✅ [MOCK-CF-WORKERS] Verified: ${challenge.subdomainHash}.aglit.ai`);

        return this.createSuccessResponse({
          verified: true,
          subdomain: `${challenge.subdomainHash}.aglit.ai`,
          userId: registration.userId,
          allowedAgents: registration.allowedAgents,
          verifiedAt: registration.lastVerified,
        });
      } else {
        this.emit('signature-verification-failed', {
          subdomainHash: challenge.subdomainHash,
        });
        console.log(
          `❌ [MOCK-CF-WORKERS] Verification failed: ${challenge.subdomainHash}.aglit.ai`
        );

        return this.createSuccessResponse({
          verified: false,
          error: 'Invalid signature',
        });
      }
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Verification error:', error);
      return this.createErrorResponse('Verification failed', 500);
    }
  }

  /**
   * Get subdomain status
   */
  async getStatus(subdomain: string): Promise<MockAPIResponse> {
    try {
      if (!this.isRunning) {
        return this.createErrorResponse('Service not running', 503);
      }

      if (!subdomain) {
        return this.createErrorResponse('Subdomain required', 400);
      }

      const registration = this.registrations.get(subdomain);
      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      return this.createSuccessResponse({
        subdomain: `${subdomain}.aglit.ai`,
        status: registration.status,
        registeredAt: registration.registeredAt,
        lastVerified: registration.lastVerified,
        accessCount: registration.accessCount,
        allowedAgents: registration.allowedAgents.length,
        verificationMethod: registration.verificationMethod,
      });
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Status check error:', error);
      return this.createErrorResponse('Status check failed', 500);
    }
  }

  /**
   * Revoke subdomain
   */
  async revoke(data: {
    subdomain: string;
    reason: string;
    apiKey?: string;
  }): Promise<MockAPIResponse> {
    try {
      if (!this.isRunning) {
        return this.createErrorResponse('Service not running', 503);
      }

      if (!data.subdomain || !data.reason) {
        return this.createErrorResponse('Subdomain and reason required', 400);
      }

      // Check admin API key
      if (data.apiKey !== this.adminApiKey) {
        return this.createErrorResponse('Invalid admin API key', 403);
      }

      const registration = this.registrations.get(data.subdomain);
      if (!registration) {
        return this.createErrorResponse('Subdomain not found', 404);
      }

      registration.status = 'revoked';
      this.registrations.set(data.subdomain, registration);

      this.emit('subdomain-revoked', {
        subdomainHash: data.subdomain,
        reason: data.reason,
      });
      console.log(`🚨 [MOCK-CF-WORKERS] Revoked: ${data.subdomain}.aglit.ai - ${data.reason}`);

      return this.createSuccessResponse({
        subdomain: `${data.subdomain}.aglit.ai`,
        status: 'revoked',
        reason: data.reason,
        revokedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Revocation error:', error);
      return this.createErrorResponse('Revocation failed', 500);
    }
  }

  /**
   * Check rate limit
   */
  checkRateLimit(clientIP: string): { allowed: boolean; remaining?: number } {
    try {
      const key = clientIP;
      const now = Date.now();
      const windowStart = now - RATE_LIMIT_WINDOW_MINUTES * 60 * 1000;

      // Get current count
      const currentData = this.rateLimits.get(key);
      let requestCount = 0;

      if (currentData && currentData.windowStart > windowStart) {
        requestCount = currentData.count;
      }

      if (requestCount >= RATE_LIMIT_MAX_REQUESTS) {
        return { allowed: false };
      }

      // Update count
      this.rateLimits.set(key, {
        count: requestCount + 1,
        windowStart: currentData ? currentData.windowStart : now,
      });

      return {
        allowed: true,
        remaining: RATE_LIMIT_MAX_REQUESTS - requestCount - 1,
      };
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Rate limit check error:', error);
      return { allowed: true }; // Fail open
    }
  }

  /**
   * Get service statistics
   */
  getServiceStats(): {
    registrations: number;
    activeChallenges: number;
    rateLimitEntries: number;
    isRunning: boolean;
  } {
    return {
      registrations: this.registrations.size,
      activeChallenges: this.challenges.size,
      rateLimitEntries: this.rateLimits.size,
      isRunning: this.isRunning,
    };
  }

  /**
   * Reset all data (for testing)
   */
  reset(): void {
    this.registrations.clear();
    this.challenges.clear();
    this.rateLimits.clear();
    console.log('🔄 [MOCK-CF-WORKERS] Service reset');
  }

  // Private helper methods

  private async generateSubdomainHash(publicKey: string): Promise<string> {
    const keyBody = publicKey.trim().split(/\r?\n/).slice(1, -1).join('\n');
    const hash = crypto.createHash('sha256').update(keyBody, 'utf8').digest('hex');

    return hash.substring(0, 16); // Short hash for subdomain format
  }

  private async verifyRSASignature(
    data: string,
    signature: string,
    publicKeyPem: string
  ): Promise<boolean> {
    try {
      // Use Node.js crypto to simulate Web Crypto API verification
      return crypto.verify(
        SIGNATURE_ALGORITHM,
        Buffer.from(data, 'utf8'),
        {
          key: publicKeyPem,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
        },
        Buffer.from(signature, 'hex')
      );
    } catch (error) {
      console.error('❌ [MOCK-CF-WORKERS] Signature verification error:', error);
      return false;
    }
  }

  private generateSecureNonce(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  private createSuccessResponse(data: any): MockAPIResponse {
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
      version: API_VERSION,
    };
  }

  private createErrorResponse(error: string, _statusCode?: number): MockAPIResponse {
    return {
      success: false,
      error,
      timestamp: new Date().toISOString(),
      version: API_VERSION,
    };
  }

  private setupCleanupInterval(): void {
    // Clean up expired challenges every minute
    setInterval(() => {
      this.cleanupExpiredChallenges();
      this.cleanupOldRateLimits();
    }, 60 * 1000);
  }

  private cleanupExpiredChallenges(): void {
    const now = new Date();
    let cleanedCount = 0;

    for (const [nonce, challenge] of this.challenges.entries()) {
      if (now > new Date(challenge.expiresAt)) {
        this.challenges.delete(nonce);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      console.log(`🧹 [MOCK-CF-WORKERS] Cleaned ${cleanedCount} expired challenges`);
    }
  }

  private cleanupOldRateLimits(): void {
    const now = Date.now();
    const windowStart = now - RATE_LIMIT_WINDOW_MINUTES * 60 * 1000;
    let cleanedCount = 0;

    for (const [key, data] of this.rateLimits.entries()) {
      if (data.windowStart < windowStart) {
        this.rateLimits.delete(key);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      console.log(`🧹 [MOCK-CF-WORKERS] Cleaned ${cleanedCount} old rate limit entries`);
    }
  }

  private cleanup(): void {
    this.registrations.clear();
    this.challenges.clear();
    this.rateLimits.clear();
  }

  /**
   * Get all registrations (for testing)
   */
  getRegistrations(): MockSubdomainRegistration[] {
    return Array.from(this.registrations.values());
  }

  /**
   * Add registration manually (for testing stale scenarios)
   */
  addRegistration(registration: MockSubdomainRegistration): void {
    this.registrations.set(registration.subdomainHash, registration);
  }
}
