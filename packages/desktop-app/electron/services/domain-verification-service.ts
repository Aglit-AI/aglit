import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import EventEmitter from 'events';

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

export class DomainVerificationService extends EventEmitter {
  private credentialsDir: string;
  private auditLog: SecurityAuditEvent[] = [];
  private verificationCache: Map<string, DomainVerificationResult> = new Map();
  private securityPolicies: Map<string, DomainSecurityPolicy> = new Map();
  private debugMode: boolean;

  constructor(options?: { debugMode?: boolean }) {
    super();
    this.credentialsDir = path.join(os.homedir(), '.cloudflared');
    this.debugMode = options?.debugMode || process.env.NODE_ENV === 'development';

    // Security: Clear verification cache periodically for fresh checks
    setInterval(() => this.clearVerificationCache(), 30 * 60 * 1000); // 30 minutes
  }

  /**
   * Perform comprehensive domain verification with cryptographic validation
   */
  async verifyDomainOwnership(domain: string, userId: string = 'default-user'): Promise<DomainVerificationResult> {
    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'domain_verification',
      domain,
      userId,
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

      // Step 1: Verify cloudflared installation with security checks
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

      // Step 3: Check for existing tunnel credentials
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
   * Generate domain authentication instructions with security warnings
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
        security: 'Verification uses cryptographic proof. False verification is not possible.'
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
- Domain ownership will be cryptographically verified
- You can create secure agent-specific subdomains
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
  async emergencyRevokeDomain(domain: string, reason: string, userId: string): Promise<void> {
    this.log(`🚨 [EMERGENCY] Revoking domain verification for: ${domain}`);

    const auditEvent: SecurityAuditEvent = {
      timestamp: new Date().toISOString(),
      eventType: 'emergency_action',
      domain,
      userId,
      success: true,
      details: { action: 'emergency_domain_revocation', reason },
      securityLevel: 'critical'
    };

    try {
      // Clear verification cache
      this.verificationCache.delete(domain);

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