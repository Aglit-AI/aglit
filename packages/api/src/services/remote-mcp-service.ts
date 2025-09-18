import { AgentManagementService } from './agent-management-service';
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
 * DEPRECATED: Remote MCP Service - Local tracking only
 * Use system-router /configure-agent-remote endpoint for new remote access setup
 */
export class RemoteMCPService extends EventEmitter {
  private agentManagementService: AgentManagementService;
  private remoteMCPServers: Map<string, RemoteMCPInfo> = new Map();

  constructor(agentManagementService: AgentManagementService) {
    super();
    this.agentManagementService = agentManagementService;
  }

  async initialize(): Promise<void> {
    console.log('⚠️ Remote MCP Service initialized (DEPRECATED - use system-router endpoints)');
  }

  async createRemoteAccess(config: RemoteMCPConfig): Promise<RemoteMCPInfo> {
    console.warn('⚠️ RemoteMCPService.createRemoteAccess is deprecated. Use system-router /configure-agent-remote endpoint instead.');

    // Local tracking only - no actual tunnel creation
    const remoteMCPInfo: RemoteMCPInfo = {
      id: `local_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      agentId: config.agentId,
      subdomain: config.subdomain,
      fullDomain: `${config.subdomain}.${config.domain || 'mcp.aglit.ai'}`,
      mcpUrl: `https://${config.subdomain}.${config.domain || 'mcp.aglit.ai'}/mcp`,
      status: 'inactive', // Local tracking only - not actually active
      createdAt: new Date().toISOString(),
      config
    };

    this.remoteMCPServers.set(config.agentId, remoteMCPInfo);
    this.emit('remote-access-created', remoteMCPInfo);

    console.log(`📝 [RemoteMCP] Local tracking created for: ${remoteMCPInfo.fullDomain}`);
    console.log(`⚠️  [RemoteMCP] Note: Use system-router endpoint for actual remote access setup`);

    return remoteMCPInfo;
  }

  async removeRemoteAccess(agentId: string): Promise<void> {
    const serverInfo = this.remoteMCPServers.get(agentId);
    if (!serverInfo) {
      throw new Error(`Remote MCP server ${agentId} not found`);
    }

    console.warn('⚠️ RemoteMCPService.removeRemoteAccess is deprecated. Use system-router endpoints instead.');

    // Local tracking removal only
    this.remoteMCPServers.delete(agentId);
    this.emit('remote-access-removed', { agentId });

    console.log(`📝 [RemoteMCP] Local tracking removed for agent: ${agentId}`);
  }

  getRemoteAccessInfo(agentId: string): RemoteMCPInfo | undefined {
    return this.remoteMCPServers.get(agentId);
  }

  listRemoteAccess(): RemoteMCPInfo[] {
    return Array.from(this.remoteMCPServers.values());
  }

  async getStats(): Promise<any> {
    const servers = Array.from(this.remoteMCPServers.values());
    return {
      totalServers: servers.length,
      activeServers: servers.filter(s => s.status === 'active').length,
      inactiveServers: servers.filter(s => s.status === 'inactive').length,
      note: 'Local tracking only - use system-router endpoints for actual stats'
    };
  }

  async emergencyShutdown(): Promise<void> {
    console.log('🚨 Emergency shutdown of local remote MCP tracking (DEPRECATED)');
    this.remoteMCPServers.clear();
    this.emit('emergency-shutdown');
    console.log('📝 [RemoteMCP] All local tracking cleared');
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