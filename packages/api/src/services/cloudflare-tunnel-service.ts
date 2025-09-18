import EventEmitter from 'events';

export interface CloudflareTunnelConfig {
  domain: string; // e.g., "aglit.ai"
  tunnelName: string; // e.g., "subdomain-verifier"
  verificationServiceUrl?: string;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
}

export interface CloudflareTunnelInfo {
  id: string;
  tunnelId: string; // Cloudflare tunnel UUID from API
  subdomain: string; // e.g., "abc123def456"
  fullDomain: string; // e.g., "abc123def456.aglit.ai"
  targetPath: string; // e.g., "/agent-id/mcp"
  status: 'pending' | 'active' | 'error' | 'revoked';
  error?: string;
  config: CloudflareTunnelConfig;
  createdAt: string;
  lastHeartbeat?: string;
  // API-based tunnel info from verification service
  verificationResult?: {
    success: boolean;
    tunnelId?: string;
    ingressRules?: any[];
    error?: string;
  };
}

export interface TunnelStats {
  totalTunnels: number;
  activeTunnels: number;
  failedTunnels: number;
  pendingTunnels: number;
  uptime: Record<string, number>; // tunnelId -> uptime in ms
}

export class CloudflareTunnelService extends EventEmitter {
  private tunnels: Map<string, CloudflareTunnelInfo> = new Map();
  private debugMode: boolean = false;
  private domain: string = '';
  private tunnelName: string = '';
  private verificationServiceUrl: string = '';

  constructor(options?: { debugMode?: boolean; domain?: string; tunnelName?: string; verificationServiceUrl?: string }) {
    super();
    this.debugMode = options?.debugMode || process.env.NODE_ENV === 'development';
    this.domain = options?.domain || process.env.CLOUDFLARE_DOMAIN || '';
    this.tunnelName = options?.tunnelName || process.env.CLOUDFLARE_TUNNEL_NAME || 'subdomain-verifier';
    this.verificationServiceUrl = options?.verificationServiceUrl || process.env.SUBDOMAIN_VERIFICATION_URL || 'https://subdomain-verifier.aglit.ai';
  }

  async initialize(): Promise<void> {
    this.log('🌐 Initializing CloudflareTunnelService (API-based verification)...');

    if (!this.domain) {
      throw new Error('Domain not configured. Please set CLOUDFLARE_DOMAIN environment variable.');
    }

    if (!this.verificationServiceUrl) {
      throw new Error('Verification service URL not configured. Please set SUBDOMAIN_VERIFICATION_URL environment variable.');
    }

    this.log(`✅ CloudflareTunnelService initialized for domain: ${this.domain}`);
    this.log(`🔗 Using verification service: ${this.verificationServiceUrl}`);
  }

