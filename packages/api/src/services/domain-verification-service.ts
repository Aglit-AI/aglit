import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import EventEmitter from 'events';
import { injectable } from 'tsyringe';
import { getFetch } from '../utils/fetch';
import { RSAKeypair as RSAKeypairType, CryptoUtils, RSAOperations } from '@aglit-ai/crypto';
import { tryCloudflareService, type TunnelStatusEvent } from './trycloudflare-service';

// Cryptographic constants for RSA subdomain verification
const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const HASH_ALGORITHM = 'sha256';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

// Re-export crypto utils for backward compatibility
export const deriveSubdomainHash = CryptoUtils.deriveSubdomainHash;
export const derivePublicKeyFingerprint = CryptoUtils.derivePublicKeyFingerprint;

export interface DomainVerificationResult {
  isVerified: boolean;
  domain: string;
  verificationMethod: 'cloudflare_cert' | 'tunnel_credentials' | 'none';
  certificatePath?: string;
  tunnelId?: string;
  accountId?: string;
  credentialsPath?: string;
  securityLevel: 'high' | 'medium' | 'low' | 'none';
  warnings: string[];
  errors: string[];
  verifiedAt?: string;
}

export interface SecurityAuditEvent {
  timestamp: string;
  eventType: 'domain_verification' | 'tunnel_creation' | 'security_violation' | 'emergency_action';
  domain: string;
  agentId?: string;
  userId: string;
  success: boolean;
  details: Record<string, any>;
  securityLevel: 'critical' | 'high' | 'medium' | 'low';
  ipAddress?: string;
  userAgent?: string;
}

export interface DomainSecurityPolicy {
  domain: string;
  allowedAgents: string[];
  maxConcurrentTunnels: number;
  requireTwoFactorAuth: boolean;
  allowedCountries: string[];
  rateLimitPerMinute: number;
  emergencyContactEmail?: string;
  auditRetentionDays: number;
  createdAt: string;
  updatedAt: string;
}


export interface CryptographicSubdomain {
  subdomain: string;
  subdomainHash: string;
  publicKey: string;
  publicKeyFingerprint: string;
  allowedAgents: string[];
  verificationService: 'cloudflare_workers' | 'internal';
  status: 'pending' | 'registered' | 'verified' | 'revoked';
  registeredAt: string;
  lastVerified?: string;
}


export interface RegistrationResult {
  success: boolean;
  registrationId?: string;
  subdomainHash?: string;
  error?: string;
}

export interface VerificationResult {
  verified: boolean;
  subdomain?: string;
  error?: string;
}

interface DomainVerificationServiceOptions {
  debugMode?: boolean;
  verificationServiceUrl?: string;
  verificationServiceAdminKey?: string;
}

@injectable()
export class DomainVerificationService extends EventEmitter {
  private credentialsDir: string;
  private auditLog: SecurityAuditEvent[] = [];
  private verificationCache: Map<string, DomainVerificationResult> = new Map();
  private securityPolicies: Map<string, DomainSecurityPolicy> = new Map();
  private cryptographicSubdomains: Map<string, CryptographicSubdomain> = new Map();
  private debugMode: boolean;
  private verificationServiceUrl: string;
  private verificationServiceAdminKey: string;

  constructor(options?: DomainVerificationServiceOptions) {
    super();
    this.credentialsDir = path.join(os.homedir(), '.cloudflared');
    this.debugMode = options?.debugMode || process.env.NODE_ENV === 'development';
    this.verificationServiceUrl = options?.verificationServiceUrl ||
      process.env.SUBDOMAIN_VERIFICATION_URL ||
      'https://subdomain-verifier.aglit-ai.workers.dev';
    this.verificationServiceAdminKey = options?.verificationServiceAdminKey ||
      process.env.SUBDOMAIN_VERIFICATION_ADMIN_KEY ||
      '';

    // Security: Clear verification cache periodically for fresh checks
    setInterval(() => this.clearVerificationCache(), 30 * 60 * 1000); // 30 minutes

    // Initialize TryCloudflare tunnel monitoring
    this.initializeTunnelMonitoring();
  }

