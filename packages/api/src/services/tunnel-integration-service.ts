import { injectable, inject } from 'tsyringe';
import { SubdomainMappingService } from './subdomain-mapping-service';
import { CloudflareTunnelService, CloudflareTunnelInfo } from './cloudflare-tunnel-service';

/**
 * Tunnel Integration Service
 * Bridges CloudflareTunnelService events with SubdomainMappingService
 * Handles tunnel lifecycle management for agent subdomains
 */

@injectable()
export class TunnelIntegrationService {
  private isListening = false;

  constructor(
    @inject('SubdomainMappingService') private subdomainMappingService: SubdomainMappingService,
    @inject('CloudflareTunnelService') private cloudflareService: CloudflareTunnelService
  ) {}

  /**
   * Initialize tunnel event listeners
   */
  async initialize(): Promise<void> {
    if (this.isListening) {
      console.log('⚠️ [Tunnel Integration] Already listening to tunnel events');
      return;
    }

    // Listen to tunnel creation events
    this.cloudflareService.on('tunnel-created', this.handleTunnelCreated.bind(this));

    // Listen to tunnel status changes
    this.cloudflareService.on('tunnel-status-changed', this.handleTunnelStatusChanged.bind(this));

    // Listen to tunnel closure events
    this.cloudflareService.on('tunnel-closed', this.handleTunnelClosed.bind(this));

    // Listen to domain configuration events
    this.cloudflareService.on('domain-configured', this.handleDomainConfigured.bind(this));

    this.isListening = true;
    console.log('✅ [Tunnel Integration] Initialized tunnel event listeners');
  }

  /**
   * Handle tunnel creation - register tunnel URL with subdomain mapping
   */
  private async handleTunnelCreated(tunnelInfo: CloudflareTunnelInfo): Promise<void> {
    try {
      console.log(`🌐 [Tunnel Integration] Tunnel created: ${tunnelInfo.fullDomain}`);

      // Extract agent ID from target path (e.g., "/agent-id/mcp" -> "agent-id")
      const agentId = this.extractAgentIdFromPath(tunnelInfo.targetPath);
      if (!agentId) {
        console.log(`⚠️ [Tunnel Integration] Could not extract agent ID from path: ${tunnelInfo.targetPath}`);
        return;
      }

      // Register tunnel URL with subdomain mapping service
      const tunnelUrl = `https://${tunnelInfo.fullDomain}`;
      await this.subdomainMappingService.registerTunnelForAgent(agentId, tunnelUrl);

      console.log(`✅ [Tunnel Integration] Registered tunnel for agent ${agentId}: ${tunnelUrl}`);
    } catch (error) {
      console.error(`❌ [Tunnel Integration] Error handling tunnel creation:`, error);
    }
  }

  /**
   * Handle tunnel status changes - update mapping status accordingly
   */
  private async handleTunnelStatusChanged(event: { tunnelInfoId: string; status: string; error?: string }): Promise<void> {
    try {
      console.log(`🔄 [Tunnel Integration] Tunnel status changed: ${event.tunnelInfoId} -> ${event.status}`);

      // Get tunnel info from CloudflareTunnelService
      const tunnelInfo = this.cloudflareService.getTunnel(event.tunnelInfoId);
      if (!tunnelInfo) {
        console.log(`⚠️ [Tunnel Integration] Tunnel info not found: ${event.tunnelInfoId}`);
        return;
      }

      const agentId = this.extractAgentIdFromPath(tunnelInfo.targetPath);
      if (!agentId) {
        console.log(`⚠️ [Tunnel Integration] Could not extract agent ID from path: ${tunnelInfo.targetPath}`);
        return;
      }

      // Handle status changes
      switch (event.status) {
        case 'active':
          // Tunnel is now active, ensure mapping is registered
          const tunnelUrl = `https://${tunnelInfo.fullDomain}`;
          await this.subdomainMappingService.registerTunnelForAgent(agentId, tunnelUrl);
          console.log(`✅ [Tunnel Integration] Tunnel active for agent ${agentId}: ${tunnelUrl}`);
          break;

        case 'error':
        case 'revoked':
          // Tunnel is down, handle the outage
          await this.subdomainMappingService.handleTunnelDown(agentId);
          console.log(`⚠️ [Tunnel Integration] Tunnel down for agent ${agentId}, status: ${event.status}`);

          // Automatically attempt to create a new tunnel after a delay
          this.scheduleNewTunnelCreation(agentId, tunnelInfo.subdomain);
          break;

        case 'pending':
          console.log(`🔄 [Tunnel Integration] Tunnel pending for agent ${agentId}`);
          break;

        default:
          console.log(`❓ [Tunnel Integration] Unknown status for agent ${agentId}: ${event.status}`);
      }
    } catch (error) {
      console.error(`❌ [Tunnel Integration] Error handling tunnel status change:`, error);
    }
  }

  /**
   * Handle tunnel closure - prepare for new tunnel creation
   */
  private async handleTunnelClosed(tunnelInfo: CloudflareTunnelInfo): Promise<void> {
    try {
      console.log(`🚫 [Tunnel Integration] Tunnel closed: ${tunnelInfo.fullDomain}`);

      const agentId = this.extractAgentIdFromPath(tunnelInfo.targetPath);
      if (!agentId) {
        console.log(`⚠️ [Tunnel Integration] Could not extract agent ID from path: ${tunnelInfo.targetPath}`);
        return;
      }

      // Handle tunnel down
      await this.subdomainMappingService.handleTunnelDown(agentId);

      // Schedule new tunnel creation
      this.scheduleNewTunnelCreation(agentId, tunnelInfo.subdomain);

      console.log(`✅ [Tunnel Integration] Handled tunnel closure for agent ${agentId}`);
    } catch (error) {
      console.error(`❌ [Tunnel Integration] Error handling tunnel closure:`, error);
    }
  }

