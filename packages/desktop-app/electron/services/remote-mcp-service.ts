import { CloudflareTunnelService, CloudflareTunnelConfig, CloudflareTunnelInfo } from './cloudflare-tunnel-service';
import { AgentManagementService } from '../routers/services/agent-management-service';
import EventEmitter from 'events';

export interface RemoteMCPConfig {
  agentId: string;
  subdomain: string; // Required for Cloudflare subdomains
  domain?: string; // Optional override for domain
  enableOAuth?: boolean;
}

export interface RemoteMCPInfo {
  id: string;
  agentId: string;
  subdomain: string;
  fullDomain: string;
  mcpUrl: string;
  status: 'active' | 'inactive' | 'error';
  createdAt: string;
  config: RemoteMCPConfig;
}

/**
 * Simplified Remote MCP Service for Cloudflare tunnel management
 * Focuses on Cloudflare-only approach with maximum security always enabled
 */
export class RemoteMCPService extends EventEmitter {
  private cloudflareService: CloudflareTunnelService;
  private agentManagementService: AgentManagementService;
  private remoteMCPServers: Map<string, RemoteMCPInfo> = new Map();

  constructor(
    agentManagementService: AgentManagementService,
    cloudflareService?: CloudflareTunnelService
  ) {
    super();
    this.agentManagementService = agentManagementService;
    this.cloudflareService = cloudflareService || new CloudflareTunnelService({
      debugMode: process.env.NODE_ENV === 'development'
    });
  }

  async initialize(): Promise<void> {
    await this.cloudflareService.initialize();
    console.log('✅ Remote MCP Service initialized with Cloudflare tunnels');
  }

  async createRemoteAccess(config: RemoteMCPConfig): Promise<RemoteMCPInfo> {
    try {
      // Create Cloudflare tunnel for the agent
      const tunnelInfo = await this.cloudflareService.createUserTunnel(
        config.subdomain,
        config.agentId,
        8081 // Default backend port
      );

      const remoteMCPInfo: RemoteMCPInfo = {
        id: tunnelInfo.id,
        agentId: config.agentId,
        subdomain: config.subdomain,
        fullDomain: tunnelInfo.fullDomain,
        mcpUrl: `https://${tunnelInfo.fullDomain}/mcp`,
        status: 'active',
        createdAt: new Date().toISOString(),
        config
      };

      this.remoteMCPServers.set(config.agentId, remoteMCPInfo);
      this.emit('remote-access-created', remoteMCPInfo);

      return remoteMCPInfo;
    } catch (error) {
      console.error('Failed to create remote access:', error);
      throw error;
    }
  }

  async removeRemoteAccess(agentId: string): Promise<void> {
    const serverInfo = this.remoteMCPServers.get(agentId);
    if (!serverInfo) {
      throw new Error(`Remote MCP server ${agentId} not found`);
    }

    try {
      await this.cloudflareService.closeTunnel(serverInfo.id);
      this.remoteMCPServers.delete(agentId);
      this.emit('remote-access-removed', { agentId });
    } catch (error) {
      console.error(`Failed to remove remote access for ${agentId}:`, error);
      throw error;
    }
  }

  getRemoteAccessInfo(agentId: string): RemoteMCPInfo | undefined {
    return this.remoteMCPServers.get(agentId);
  }

  listRemoteAccess(): RemoteMCPInfo[] {
    return Array.from(this.remoteMCPServers.values());
  }

  async getStats(): Promise<any> {
    return this.cloudflareService.getStats();
  }

  async emergencyShutdown(): Promise<void> {
    console.log('🚨 Emergency shutdown of all remote MCP access');
    await this.cloudflareService.emergencyKillAll();
    this.remoteMCPServers.clear();
    this.emit('emergency-shutdown');
  }

  generateClaudeDesktopConfig(agentId: string): any {
    const serverInfo = this.remoteMCPServers.get(agentId);
    if (!serverInfo) {
      throw new Error(`Remote MCP server ${agentId} not found`);
    }

    return {
      mcpServers: {
        [agentId]: {
          command: "node",
          args: ["/path/to/remote-mcp-client.js"],
          env: {
            MCP_SERVER_URL: serverInfo.mcpUrl,
            AGENT_ID: agentId
          }
        }
      }
    };
  }
}