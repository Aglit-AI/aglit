/**
 * Centralized Agent Status Manager
 *
 * Prevents individual components from spamming the API by:
 * - Batching all agent status requests into single API calls
 * - Sharing status data across all components
 * - Reducing polling frequency with smart updates
 */

export interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat?: string;
}

type StatusCallback = (status: AgentStatus) => void;

class AgentStatusManager {
  private statusCache = new Map<string, AgentStatus>();
  private subscribers = new Map<string, Set<StatusCallback>>();
  private pollingInterval: NodeJS.Timeout | null = null;
  private isPolling = false;

  /**
   * Subscribe to status updates for an agent
   */
  subscribe(agentId: string, callback: StatusCallback): () => void {
    if (!this.subscribers.has(agentId)) {
      this.subscribers.set(agentId, new Set());
    }

    this.subscribers.get(agentId)!.add(callback);

    // Send current cached status immediately if available
    const cachedStatus = this.statusCache.get(agentId);
    if (cachedStatus) {
      callback(cachedStatus);
    }

    // Start polling if this is the first subscriber
    this.startPollingIfNeeded();

    // Return unsubscribe function
    return () => {
      const agentSubscribers = this.subscribers.get(agentId);
      if (agentSubscribers) {
        agentSubscribers.delete(callback);
        if (agentSubscribers.size === 0) {
          this.subscribers.delete(agentId);
        }
      }
      this.stopPollingIfNotNeeded();
    };
  }

  /**
   * Get current cached status for an agent
   */
  getCurrentStatus(agentId: string): AgentStatus | null {
    return this.statusCache.get(agentId) || null;
  }

  /**
   * Start polling if we have subscribers
   */
  private startPollingIfNeeded(): void {
    if (!this.isPolling && this.subscribers.size > 0) {
      this.isPolling = true;
      this.pollAllStatuses(); // Poll immediately
      this.pollingInterval = setInterval(() => this.pollAllStatuses(), 60000); // Every 60 seconds (reduced from 30)
    }
  }

  /**
   * Stop polling if no subscribers
   */
  private stopPollingIfNotNeeded(): void {
    if (this.isPolling && this.subscribers.size === 0) {
      this.isPolling = false;
      if (this.pollingInterval) {
        clearInterval(this.pollingInterval);
        this.pollingInterval = null;
      }
    }
  }

  /**
   * Fetch status for all subscribed agents in a single batch
   */
  private async pollAllStatuses(): Promise<void> {
    const agentIds = Array.from(this.subscribers.keys());
    if (agentIds.length === 0) return;

    try {
      // Make single API call for all agent statuses
      const response = await fetch('/api/agent-status/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentIds })
      });

      if (response.ok) {
        const statusMap: Record<string, AgentStatus> = await response.json();

        // Update cache and notify subscribers
        for (const [agentId, status] of Object.entries(statusMap)) {
          this.statusCache.set(agentId, status);

          const callbacks = this.subscribers.get(agentId);
          if (callbacks) {
            callbacks.forEach(callback => callback(status));
          }
        }
      }
    } catch (error) {
      // Silently handle errors - components will continue showing cached status
    }
  }

  /**
   * Force refresh for a specific agent (for immediate updates)
   */
  async refreshAgent(agentId: string): Promise<void> {
    try {
      const response = await fetch(`/api/agent-status/${agentId}`);
      if (response.ok) {
        const status: AgentStatus = await response.json();
        this.statusCache.set(agentId, status);

        const callbacks = this.subscribers.get(agentId);
        if (callbacks) {
          callbacks.forEach(callback => callback(status));
        }
      }
    } catch (error) {
      // Silently handle errors
    }
  }
}

// Export singleton instance
export const agentStatusManager = new AgentStatusManager();