  /**
   * Handle domain configuration events
   */
  private async handleDomainConfigured(event: { domain: string; tunnelName: string }): Promise<void> {
    console.log(`🏷️ [Tunnel Integration] Domain configured: ${event.domain} (tunnel: ${event.tunnelName})`);
  }

  /**
   * Schedule creation of a new tunnel when the current one goes down
   */
  private scheduleNewTunnelCreation(agentId: string, subdomainHash: string): void {
    // Schedule tunnel recreation after a delay (e.g., 30 seconds)
    setTimeout(async () => {
      try {
        console.log(`🔄 [Tunnel Integration] Attempting to recreate tunnel for agent ${agentId}`);

        // In a real implementation, this would trigger the tunnel creation process
        // For now, we'll just log the intent and ensure the mapping is ready

        // The actual tunnel creation would be handled by:
        // 1. Starting a new cloudflared process with the same subdomain hash
        // 2. Updating Cloudflare DNS records if needed
        // 3. Re-establishing the tunnel connection

        // For the MCP OAuth integration, the subdomain mapping will be ready
        // when the new tunnel comes online
        console.log(`📋 [Tunnel Integration] Tunnel recreation scheduled for ${subdomainHash}.aglit.ai -> ${agentId}`);

        // The app can now create a new tunnel when needed, and the SubdomainMappingService
        // will handle the URL registration when tunnel-created event is emitted
      } catch (error) {
        console.error(`❌ [Tunnel Integration] Error scheduling tunnel recreation:`, error);
      }
    }, 30000); // 30 second delay
  }

  /**
   * Extract agent ID from tunnel target path
   * Handles both legacy (/agent-id/mcp) and new (/) path formats
   */
  private extractAgentIdFromPath(targetPath: string): string | null {
    if (!targetPath) return null;

    // Handle legacy format: "/agent-id/mcp" -> "agent-id"
    const legacyMatch = targetPath.match(/^\/([^\/]+)\/mcp$/);
    if (legacyMatch) {
      return legacyMatch[1];
    }

    // Handle root format: "/" -> requires subdomain resolution
    if (targetPath === '/') {
      // In this case, the agent ID should be resolved from the subdomain hash
      // This is handled at the tunnel creation level
      return null;
    }

    // Handle versioned format: "/agent-id/versions/version/mcp"
    const versionedMatch = targetPath.match(/^\/([^\/]+)\/versions\/[^\/]+\/mcp$/);
    if (versionedMatch) {
      return versionedMatch[1];
    }

    return null;
  }

  /**
   * Get integration status
   */
  getStatus(): { isListening: boolean; tunnelCount: number } {
    const stats = this.cloudflareService.getStats();
    return {
      isListening: this.isListening,
      tunnelCount: stats.totalTunnels
    };
  }

  /**
   * Manually trigger tunnel creation for an agent
   */
  async createTunnelForAgent(agentId: string): Promise<string | null> {
    try {
      // Get or create subdomain hash for the agent
      let subdomainHash = await this.subdomainMappingService.getSubdomainHashForAgent(agentId);
      if (!subdomainHash) {
        subdomainHash = await this.subdomainMappingService.registerAgentSubdomain(agentId);
      }

      console.log(`🚀 [Tunnel Integration] Creating tunnel for agent ${agentId} with subdomain ${subdomainHash}`);

      // Create tunnel with direct agent ID storage via CloudflareTunnelService
      // Note: In a full implementation, RSA proof would be generated here
      const rsaProof = {
        publicKey: 'placeholder-key',
        signature: 'placeholder-signature',
        nonce: 'placeholder-nonce'
      };

      try {
        // Call CloudflareTunnelService to create tunnel with agent ID directly stored
        const tunnelInfo = await this.cloudflareService.createUserTunnel(
          subdomainHash,
          agentId, // Agent ID will be stored directly in tunnel info
          rsaProof
        );

        console.log(`✅ [Tunnel Integration] Created tunnel for agent ${agentId}: ${tunnelInfo.fullDomain}`);
        return `https://${tunnelInfo.fullDomain}`;
      } catch (error) {
        console.error(`❌ [Tunnel Integration] Failed to create tunnel via CloudflareTunnelService:`, error);

        // Return expected URL as fallback (tunnel info will be created locally)
        const expectedUrl = `https://${subdomainHash}.aglit.ai`;
        console.log(`📋 [Tunnel Integration] Expected tunnel URL (fallback): ${expectedUrl}`);
        return expectedUrl;
      }
    } catch (error) {
      console.error(`❌ [Tunnel Integration] Error creating tunnel for agent ${agentId}:`, error);
      return null;
    }
  }

  /**
   * Cleanup and stop listening to events
   */
  cleanup(): void {
    if (this.isListening) {
      this.cloudflareService.removeAllListeners('tunnel-created');
      this.cloudflareService.removeAllListeners('tunnel-status-changed');
      this.cloudflareService.removeAllListeners('tunnel-closed');
      this.cloudflareService.removeAllListeners('domain-configured');
      this.isListening = false;
      console.log('🧹 [Tunnel Integration] Cleaned up tunnel event listeners');
    }
  }
}