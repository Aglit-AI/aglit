import { Agent } from '../stores/agentStore';
import { getApiUrl } from '../config/api';

interface ReconnectionResult {
  success: boolean;
  subdomain?: string;
  domain?: string;
  publicKey?: string;
  error?: string;
}

export class RemoteAccessService {
  static async reconnectAgent(agent: Agent): Promise<ReconnectionResult> {
    if (!agent.remoteAccessEnabled || !agent.remoteAccessPublicKey || !agent.remoteAccessDomain) {
      return {
        success: false,
        error: 'Agent does not have complete remote access configuration'
      };
    }

    try {
      console.log(`🔄 [RemoteAccess] Attempting to reconnect agent: ${agent.name}`);

      // For now, use the existing configure endpoint but preserve the stored keys
      // TODO: Create a dedicated reconnection endpoint that accepts existing publicKey
      const response = await fetch(getApiUrl('/system/configure-agent-remote'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: agent.id,
          existingPublicKey: agent.remoteAccessPublicKey,
          existingDomain: agent.remoteAccessDomain
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to reconnect remote access');
      }

      // Use existing stored data instead of new generated data
      return {
        success: true,
        subdomain: agent.remoteAccessDomain?.split('.')[0] || data.subdomain,
        domain: agent.remoteAccessDomain || data.domain,
        publicKey: agent.remoteAccessPublicKey || data.publicKey
      };
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to reconnect agent ${agent.name}:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  static async reconnectAllAgents(agents: Agent[]): Promise<{
    reconnected: Agent[];
    failed: Array<{ agent: Agent; error: string }>
  }> {
    const agentsToReconnect = agents.filter(agent =>
      agent.remoteAccessEnabled &&
      agent.remoteAccessPublicKey &&
      agent.remoteAccessDomain
    );

    if (agentsToReconnect.length === 0) {
      console.log('📱 [RemoteAccess] No agents with remote access state found');
      return { reconnected: [], failed: [] };
    }

    console.log(`🔄 [RemoteAccess] Found ${agentsToReconnect.length} agents to reconnect`);

    const reconnected: Agent[] = [];
    const failed: Array<{ agent: Agent; error: string }> = [];

    for (const agent of agentsToReconnect) {
      const result = await this.reconnectAgent(agent);

      if (result.success) {
        reconnected.push(agent);
        console.log(`✅ [RemoteAccess] Successfully reconnected: ${agent.name}`);
      } else {
        failed.push({ agent, error: result.error || 'Unknown error' });
        console.error(`❌ [RemoteAccess] Failed to reconnect: ${agent.name} - ${result.error}`);
      }
    }

    console.log(`🎯 [RemoteAccess] Reconnection complete: ${reconnected.length} success, ${failed.length} failed`);
    return { reconnected, failed };
  }
}