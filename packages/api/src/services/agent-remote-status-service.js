"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.agentRemoteStatusService = exports.AgentRemoteStatusService = void 0;
const events_1 = __importDefault(require("events"));
/**
 * AgentRemoteStatusService
 *
 * Tracks online/offline status of agents that have remote access enabled.
 * Manages periodic heartbeats to Cloudflare Workers for status verification.
 */
class AgentRemoteStatusService extends events_1.default {
    constructor(verificationServiceUrl = 'https://verify.aglit.ai') {
        super();
        this.agentStatus = new Map();
        this.heartbeatInterval = null;
        this.heartbeatIntervalMs = 30000; // 30 seconds
        this.offlineTimeoutMs = 90000; // 90 seconds
        this.verificationServiceUrl = verificationServiceUrl;
        this.startHeartbeatMonitor();
    }
    /**
     * Register an agent for remote status monitoring
     */
    registerAgent(agentId, config) {
        const status = {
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
    unregisterAgent(agentId) {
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
    getAgentStatus(agentId) {
        return this.agentStatus.get(agentId) || null;
    }
    /**
     * Get all registered agents and their status
     */
    getAllAgentStatus() {
        return new Map(this.agentStatus);
    }
    /**
     * Manually trigger status check for an agent
     */
    async checkAgentStatus(agentId) {
        const status = this.agentStatus.get(agentId);
        if (!status) {
            return false;
        }
        try {
            // Perform heartbeat check to Cloudflare Workers
            const response = await fetch(`${this.verificationServiceUrl}/api/v1/subdomain/status`, {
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
        }
        catch (error) {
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
    startHeartbeatMonitor() {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
        }
        this.heartbeatInterval = setInterval(async () => {
            const promises = Array.from(this.agentStatus.keys()).map(agentId => this.checkAgentStatus(agentId));
            await Promise.allSettled(promises);
            // Check for agents that have timed out
            this.checkTimeouts();
        }, this.heartbeatIntervalMs);
        console.log('🔄 Started agent remote status heartbeat monitor');
    }
    /**
     * Check for agents that have timed out and mark them offline
     */
    checkTimeouts() {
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
    stopHeartbeatMonitor() {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
            console.log('🛑 Stopped agent remote status heartbeat monitor');
        }
    }
    /**
     * Update heartbeat interval
     */
    setHeartbeatInterval(intervalMs) {
        this.heartbeatIntervalMs = intervalMs;
        this.startHeartbeatMonitor(); // Restart with new interval
    }
    /**
     * Get summary statistics
     */
    getStatusSummary() {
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
    destroy() {
        this.stopHeartbeatMonitor();
        this.agentStatus.clear();
        this.removeAllListeners();
    }
}
exports.AgentRemoteStatusService = AgentRemoteStatusService;
// Export singleton instance
exports.agentRemoteStatusService = new AgentRemoteStatusService();
