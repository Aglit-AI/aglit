import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
// Dynamic import for node-fetch (ES module)
async function getFetch() {
  const fetch = (await import('node-fetch')).default;
  return fetch;
}

export interface DomainVerificationResult {
  isVerified: boolean;
  domain: string;
  tunnelId?: string;
  accountId?: string;
  credentialsPath?: string;
  error?: string;
}

export interface DNSRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied?: boolean;
}

export interface DNSPropagationStatus {
  subdomain: string;
  domain: string;
  expectedValue: string;
  actualValue?: string;
  isResolved: boolean;
  propagationStatus: 'pending' | 'partial' | 'complete' | 'error';
  checkedServers: string[];
  errors?: string[];
}

export interface CloudflareConfig {
  apiToken?: string;
  accountId?: string;
  zoneId?: string;
  domain: string;
}

export class CloudflareDomainManager {
  private domain: string = '';
  private apiToken: string = '';
  private accountId: string = '';
  private zoneId: string = '';
  private credentialsDir: string;

  constructor(config?: CloudflareConfig) {
    this.credentialsDir = path.join(os.homedir(), '.cloudflared');

    if (config) {
      this.domain = config.domain;
      this.apiToken = config.apiToken || process.env.CLOUDFLARE_API_TOKEN || '';
      this.accountId = config.accountId || process.env.CLOUDFLARE_ACCOUNT_ID || '';
      this.zoneId = config.zoneId || process.env.CLOUDFLARE_ZONE_ID || '';
    }
  }

  /**
   * Verify domain ownership by checking for valid Cloudflare credentials
   * and tunnel configuration
   */
  async verifyDomainOwnership(domain: string): Promise<DomainVerificationResult> {
    try {
      this.domain = domain;

      // Check if cloudflared is installed
      const isInstalled = await this.verifyCloudflaredInstallation();
      if (!isInstalled) {
        return {
          isVerified: false,
          domain,
          error: 'cloudflared binary not found. Please install cloudflared first.'
        };
      }

      // Check for authentication certificate (domain ownership proof)
      const certPath = path.join(this.credentialsDir, 'cert.pem');
      const hasCert = await this.fileExists(certPath);

      if (!hasCert) {
        return {
          isVerified: false,
          domain,
          error: 'Domain not authenticated. Please run: cloudflared tunnel login'
        };
      }

      // Validate certificate is for the correct domain
      const certValidation = await this.validateCertificate(certPath, domain);
      if (!certValidation.isValid) {
        return {
          isVerified: false,
          domain,
          error: `Certificate not valid for domain ${domain}: ${certValidation.error}`
        };
      }

      // Check for existing tunnel credentials
      const tunnelCredentials = await this.findTunnelCredentials();

      return {
        isVerified: true,
        domain,
        tunnelId: tunnelCredentials?.tunnelId,
        accountId: tunnelCredentials?.accountId,
        credentialsPath: tunnelCredentials?.credentialsPath
      };

    } catch (error) {
      return {
        isVerified: false,
        domain,
        error: error instanceof Error ? error.message : 'Unknown verification error'
      };
    }
  }

