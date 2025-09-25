import { injectable, inject } from 'tsyringe';
import { StorageInterface } from '../core/storage-interface';
import { getFetch } from '../../utils/fetch';

/**
 * Subdomain Registration Data
 */
export interface SubdomainRegistration {
  subdomain: string;
  subdomainHash: string;
  publicKey: string;
  publicKeyFingerprint: string;
  userId: string;
  registeredAt: string;
  allowedAgents: string[];
  managementService: 'cloudflare_workers';
  status: 'pending' | 'verified' | 'active' | 'revoked';
}

/**
 * RSA Proof for verification
 */
export interface RSAProof {
  publicKey: string;
  signature: string;
  nonce: string;
}

/**
 * Tunnel Request for Cloudflare
 */
export interface TunnelRequest {
  subdomain: string;
  agentId: string;
  domain: string;
  targetPort: number;
  rsaProof: RSAProof;
  tunnelName: string;
}

/**
 * Subdomain Verification Service
 *
 * Handles RSA cryptographic verification for subdomain creation
 * and manages subdomain registrations using the configured storage backend
 */
@injectable()
export class SubdomainManagementService {
  private fetch = getFetch();

  constructor(
    @inject('StorageInterface') private storage: StorageInterface
  ) {}

  /**
   * Register a new subdomain
   */
  async registerSubdomain(registration: SubdomainRegistration): Promise<void> {
    try {
      await this.storage.put(
        'subdomain-registry',
        `subdomain:${registration.subdomain}`,
        registration
      );

      console.log(`🔐 [SubdomainManagementService] Registered subdomain: ${registration.subdomain}`);
    } catch (error) {
      console.error(`🔐 [SubdomainManagementService] Failed to register subdomain: ${registration.subdomain}`, error);
      throw error;
    }
  }

  /**
   * Get subdomain registration
   */
  async getSubdomainRegistration(subdomain: string): Promise<SubdomainRegistration | null> {
    try {
      return await this.storage.get<SubdomainRegistration>(
        'subdomain-registry',
        `subdomain:${subdomain}`
      );
    } catch (error) {
      console.error(`🔐 [SubdomainManagementService] Failed to get subdomain: ${subdomain}`, error);
      return null;
    }
  }

  /**
   * Update subdomain status
   */
  async updateSubdomainStatus(
    subdomain: string,
    status: SubdomainRegistration['status']
  ): Promise<void> {
    try {
      const registration = await this.getSubdomainRegistration(subdomain);
      if (!registration) {
        throw new Error(`Subdomain not found: ${subdomain}`);
      }

      registration.status = status;
      await this.storage.put(
        'subdomain-registry',
        `subdomain:${subdomain}`,
        registration
      );

      console.log(`🔐 [SubdomainManagementService] Updated subdomain ${subdomain} status to: ${status}`);
    } catch (error) {
      console.error(`🔐 [SubdomainManagementService] Failed to update subdomain status: ${subdomain}`, error);
      throw error;
    }
  }

  /**
   * Revoke a subdomain
   */
  async revokeSubdomain(subdomain: string, reason: string): Promise<void> {
    try {
      await this.updateSubdomainStatus(subdomain, 'revoked');
      console.log(`🔐 [SubdomainManagementService] Revoked subdomain: ${subdomain}, reason: ${reason}`);
    } catch (error) {
      console.error(`🔐 [SubdomainManagementService] Failed to revoke subdomain: ${subdomain}`, error);
      throw error;
    }
  }

  /**
   * Verify RSA signature using Web Crypto API
   */
  async verifyRSASignature(rsaProof: RSAProof, publicKeyPem: string): Promise<boolean> {
    try {
      // Import the public key
      const publicKey = await crypto.subtle.importKey(
        'spki',
        this.pemToArrayBuffer(publicKeyPem),
        {
          name: 'RSA-PSS',
          hash: 'SHA-256',
        },
        false,
        ['verify']
      );

      // Verify signature
      const signature = this.hexToArrayBuffer(rsaProof.signature);
      const data = new TextEncoder().encode(rsaProof.nonce);

      const isValid = await crypto.subtle.verify(
        {
          name: 'RSA-PSS',
          saltLength: 32, // SHA-256 digest length
        },
        publicKey,
        signature,
        data
      );

      return isValid;
    } catch (error) {
      console.error('🔐 [SubdomainManagementService] RSA signature verification error:', error);
      return false;
    }
  }

  /**
   * List all subdomain registrations (if storage backend supports it)
   */
  async listSubdomains(): Promise<string[]> {
    try {
      if (this.storage.list) {
        const keys = await this.storage.list('subdomain-registry', 'subdomain:');
        return keys.map(key => key.replace('subdomain:', ''));
      } else {
        console.warn('🔐 [SubdomainManagementService] Storage backend does not support listing');
        return [];
      }
    } catch (error) {
      console.error('🔐 [SubdomainManagementService] Failed to list subdomains:', error);
      return [];
    }
  }

  /**
   * Health check for the verification service
   */
  async health(): Promise<boolean> {
    try {
      return await this.storage.health();
    } catch (error) {
      console.error('🔐 [SubdomainManagementService] Health check failed:', error);
      return false;
    }
  }

  // ===============================
  // UTILITY METHODS
  // ===============================

  /**
   * Convert PEM string to ArrayBuffer
   */
  private pemToArrayBuffer(pem: string): ArrayBuffer {
    const base64 = pem
      .replace('-----BEGIN PUBLIC KEY-----', '')
      .replace('-----END PUBLIC KEY-----', '')
      .replace(/\s/g, '');

    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }

  /**
   * Convert hex string to ArrayBuffer
   */
  private hexToArrayBuffer(hex: string): ArrayBuffer {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
    }
    return bytes.buffer;
  }
}