import EventEmitter from 'events';

export interface AgentRemoteStatus {
  agentId: string;
  isOnline: boolean;
  subdomainHash?: string;
  lastHeartbeat: Date;
  lastVerified?: Date;
  verificationUrl?: string;
  allowedPlatforms: string[];
  connectionCount: number;
}

export interface AgentStatusEvent {
  agentId: string;
  status: 'online' | 'offline' | 'verified' | 'error';
  timestamp: Date;
  metadata?: any;
}

/**
 * AgentRemoteStatusService
 *
 * Tracks online/offline status of agents that have remote access enabled.
 * Manages periodic heartbeats to Cloudflare Workers for status verification.
 */
export class AgentRemoteStatusService extends EventEmitter {
  private agentStatus: Map<string, AgentRemoteStatus> = new Map();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private managementServiceUrl: string;
  private heartbeatIntervalMs: number = 30000; // 30 seconds
  private offlineTimeoutMs: number = 90000; // 90 seconds

  constructor(managementServiceUrl: string = 'https://subdomain-manager.aglit-ai.workers.dev') {
    super();
    this.managementServiceUrl = managementServiceUrl;
    this.startHeartbeatMonitor();
  }

  /**
   * Register an agent for remote status monitoring
   */
  registerAgent(agentId: string, config: {
    subdomainHash: string;
    allowedPlatforms: string[];
  }): void {
    const status: AgentRemoteStatus = {
      agentId,
      isOnline: false,
      subdomainHash: config.subdomainHash,
      lastHeartbeat: new Date(),
      verificationUrl: `https://${config.subdomainHash}.aglit.ai`,
      allowedPlatforms: config.allowedPlatforms,
      connectionCount: 0
    };

    this.agentStatus.set(agentId, status);
    this.emit('agent-registered', { agentId, status: 'offline', timestamp: new Date() });

    console.log(`📡 Registered agent ${agentId} for remote status monitoring`);
  }

  /**
   * Unregister an agent from remote status monitoring
   */
  unregisterAgent(agentId: string): void {
    const status = this.agentStatus.get(agentId);
    if (status) {
      this.agentStatus.delete(agentId);
      this.emit('agent-unregistered', { agentId, status: 'offline', timestamp: new Date() });
      console.log(`📡 Unregistered agent ${agentId} from remote status monitoring`);
    }
  }

  /**
   * Get current status of an agent
   */
  getAgentStatus(agentId: string): AgentRemoteStatus | null {
    return this.agentStatus.get(agentId) || null;
  }

  /**
   * Get all registered agents and their status
   */
  getAllAgentStatus(): Map<string, AgentRemoteStatus> {
    return new Map(this.agentStatus);
  }

  /**
   * Manually trigger status check for an agent
   */
  async checkAgentStatus(agentId: string): Promise<boolean> {
    const status = this.agentStatus.get(agentId);
    if (!status) {
      return false;
    }

    try {
      // Perform heartbeat check to Cloudflare Workers
      const managementServiceUrl = process.env.AGLIT_DOMAIN_URL || this.managementServiceUrl;
      const response = await fetch(`${managementServiceUrl}/api/subdomains/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          subdomain: status.subdomainHash
        }),
        signal: AbortSignal.timeout(10000) // 10 second timeout
      });

      if (response.ok) {
        const data = await response.json();
        if (data.success) {
          status.lastVerified = new Date();
          status.lastHeartbeat = new Date();
          status.connectionCount++;

          if (!status.isOnline) {
            status.isOnline = true;
            this.emit('agent-online', {
              agentId,
              status: 'online',
              timestamp: new Date(),
              metadata: data.data
            });
          }

          return true;
        }
      }

      // If we reach here, the agent is offline
      if (status.isOnline) {
        status.isOnline = false;
        this.emit('agent-offline', {
          agentId,
          status: 'offline',
          timestamp: new Date()
        });
      }

      return false;

    } catch (error) {
      console.warn(`⚠️ Failed to check status for agent ${agentId}:`, error);

      // Mark as offline if we can't verify
      if (status.isOnline) {
        status.isOnline = false;
        this.emit('agent-offline', {
          agentId,
          status: 'offline',
          timestamp: new Date(),
          metadata: { error: error instanceof Error ? error.message : 'Unknown error' }
        });
      }

      return false;
    }
  }

  /**
   * Start periodic heartbeat monitoring for all registered agents
   */
  private startHeartbeatMonitor(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }

    this.heartbeatInterval = setInterval(async () => {
      const promises = Array.from(this.agentStatus.keys()).map(agentId =>
        this.checkAgentStatus(agentId)
      );

      await Promise.allSettled(promises);

      // Check for agents that have timed out
      this.checkTimeouts();
    }, this.heartbeatIntervalMs);

    console.log('🔄 Started agent remote status heartbeat monitor');
  }

  /**
   * Check for agents that have timed out and mark them offline
   */
  private checkTimeouts(): void {
    const now = new Date();

    for (const [agentId, status] of this.agentStatus.entries()) {
      const timeSinceLastHeartbeat = now.getTime() - status.lastHeartbeat.getTime();

      if (timeSinceLastHeartbeat > this.offlineTimeoutMs && status.isOnline) {
        status.isOnline = false;
        this.emit('agent-timeout', {
          agentId,
          status: 'offline',
          timestamp: new Date(),
          metadata: { reason: 'timeout', timeSinceLastHeartbeat }
        });
      }
    }
  }

  /**
   * Stop the heartbeat monitor
   */
  stopHeartbeatMonitor(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
      console.log('🛑 Stopped agent remote status heartbeat monitor');
    }
  }

  /**
   * Update heartbeat interval
   */
  setHeartbeatInterval(intervalMs: number): void {
    this.heartbeatIntervalMs = intervalMs;
    this.startHeartbeatMonitor(); // Restart with new interval
  }

  /**
   * Get summary statistics
   */
  getStatusSummary(): {
    totalAgents: number;
    onlineAgents: number;
    offlineAgents: number;
    lastUpdate: Date;
  } {
    const agents = Array.from(this.agentStatus.values());

    return {
      totalAgents: agents.length,
      onlineAgents: agents.filter(a => a.isOnline).length,
      offlineAgents: agents.filter(a => !a.isOnline).length,
      lastUpdate: new Date()
    };
  }

  /**
   * Cleanup service
   */
  destroy(): void {
    this.stopHeartbeatMonitor();
    this.agentStatus.clear();
    this.removeAllListeners();
  }
}

// Export singleton instance
export const agentRemoteStatusService = new AgentRemoteStatusService();