  /**
   * Guide user through domain authentication process
   */
  async initiateDomainAuthentication(): Promise<{ success: boolean; instructions: string; error?: string }> {
    try {
      // Check if cloudflared is installed
      const isInstalled = await this.verifyCloudflaredInstallation();
      if (!isInstalled) {
        return {
          success: false,
          instructions: '',
          error: 'cloudflared not installed'
        };
      }

      const instructions = `
Domain Authentication Required
=============================

To enable secure tunneling, you need to authenticate your domain with Cloudflare.

Steps:
1. Run the following command in your terminal:
   cloudflared tunnel login

2. This will open your browser to authenticate with Cloudflare
3. Select the domain: ${this.domain}
4. Complete the authentication process
5. Return to this application to continue setup

After authentication, you'll be able to create secure subdomains for remote access.
      `.trim();

      return {
        success: true,
        instructions
      };

    } catch (error) {
      return {
        success: false,
        instructions: '',
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Create DNS record for subdomain using Cloudflare API
   */
  async createDNSRecord(subdomain: string, tunnelId: string): Promise<{ success: boolean; recordId?: string; error?: string }> {
    if (!this.apiToken || !this.zoneId) {
      return {
        success: false,
        error: 'Cloudflare API credentials not configured. Manual DNS setup required.'
      };
    }

    try {
      const fetch = await getFetch();
      const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${this.zoneId}/dns_records`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          type: 'CNAME',
          name: subdomain,
          content: `${tunnelId}.cfargotunnel.com`,
          ttl: 1, // Auto TTL
          proxied: false
        })
      });

      const result = await response.json() as any;

      if (result.success) {
        return {
          success: true,
          recordId: result.result.id
        };
      } else {
        return {
          success: false,
          error: result.errors?.[0]?.message || 'Failed to create DNS record'
        };
      }

    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'API request failed'
      };
    }
  }

  /**
   * Check DNS propagation status for a subdomain
   */
  async checkDNSPropagation(subdomain: string, expectedValue: string): Promise<DNSPropagationStatus> {
    const fullDomain = `${subdomain}.${this.domain}`;
    const dnsServers = [
      '8.8.8.8',      // Google
      '1.1.1.1',      // Cloudflare
      '208.67.222.222', // OpenDNS
      '9.9.9.9'       // Quad9
    ];

    const results: { server: string; value?: string; error?: string }[] = [];

    for (const server of dnsServers) {
      try {
        const result = await this.queryDNS(fullDomain, 'CNAME', server);
        results.push({ server, value: result });
      } catch (error) {
        results.push({
          server,
          error: error instanceof Error ? error.message : 'Query failed'
        });
      }
    }

    // Analyze results
    const resolvedValues = results.filter(r => r.value).map(r => r.value);
    const uniqueValues = [...new Set(resolvedValues)];
    const correctResolutions = resolvedValues.filter(v => v === expectedValue).length;
    const totalServers = dnsServers.length;

    let propagationStatus: 'pending' | 'partial' | 'complete' | 'error';

    if (correctResolutions === 0) {
      propagationStatus = uniqueValues.length === 0 ? 'pending' : 'error';
    } else if (correctResolutions === totalServers) {
      propagationStatus = 'complete';
    } else {
      propagationStatus = 'partial';
    }

    return {
      subdomain,
      domain: this.domain,
      expectedValue,
      actualValue: uniqueValues[0],
      isResolved: correctResolutions > 0,
      propagationStatus,
      checkedServers: dnsServers,
      errors: results.filter(r => r.error).map(r => `${r.server}: ${r.error}`)
    };
  }

  /**
   * Generate DNS setup instructions for different providers
   */
  generateDNSInstructions(subdomain: string, tunnelId: string, provider: 'godaddy' | 'namecheap' | 'cloudflare' | 'generic' = 'generic'): string {
    const cname = `${tunnelId}.cfargotunnel.com`;

    const instructions = {
      godaddy: `
GoDaddy DNS Setup Instructions
==============================

1. Log into your GoDaddy account
2. Go to "My Products" > "DNS" for domain: ${this.domain}
3. Click "Add" to create a new record
4. Set the following values:
   - Type: CNAME
   - Name: ${subdomain}
   - Value: ${cname}
   - TTL: 600 (10 minutes)
5. Click "Save"

Note: DNS changes may take up to 48 hours to fully propagate, but typically work within 10-15 minutes.
      `,

      namecheap: `
Namecheap DNS Setup Instructions
================================

1. Log into your Namecheap account
2. Go to "Domain List" and click "Manage" for ${this.domain}
3. Go to the "Advanced DNS" tab
4. Click "Add New Record"
5. Set the following values:
   - Type: CNAME Record
   - Host: ${subdomain}
   - Value: ${cname}
   - TTL: Automatic
6. Click the green checkmark to save

DNS propagation typically takes 5-30 minutes with Namecheap.
      `,

      cloudflare: `
Cloudflare DNS Setup Instructions
=================================

1. Log into your Cloudflare dashboard
2. Select domain: ${this.domain}
3. Go to "DNS" > "Records"
4. Click "Add record"
5. Set the following values:
   - Type: CNAME
   - Name: ${subdomain}
   - Target: ${cname}
   - Proxy status: DNS only (gray cloud)
   - TTL: Auto
6. Click "Save"

Cloudflare DNS changes are usually active within 2-5 minutes.
      `,

      generic: `
DNS Setup Instructions (Generic)
================================

Create a CNAME record with your DNS provider:

Record Type: CNAME
Name/Host: ${subdomain}
Value/Target: ${cname}
TTL: 600 seconds (or minimum allowed)

Full record: ${subdomain}.${this.domain} → ${cname}

Note: DNS propagation times vary by provider, typically 10 minutes to 48 hours.
      `
    };

    return instructions[provider].trim();
  }

  // Private helper methods

  private async verifyCloudflaredInstallation(): Promise<boolean> {
    return new Promise((resolve) => {
      const process = spawn('cloudflared', ['--version']);
      process.on('close', (code) => resolve(code === 0));
      process.on('error', () => resolve(false));
    });
  }

  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  private async validateCertificate(certPath: string, domain: string): Promise<{ isValid: boolean; error?: string }> {
    // TODO: Implement proper certificate validation
    // For now, just check if file exists and has content
    try {
      const certContent = await fs.readFile(certPath, 'utf-8');

      // Basic validation - check if certificate contains domain reference
      if (certContent.includes('cloudflare') && certContent.length > 100) {
        return { isValid: true };
      }

      return {
        isValid: false,
        error: 'Certificate file appears invalid or empty'
      };
    } catch (error) {
      return {
        isValid: false,
        error: error instanceof Error ? error.message : 'Failed to read certificate'
      };
    }
  }

  private async findTunnelCredentials(): Promise<{ tunnelId: string; accountId: string; credentialsPath: string } | null> {
    try {
      // Look for credential files in .cloudflared directory
      const files = await fs.readdir(this.credentialsDir);
      const credentialFiles = files.filter(f => f.endsWith('.json') && f !== 'config.json');

      for (const file of credentialFiles) {
        try {
          const credPath = path.join(this.credentialsDir, file);
          const content = await fs.readFile(credPath, 'utf-8');
          const credentials = JSON.parse(content);

          if (credentials.TunnelID && credentials.AccountTag) {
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

  private async queryDNS(domain: string, type: string, server: string): Promise<string> {
    // TODO: Implement proper DNS query using dns module or dig command
    // For now, use a simple approach
    return new Promise((resolve, reject) => {
      const process = spawn('dig', [`@${server}`, domain, type, '+short']);

      let output = '';
      process.stdout.on('data', (data) => {
        output += data.toString();
      });

      process.on('close', (code) => {
        if (code === 0) {
          const result = output.trim();
          resolve(result || '');
        } else {
          reject(new Error(`DNS query failed with code ${code}`));
        }
      });

      process.on('error', (error) => {
        reject(error);
      });
    });
  }

  // Configuration methods

  setCloudflareConfig(config: CloudflareConfig): void {
    this.domain = config.domain;
    this.apiToken = config.apiToken || '';
    this.accountId = config.accountId || '';
    this.zoneId = config.zoneId || '';
  }

  getCloudflareConfig(): CloudflareConfig {
    return {
      domain: this.domain,
      apiToken: this.apiToken,
      accountId: this.accountId,
      zoneId: this.zoneId
    };
  }

  hasApiCredentials(): boolean {
    return !!(this.apiToken && this.zoneId);
  }
}