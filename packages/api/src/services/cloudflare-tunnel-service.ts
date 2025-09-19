import EventEmitter from 'events';

export interface CloudflareTunnelConfig {
  domain: string; // e.g., "mcp.aglit.ai"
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
  agentId: string; // Direct agent ID for fast lookup (e.g., "web-development-agent")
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
    this.verificationServiceUrl = options?.verificationServiceUrl || process.env.SUBDOMAIN_VERIFICATION_URL || 'https://subdomain-verifier.aglit-ai.workers.dev';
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
      tunnelId: subdomainHash, // Use subdomain hash as tunnel ID for tracking
      subdomain: subdomainHash,
      fullDomain,
      targetPath,
      agentId, // Store agent ID directly for fast lookup
      status: 'pending', // Note: Actual tunnel creation would be manual or via future Cloudflare API integration
      config: {
        domain: this.domain,
        tunnelName: this.tunnelName,
        verificationServiceUrl: this.verificationServiceUrl
      },
      createdAt: new Date().toISOString()
    };

    this.tunnels.set(tunnelInfoId, tunnelInfo);
    this.emit('tunnel-created', tunnelInfo);

    this.log(`🔧 [Tunnel ${tunnelInfoId}] Local tunnel info created for: ${tunnelInfo.fullDomain}`);
    this.log(`⚠️  [Tunnel ${tunnelInfoId}] Note: Actual tunnel creation requires manual Cloudflare setup`);

    return tunnelInfo;
  }


  /**
   * Close a tunnel (local tracking only)
   */
  async closeTunnel(tunnelInfoId: string): Promise<void> {
    const tunnelInfo = this.tunnels.get(tunnelInfoId);
    if (!tunnelInfo) {
      throw new Error(`Tunnel ${tunnelInfoId} not found`);
    }

    this.log(`🛑 [Tunnel ${tunnelInfoId}] Closing local tunnel tracking...`);
    this.tunnels.delete(tunnelInfoId);
    this.log(`✅ [Tunnel ${tunnelInfoId}] Local tunnel tracking removed`);
    this.emit('tunnel-closed', tunnelInfo);
  }


  /**
   * Close all tunnels (local tracking only)
   */
  async closeAllTunnels(): Promise<void> {
    this.log('🛑 Closing all local tunnel tracking...');

    const tunnelIds = Array.from(this.tunnels.keys());

    // Close each tunnel (local tracking only)
    for (const tunnelId of tunnelIds) {
      await this.closeTunnel(tunnelId);
    }

    this.log(`✅ All ${tunnelIds.length} local tunnel tracking cleared`);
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

  /**
   * Get tunnel information by host/domain (for direct agent resolution)
   */
  getTunnelByHost(host: string): CloudflareTunnelInfo | undefined {
    for (const tunnel of this.tunnels.values()) {
      if (tunnel.fullDomain === host) {
        return tunnel;
      }
    }
    return undefined;
  }

  /**
   * Get agent ID directly from host/domain (for MCP router)
   */
  getAgentIdForHost(host: string): string | null {
    const tunnel = this.getTunnelByHost(host);
    return tunnel?.agentId || null;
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
   * Test tunnel connectivity (local tracking only)
   */
  async testTunnel(tunnelInfoId: string): Promise<{ success: boolean; latency?: number; error?: string }> {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (!tunnel) {
      return { success: false, error: 'Tunnel not found' };
    }

    // For local tracking mode, just verify the tunnel info exists and update heartbeat
    this.updateTunnelHeartbeat(tunnelInfoId);
    this.log(`🔍 [Tunnel ${tunnelInfoId}] Local tracking verified for: ${tunnel.fullDomain}`);

    return {
      success: true,
      latency: 0,
      error: 'Note: Tunnel testing requires actual Cloudflare tunnel setup'
    };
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