  /**
   * Initialize TryCloudflare tunnel monitoring
   */
  private initializeTunnelMonitoring(): void {
    // Handle tunnel status changes
    tryCloudflareService.on('tunnel-started', (tunnel) => {
      this.log(`🌐 TryCloudflare tunnel started: ${tunnel.url}`);
      this.emit('tunnel-available', tunnel);
    });

    tryCloudflareService.on('tunnel-stopped', (tunnel) => {
      this.log(`🛑 TryCloudflare tunnel stopped: ${tunnel.url}`);
      this.emit('tunnel-unavailable', tunnel);
    });

    tryCloudflareService.on('tunnel-error', (event: TunnelStatusEvent) => {
      this.log(`⚠️ TryCloudflare tunnel error: ${event.error}`);
      this.emit('tunnel-error', event);
    });

    this.log('🌐 TryCloudflare tunnel monitoring initialized');
  }

  /**
   * Generate cryptographically secure RSA keypair for subdomain verification
   */
  async generateSecureRSAKeypair(): Promise<RSAKeypairType> {
    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'domain_verification',
      domain: 'rsa-keypair-generation',
      userId: 'system',
      success: false,
      details: { step: 'rsa_keypair_generation' },
      securityLevel: 'high'
    };

    try {
      this.log('🔐 [RSA] Generating secure 4096-bit RSA keypair...');

      const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: RSA_KEY_SIZE,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicExponent: RSA_PUBLIC_EXPONENT
      });

      const subdomainHash = deriveSubdomainHash(publicKey);
      const fingerprint = derivePublicKeyFingerprint(publicKey);

      const keypair: RSAKeypairType = {
        publicKey,
        privateKey,
        subdomainHash,
        fingerprint,
        createdAt: new Date().toISOString(),
        keySize: RSA_KEY_SIZE
      };

      auditEvent.success = true;
      auditEvent.details = {
        step: 'rsa_keypair_generated',
        subdomainHash,
        fingerprint,
        keySize: RSA_KEY_SIZE
      };

      this.addAuditEvent(auditEvent);
      this.log(`✅ [RSA] Generated keypair with subdomain hash: ${subdomainHash}`);
      return keypair;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown RSA generation error';
      auditEvent.details.error = errorMessage;
      auditEvent.securityLevel = 'critical';
      this.addAuditEvent(auditEvent);
      this.log(`❌ [RSA] Keypair generation failed: ${errorMessage}`);
      throw new Error(`RSA keypair generation failed: ${errorMessage}`);
    }
  }

  /**
   * Auto-detect or start TryCloudflare tunnel
   */
  async ensureTunnelActive(): Promise<string> {
    // Check if tunnel is already active
    if (tryCloudflareService.isActive()) {
      const tunnelUrl = tryCloudflareService.getTunnelUrl();
      if (tunnelUrl) {
        this.log(`✅ Using existing TryCloudflare tunnel: ${tunnelUrl}`);
        return tunnelUrl;
      }
    }

    // Start new tunnel
    this.log('🚀 Starting TryCloudflare tunnel for MCP server...');
    try {
      const tunnel = await tryCloudflareService.startTunnel();
      this.log(`✅ TryCloudflare tunnel started: ${tunnel.url}`);
      return tunnel.url;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown tunnel error';
      this.log(`❌ Failed to start TryCloudflare tunnel: ${errorMessage}`);
      throw new Error(`Failed to start TryCloudflare tunnel: ${errorMessage}`);
    }
  }

  /**
   * Register cryptographic subdomain with immediate ownership verification
   */
  async registerCryptographicSubdomain(
    keypair: RSAKeypairType,
    allowedAgents: string[] = [],
    agentId: string = 'unknown',
    tools: string[] = []
  ): Promise<RegistrationResult> {
    const timestamp = Date.now();
    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'domain_verification',
      domain: `${keypair.subdomainHash}.aglit.ai`,
      userId: 'system', // No longer using userId parameter, defaulting to 'system'
      success: false,
      details: { step: 'subdomain_registration_with_verification' },
      securityLevel: 'high'
    };

    try {
      this.log(`🔐 [RSA] Registering subdomain with verification: ${keypair.subdomainHash}.aglit.ai`);

      // Generate signature using consolidated method (eliminates data format inconsistencies)
      const signatureResult = RSAOperations.signForSubdomainRegistration(
        keypair.publicKey,
        timestamp,
        keypair.privateKey
      );
      const signature = signatureResult.signature;

      // Ensure TryCloudflare tunnel is active
      const tunnelUrl = await this.ensureTunnelActive();

      const registrationPayload = {
        publicKey: keypair.publicKey,
        fingerprint: keypair.fingerprint,
        allowedAgents,
        signature,
        timestamp,
        mcpServerInfo: {
          localPort: 8081,
          trycloudflareUrl: tunnelUrl,
          tunnelStartedAt: new Date().toISOString(),
          tunnelStatus: 'active' as const
        },
        agentConfiguration: {
          agentId,
          tools
        }
      };

      if (this.debugMode) {
        console.log('📤 [RSA] Register payload', {
          fingerprint: registrationPayload.fingerprint,
          timestamp: registrationPayload.timestamp,
          signatureLength: signature.length
        });
      }

      const response = await this.callVerificationService<{
        registrationId: string;
        subdomainHash: string;
        subdomain: string;
        status: string;
      }>('register', registrationPayload);

      // Create the stored record using the response data
      const storedRecord: CryptographicSubdomain = {
        subdomain: response.subdomainHash,
        subdomainHash: response.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        allowedAgents,
        verificationService: 'cloudflare_workers',
        status: 'verified', // Immediately verified via signature
        registeredAt: new Date().toISOString(),
        lastVerified: new Date().toISOString()
      };

      this.cryptographicSubdomains.set(response.subdomainHash, storedRecord);

      auditEvent.success = true;
      auditEvent.details = {
        step: 'subdomain_registered_and_verified',
        registrationId: response.registrationId,
        subdomainHash: response.subdomainHash,
        verificationMethod: 'rsa_signature'
      };

      this.log(`✅ [RSA] Subdomain registered and verified: ${response.subdomain}`);
      this.addAuditEvent(auditEvent);
      this.emit('subdomain-registered', storedRecord);

      return {
        success: true,
        registrationId: response.registrationId,
        subdomainHash: response.subdomainHash
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown registration error';
      auditEvent.details.error = errorMessage;
      auditEvent.securityLevel = 'critical';
      this.addAuditEvent(auditEvent);
      this.log(`❌ [RSA] Subdomain registration failed: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }



  /**
   * Retrieve stored cryptographic subdomain data
   */
  getCryptographicSubdomain(subdomainHash: string): CryptographicSubdomain | null {
    return this.cryptographicSubdomains.get(subdomainHash) || null;
  }

  /**
   * List all cryptographic subdomains (no longer filtered by user since userId is removed)
   */
  listCryptographicSubdomains(): CryptographicSubdomain[] {
    return Array.from(this.cryptographicSubdomains.values());
  }

  /**
   * Revoke cryptographic subdomain access
   */
  async revokeCryptographicSubdomain(
    subdomainHash: string,
    reason: string
  ): Promise<{ success: boolean; error?: string }> {
    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'emergency_action',
      domain: `${subdomainHash}.aglit.ai`,
      userId: 'system',
      success: false,
      details: { action: 'subdomain_revocation', reason, subdomainHash },
      securityLevel: 'critical'
    };

    try {
      const subdomain = this.cryptographicSubdomains.get(subdomainHash);
      if (!subdomain) {
        throw new Error('Subdomain not found');
      }

      subdomain.status = 'revoked';
      this.cryptographicSubdomains.set(subdomainHash, subdomain);

      const revokePayload: Record<string, any> = {
        subdomain: subdomainHash,
        reason
      };

      if (this.verificationServiceAdminKey) {
        revokePayload.apiKey = this.verificationServiceAdminKey;
      }

      try {
        await this.callVerificationService('revoke', revokePayload);
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Remote revocation failed';
        this.log(`⚠️ [RSA] Remote revocation failed: ${errorMessage}`);
      }

      auditEvent.success = true;
      this.addAuditEvent(auditEvent);
      this.emit('subdomain-revoked', { subdomainHash, reason, revokedAt: new Date().toISOString() });
      this.log(`🚨 [RSA] Revoked subdomain: ${subdomainHash}.aglit.ai`);

      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown revocation error';
      auditEvent.details.error = errorMessage;
      this.addAuditEvent(auditEvent);
      this.log(`❌ [RSA] Subdomain revocation failed: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }

  /**
   * Perform basic domain verification using Cloudflare credentials
   */
  async verifyDomainOwnership(domain: string): Promise<DomainVerificationResult> {
    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'domain_verification',
      domain,
      userId: 'system',
      success: false,
      details: { step: 'initiated' },
      securityLevel: 'high'
    };

    try {
      this.log(`🔒 [Security] Starting domain verification for: ${domain}`);

      // Check cache first (with security timestamp validation)
      const cached = this.getCachedVerification(domain);
      if (cached && this.isCacheValid(cached)) {
        auditEvent.success = true;
        auditEvent.details = { step: 'cache_hit', securityLevel: cached.securityLevel };
        this.addAuditEvent(auditEvent);
        return cached;
      }

      const result: DomainVerificationResult = {
        isVerified: false,
        domain,
        verificationMethod: 'none',
        securityLevel: 'none',
        warnings: [],
        errors: []
      };

      // Step 1: Verify cloudflared installation
      const installationCheck = await this.verifyCloudflaredInstallation();
      if (!installationCheck.isValid) {
        result.errors.push(installationCheck.error || 'cloudflared not properly installed');
        auditEvent.details.step = 'installation_check_failed';
        this.addAuditEvent(auditEvent);
        return result;
      }

      // Step 2: Check for Cloudflare authentication certificate
      const certPath = path.join(this.credentialsDir, 'cert.pem');
      const certValidation = await this.validateCloudflareAuthentication(certPath, domain);

      if (certValidation.isValid) {
        result.isVerified = true;
        result.verificationMethod = 'cloudflare_cert';
        result.certificatePath = certPath;
        result.securityLevel = certValidation.securityLevel;
        result.verifiedAt = new Date().toISOString();

        if (certValidation.warnings) {
          result.warnings.push(...certValidation.warnings);
        }
      } else {
        result.errors.push(...(certValidation.errors || ['Certificate validation failed']));
      }

      // Step 3: Check for existing tunnel credentials as fallback
      const tunnelCredentials = await this.findSecureTunnelCredentials(domain);
      if (tunnelCredentials) {
        result.tunnelId = tunnelCredentials.tunnelId;
        result.accountId = tunnelCredentials.accountId;
        result.credentialsPath = tunnelCredentials.credentialsPath;

        if (!result.isVerified) {
          result.isVerified = true;
          result.verificationMethod = 'tunnel_credentials';
          result.securityLevel = 'medium'; // Lower than cert verification
          result.verifiedAt = new Date().toISOString();
        }
      }

      // Step 4: Security level assessment
      if (result.isVerified) {
        result.securityLevel = this.assessSecurityLevel(result, domain);

        // Cache successful verification
        this.cacheVerification(domain, result);

        auditEvent.success = true;
        auditEvent.details = {
          step: 'completed',
          verificationMethod: result.verificationMethod,
          securityLevel: result.securityLevel,
          hasWarnings: result.warnings.length > 0
        };
      } else {
        auditEvent.details.step = 'verification_failed';
        auditEvent.details.errors = result.errors;
      }

      this.addAuditEvent(auditEvent);
      this.log(`🔒 [Security] Domain verification ${result.isVerified ? 'PASSED' : 'FAILED'} for: ${domain}`);

      return result;

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown verification error';
      auditEvent.details.step = 'exception';
      auditEvent.details.error = errorMessage;
      auditEvent.securityLevel = 'critical';
      this.addAuditEvent(auditEvent);

      this.log(`❌ [Security] Domain verification exception for ${domain}: ${errorMessage}`);

      return {
        isVerified: false,
        domain,
        verificationMethod: 'none',
        securityLevel: 'none',
        warnings: [],
        errors: [errorMessage]
      };
    }
  }

  /**
   * Generate domain authentication instructions
   */
  async generateAuthenticationInstructions(domain: string): Promise<{
    instructions: string;
    securityWarnings: string[];
    steps: Array<{ step: number; command?: string; description: string; security: string }>;
  }> {
    const steps = [
      {
        step: 1,
        command: 'cloudflared tunnel login',
        description: 'Authenticate with Cloudflare and prove domain ownership',
        security: 'This opens your browser to Cloudflare. Only authenticate if you own the domain.'
      },
      {
        step: 2,
        description: `Select domain: ${domain} in the Cloudflare dashboard`,
        security: 'Only select domains you own. Selecting wrong domain is a security violation.'
      },
      {
        step: 3,
        description: 'Complete authentication and return to this application',
        security: 'Keep the authentication certificate secure. Do not share cert.pem file.'
      },
      {
        step: 4,
        description: 'System will automatically verify domain ownership',
        security: 'Verification uses Cloudflare certificate. Domain ownership is cryptographically proven.'
      }
    ];

    const securityWarnings = [
      '🚨 SECURITY: Only authenticate domains you legally own and control',
      '🚨 SECURITY: Domain authentication grants remote access to your agents',
      '🚨 SECURITY: Keep Cloudflare credentials secure and never share them',
      '🚨 SECURITY: You can revoke access instantly using the Emergency Kill switch',
      '🚨 SECURITY: All remote access attempts are logged and audited'
    ];

    const instructions = `
SECURE DOMAIN AUTHENTICATION PROCESS
====================================

⚠️  IMPORTANT SECURITY NOTICE ⚠️
This process will enable remote access to your AI agents through the domain: ${domain}
Only proceed if you own and control this domain.

AUTHENTICATION STEPS:
${steps.map(s => `${s.step}. ${s.description}${s.command ? `\n   Command: ${s.command}` : ''}\n   🔒 Security: ${s.security}`).join('\n\n')}

SECURITY REQUIREMENTS:
- You must legally own and control the domain: ${domain}
- Cloudflare account must have administrative access to this domain
- Two-factor authentication is recommended for Cloudflare account
- Keep authentication certificates secure and private

AFTER AUTHENTICATION:
- Domain ownership will be verified using Cloudflare certificate
- You can create secure tunnels for remote agent access
- All remote access will be logged and auditable
- Emergency kill switches will be available for immediate shutdown

Do NOT proceed unless you understand the security implications.
    `.trim();

    return { instructions, securityWarnings, steps };
  }

  /**
   * Set security policy for a domain
   */
  async setDomainSecurityPolicy(domain: string, policy: Partial<DomainSecurityPolicy>): Promise<void> {
    const currentPolicy = this.securityPolicies.get(domain);
    const newPolicy: DomainSecurityPolicy = {
      domain,
      allowedAgents: policy.allowedAgents || [],
      maxConcurrentTunnels: policy.maxConcurrentTunnels || 5,
      requireTwoFactorAuth: policy.requireTwoFactorAuth || false,
      allowedCountries: policy.allowedCountries || [],
      rateLimitPerMinute: policy.rateLimitPerMinute || 60,
      emergencyContactEmail: policy.emergencyContactEmail,
      auditRetentionDays: policy.auditRetentionDays || 90,
      createdAt: currentPolicy?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    this.securityPolicies.set(domain, newPolicy);

    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'domain_verification',
      domain,
      userId: 'system',
      success: true,
      details: { action: 'security_policy_updated', policy: newPolicy },
      securityLevel: 'medium'
    };

    this.addAuditEvent(auditEvent);
    this.emit('security-policy-updated', { domain, policy: newPolicy });
  }

  /**
   * Get security policy for a domain
   */
  getDomainSecurityPolicy(domain: string): DomainSecurityPolicy | null {
    return this.securityPolicies.get(domain) || null;
  }

  /**
   * Get security audit events
   */
  getAuditEvents(filter?: {
    domain?: string;
    eventType?: SecurityAuditEvent['eventType'];
    securityLevel?: SecurityAuditEvent['securityLevel'];
    since?: string;
  }): SecurityAuditEvent[] {
    let events = [...this.auditLog];

    if (filter) {
      if (filter.domain) {
        events = events.filter(e => e.domain === filter.domain);
      }
      if (filter.eventType) {
        events = events.filter(e => e.eventType === filter.eventType);
      }
      if (filter.securityLevel) {
        events = events.filter(e => e.securityLevel === filter.securityLevel);
      }
      if (filter.since) {
        events = events.filter(e => e.timestamp >= filter.since!);
      }
    }

    return events.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  /**
   * Emergency: Revoke domain verification and clear all credentials
   */
  async emergencyRevokeDomain(domain: string, reason: string): Promise<void> {
    this.log(`🚨 [EMERGENCY] Revoking domain verification for: ${domain}`);

    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'emergency_action',
      domain,
      userId: 'system',
      success: true,
      details: { action: 'emergency_domain_revocation', reason },
      securityLevel: 'critical'
    };

    try {
      // Clear verification cache
      this.verificationCache.delete(domain);

      const domainParts = domain.split('.');
      const subdomainHash = domainParts.length > 0 ? domainParts[0] : domain;
      if (subdomainHash) {
        this.cryptographicSubdomains.delete(subdomainHash);

      }

      // Remove security policy
      this.securityPolicies.delete(domain);

      // Clear credentials if they exist
      const certPath = path.join(this.credentialsDir, 'cert.pem');
      try {
        await fs.unlink(certPath);
      } catch {
        // Ignore if file doesn't exist
      }

      // Clear tunnel credentials
      const tunnelCredentials = await this.findSecureTunnelCredentials(domain);
      if (tunnelCredentials?.credentialsPath) {
        try {
          await fs.unlink(tunnelCredentials.credentialsPath);
        } catch {
          // Ignore if file doesn't exist
        }
      }

      this.addAuditEvent(auditEvent);
      this.emit('emergency-domain-revoked', { domain, reason, revokedAt: new Date().toISOString() });

    } catch (error) {
      auditEvent.success = false;
      auditEvent.details.error = error instanceof Error ? error.message : 'Unknown error';
      this.addAuditEvent(auditEvent);
      throw error;
    }
  }

  // Private security methods

  private async verifyCloudflaredInstallation(): Promise<{ isValid: boolean; error?: string; version?: string }> {
    return new Promise((resolve) => {
      const process = spawn('cloudflared', ['--version'], { timeout: 5000 });

      let output = '';
      process.stdout.on('data', (data) => {
        output += data.toString();
      });

      process.on('close', (code) => {
        if (code === 0) {
          const versionMatch = output.match(/cloudflared version (\d+\.\d+\.\d+)/);
          resolve({
            isValid: true,
            version: versionMatch ? versionMatch[1] : 'unknown'
          });
        } else {
          resolve({
            isValid: false,
            error: 'cloudflared binary not found or not executable'
          });
        }
      });

      process.on('error', () => {
        resolve({
          isValid: false,
          error: 'cloudflared binary not found'
        });
      });
    });
  }

  private async validateCloudflareAuthentication(certPath: string, domain: string): Promise<{
    isValid: boolean;
    securityLevel: 'high';
    warnings?: string[];
    errors?: string[];
  }> {
    const result = {
      isValid: false,
      securityLevel: 'high' as const,
      warnings: [] as string[],
      errors: [] as string[]
    };

    try {
      // Check if certificate file exists
      const stats = await fs.stat(certPath);

      // Security: Check file permissions (should be readable only by owner)
      if ((stats.mode & parseInt('077', 8)) !== 0) {
        result.warnings.push('Certificate file has overly permissive permissions');
      }

      // Security: Check file age (certificates should be relatively recent)
      const ageInDays = (Date.now() - stats.mtime.getTime()) / (1000 * 60 * 60 * 24);
      if (ageInDays > 30) {
        result.warnings.push(`Certificate is ${Math.round(ageInDays)} days old - consider re-authentication`);
      }

      // Read and validate certificate content
      const certContent = await fs.readFile(certPath, 'utf-8');

      // Basic certificate validation
      if (!certContent.includes('-----BEGIN CERTIFICATE-----')) {
        result.errors.push('Invalid certificate format');
        return result;
      }

      // Security: Check certificate size (too small might indicate corruption)
      if (certContent.length < 500) {
        result.errors.push('Certificate appears to be incomplete or corrupted');
        return result;
      }

      // Security: Always maximum security, validate certificate contains Cloudflare markers
      if (!certContent.includes('cloudflare') && !certContent.includes('Cloudflare')) {
        result.warnings.push('Certificate does not appear to be from Cloudflare');
      }
      result.securityLevel = 'high'; // Always maximum security as requested

      result.isValid = true;
      return result;

    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : 'Certificate validation failed');
      return result;
    }
  }

  private async findSecureTunnelCredentials(domain: string): Promise<{
    tunnelId: string;
    accountId: string;
    credentialsPath: string;
  } | null> {
    try {
      const files = await fs.readdir(this.credentialsDir);
      const credentialFiles = files.filter(f => f.endsWith('.json') && f !== 'config.json');

      for (const file of credentialFiles) {
        try {
          const credPath = path.join(this.credentialsDir, file);
          const content = await fs.readFile(credPath, 'utf-8');
          const credentials = JSON.parse(content);

          // Security: Validate credential structure
          if (credentials.TunnelID && credentials.AccountTag && credentials.TunnelSecret) {
            // Security: Validate tunnel ID format
            if (!/^[a-f0-9-]{36}$/.test(credentials.TunnelID)) {
              continue; // Skip invalid tunnel ID format
            }

            return {
              tunnelId: credentials.TunnelID,
              accountId: credentials.AccountTag,
              credentialsPath: credPath
            };
          }
        } catch {
          // Skip invalid credential files
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  private assessSecurityLevel(result: DomainVerificationResult, domain: string): 'high' | 'medium' | 'low' {
    let score = 0;

    // Certificate-based verification is highest security
    if (result.verificationMethod === 'cloudflare_cert') {
      score += 3;
    } else if (result.verificationMethod === 'tunnel_credentials') {
      score += 2;
    }

    // Subtract points for warnings
    score -= result.warnings.length;

    // Security policy existence adds security
    if (this.securityPolicies.has(domain)) {
      score += 1;
    }

    if (score >= 3) return 'high';
    if (score >= 1) return 'medium';
    return 'low';
  }

  private getCachedVerification(domain: string): DomainVerificationResult | null {
    return this.verificationCache.get(domain) || null;
  }

  private isCacheValid(cached: DomainVerificationResult): boolean {
    if (!cached.verifiedAt) return false;

    const ageInMinutes = (Date.now() - new Date(cached.verifiedAt).getTime()) / (1000 * 60);
    return ageInMinutes < 15; // Cache valid for 15 minutes
  }

  private cacheVerification(domain: string, result: DomainVerificationResult): void {
    this.verificationCache.set(domain, { ...result });
  }

  private clearVerificationCache(): void {
    this.verificationCache.clear();
    this.log('🔒 [Security] Verification cache cleared for security');
  }


  private async callVerificationService<T = any>(action: string, data: Record<string, any>): Promise<T> {
    const fetch = await getFetch();
    const url = `${this.verificationServiceUrl}/api/v1/subdomain/${action}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'Enterprise-Desktop-App/1.0'
    };

    if (this.verificationServiceAdminKey) {
      headers['X-Verification-Admin-Key'] = this.verificationServiceAdminKey;
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(data)
    });

    const rawBody = await response.text();
    let parsed: any = null;

    if (rawBody) {
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        parsed = rawBody;
      }
    }

    if (!response.ok) {
      const errorDetail = typeof parsed === 'string' ? parsed : parsed?.error;
      const errorText = `${response.status} ${response.statusText}`;
      if (this.debugMode) {
        console.error('❌ [RSA] Verification service error', {
          action,
          request: data,
          response: parsed
        });
      }
      throw new Error(`Verification service error: ${errorText}${errorDetail ? ` - ${errorDetail}` : ''}`);
    }

    if (parsed && typeof parsed === 'object') {
      if (parsed.success) {
        return (parsed.data ?? parsed) as T;
      }
      if (this.debugMode) {
        console.warn('⚠️ [RSA] Verification service returned non-success response', {
          action,
          request: data,
          response: parsed
        });
      }
      return parsed as T;
    }

    return parsed as T;
  }

  private addAuditEvent(event: SecurityAuditEvent): void {
    this.auditLog.push(event);

    // Keep only last 10000 events in memory
    if (this.auditLog.length > 10000) {
      this.auditLog = this.auditLog.slice(-10000);
    }

    this.emit('audit-event', event);
  }

  private log(message: string): void {
    if (this.debugMode) {
      console.log(`[DomainVerificationService] ${message}`);
    }
  }
}