  /**
   * Create user tunnel via API-based verification service
   * This method integrates with the RSA cryptographic verification flow
   */
  async createUserTunnel(subdomainHash: string, agentId: string, rsaProof: {
    publicKey: string;
    signature: string;
    nonce: string;
  }, port: number = 8081): Promise<CloudflareTunnelInfo> {
    if (!this.domain) {
      throw new Error('Domain not configured. Please set CLOUDFLARE_DOMAIN environment variable.');
    }

    const tunnelInfoId = `tunnel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const fullDomain = `${subdomainHash}.${this.domain}`;
    const targetPath = `/${agentId}/mcp`;

    const tunnelInfo: CloudflareTunnelInfo = {
      id: tunnelInfoId,
      tunnelId: '', // Will be populated by verification service
      subdomain: subdomainHash,
      fullDomain,
      targetPath,
      status: 'pending',
      config: {
        domain: this.domain,
        tunnelName: this.tunnelName,
        verificationServiceUrl: this.verificationServiceUrl
      },
      createdAt: new Date().toISOString()
    };

    this.tunnels.set(tunnelInfoId, tunnelInfo);
    this.emit('tunnel-created', tunnelInfo);

    try {
      // Call verification service API to create tunnel
      const verificationResult = await this.callVerificationServiceForTunnel(
        subdomainHash,
        agentId,
        rsaProof,
        port
      );

      if (verificationResult.success && verificationResult.tunnelId) {
        tunnelInfo.tunnelId = verificationResult.tunnelId;
        tunnelInfo.status = 'active';
        tunnelInfo.verificationResult = verificationResult;
        this.log(`✅ [Tunnel ${tunnelInfoId}] Created via verification service: ${tunnelInfo.fullDomain}`);
        this.emit('tunnel-established', tunnelInfo);
      } else {
        throw new Error(verificationResult.error || 'Verification service failed to create tunnel');
      }

      return tunnelInfo;
    } catch (error) {
      this.updateTunnelStatus(tunnelInfoId, 'error', error instanceof Error ? error.message : 'Unknown error');
      throw error;
    }
  }

  /**
   * Call the verification service API to create tunnel
   */
  private async callVerificationServiceForTunnel(
    subdomainHash: string,
    agentId: string,
    rsaProof: { publicKey: string; signature: string; nonce: string },
    port: number
  ): Promise<{ success: boolean; tunnelId?: string; error?: string; ingressRules?: any[] }> {
    try {
      this.log(`🔐 [API] Calling verification service for subdomain: ${subdomainHash}.${this.domain}`);

      // Dynamic import for node-fetch
      const fetch = (await import('node-fetch')).default;

      const response = await fetch(`${this.verificationServiceUrl}/api/v1/tunnel/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Enterprise-Desktop-App/1.0'
        },
        body: JSON.stringify({
          subdomain: subdomainHash,
          agentId,
          domain: this.domain,
          targetPort: port,
          rsaProof,
          tunnelName: this.tunnelName
        })
      });

      if (!response.ok) {
        throw new Error(`Verification service error: ${response.status} ${response.statusText}`);
      }

      const result = await response.json() as { success: boolean; tunnelId?: string; error?: string; ingressRules?: any[] };
      this.log(`🔐 [API] Verification service response: ${result.success ? 'success' : 'failed'}`);

      return result;
    } catch (error) {
      this.log(`❌ [API] Verification service call failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Close a tunnel via verification service API
   */
  async closeTunnel(tunnelInfoId: string): Promise<void> {
    const tunnelInfo = this.tunnels.get(tunnelInfoId);
    if (!tunnelInfo) {
      throw new Error(`Tunnel ${tunnelInfoId} not found`);
    }

    this.log(`🛑 [Tunnel ${tunnelInfoId}] Closing tunnel via verification service...`);

    try {
      // Call verification service to revoke tunnel
      const result = await this.callVerificationServiceRevoke(tunnelInfo.subdomain, 'user_requested');

      if (result.success) {
        this.tunnels.delete(tunnelInfoId);
        this.log(`✅ [Tunnel ${tunnelInfoId}] Successfully closed via verification service`);
        this.emit('tunnel-closed', tunnelInfo);
      } else {
        throw new Error(result.error || 'Failed to revoke tunnel via verification service');
      }
    } catch (error) {
      this.log(`❌ [Tunnel ${tunnelInfoId}] Error closing: ${error}`);
      throw error;
    }
  }

  /**
   * Call verification service to revoke tunnel
   */
  private async callVerificationServiceRevoke(subdomainHash: string, reason: string): Promise<{ success: boolean; error?: string }> {
    try {
      const fetch = (await import('node-fetch')).default;

      const response = await fetch(`${this.verificationServiceUrl}/api/v1/tunnel/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Enterprise-Desktop-App/1.0'
        },
        body: JSON.stringify({
          subdomain: subdomainHash,
          reason
        })
      });

      if (!response.ok) {
        throw new Error(`Verification service error: ${response.status} ${response.statusText}`);
      }

      return await response.json() as { success: boolean; error?: string };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Close all tunnels via verification service
   */
  async closeAllTunnels(): Promise<void> {
    this.log('🛑 Closing all tunnels via verification service...');

    const tunnelIds = Array.from(this.tunnels.keys());
    const errors: string[] = [];

    // Close each tunnel via verification service
    for (const tunnelId of tunnelIds) {
      try {
        await this.closeTunnel(tunnelId);
      } catch (error) {
        errors.push(`Tunnel ${tunnelId}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    if (errors.length > 0) {
      this.log(`⚠️ Some tunnels failed to close: ${errors.join(', ')}`);
    } else {
      this.log(`✅ All ${tunnelIds.length} tunnels closed successfully`);
    }
  }

  listTunnels(): CloudflareTunnelInfo[] {
    return Array.from(this.tunnels.values());
  }

  getTunnel(tunnelInfoId: string): CloudflareTunnelInfo | undefined {
    return this.tunnels.get(tunnelInfoId) || undefined;
  }

  getTunnelBySubdomain(subdomain: string): CloudflareTunnelInfo | undefined {
    for (const tunnel of this.tunnels.values()) {
      if (tunnel.subdomain === subdomain) {
        return tunnel;
      }
    }
    return undefined;
  }

  getStats(): TunnelStats {
    const tunnels = Array.from(this.tunnels.values());
    const uptime: Record<string, number> = {};

    tunnels.forEach(tunnel => {
      if (tunnel.status === 'active' && tunnel.createdAt) {
        uptime[tunnel.id] = Date.now() - new Date(tunnel.createdAt).getTime();
      }
    });

    return {
      totalTunnels: tunnels.length,
      activeTunnels: tunnels.filter(t => t.status === 'active').length,
      failedTunnels: tunnels.filter(t => t.status === 'error').length,
      pendingTunnels: tunnels.filter(t => t.status === 'pending').length,
      uptime
    };
  }

  /**
   * Test tunnel connectivity via verification service
   */
  async testTunnel(tunnelInfoId: string): Promise<{ success: boolean; latency?: number; error?: string }> {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (!tunnel) {
      return { success: false, error: 'Tunnel not found' };
    }

    if (tunnel.status !== 'active') {
      return { success: false, error: `Tunnel status is ${tunnel.status}` };
    }

    try {
      const startTime = Date.now();
      const fetch = (await import('node-fetch')).default;
      const response = await fetch(`https://${tunnel.fullDomain}/health`, {
        method: 'GET'
        // Note: timeout is not a standard fetch option, consider using AbortController for timeout
      });

      const latency = Date.now() - startTime;

      if (response.ok) {
        this.updateTunnelHeartbeat(tunnelInfoId);
        return { success: true, latency };
      } else {
        return { success: false, error: `HTTP ${response.status}` };
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Update tunnel status
   */
  private updateTunnelStatus(tunnelInfoId: string, status: CloudflareTunnelInfo['status'], error?: string): void {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (tunnel) {
      tunnel.status = status;
      tunnel.error = error;
      this.emit('tunnel-status-changed', { tunnelInfoId, status, error });
    }
  }

  /**
   * Update tunnel heartbeat timestamp
   */
  private updateTunnelHeartbeat(tunnelInfoId: string): void {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (tunnel) {
      tunnel.lastHeartbeat = new Date().toISOString();
    }
  }

  /**
   * Get domain configuration
   */
  getDomainConfiguration(): { domain: string; tunnelName: string; verificationServiceUrl: string } {
    return {
      domain: this.domain,
      tunnelName: this.tunnelName,
      verificationServiceUrl: this.verificationServiceUrl
    };
  }

  /**
   * Set domain configuration
   */
  async setDomainConfiguration(domain: string, tunnelName?: string): Promise<void> {
    this.domain = domain;
    if (tunnelName) {
      this.tunnelName = tunnelName;
    }

    this.emit('domain-configured', { domain: this.domain, tunnelName: this.tunnelName });
  }

  /**
   * Set debug mode
   */
  setDebugMode(enabled: boolean): void {
    this.debugMode = enabled;
    this.log(`Debug mode ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * Log message if debug mode is enabled
   */
  private log(message: string): void {
    if (this.debugMode) {
      console.log(`[CloudflareTunnelService] ${message}`);
    }
  }
}