import { useState, useEffect, useCallback } from 'react';
import api from '../services/api';

interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat: string | null;
}

export function useAgentRemoteStatus(agentId: string) {
  const [isOnline, setIsOnline] = useState(false);
  const [lastHeartbeat, setLastHeartbeat] = useState<string | null>(null);
  const [isMonitoring, setIsMonitoring] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const status = await api.call<AgentStatus>({
        method: 'GET',
        path: `/agents/${agentId}/status`
      });
      setIsOnline(status.isOnline);
      setLastHeartbeat(status.lastHeartbeat);
    } catch (error) {
      console.error('Failed to fetch agent status:', error);
      setIsOnline(false);
      setLastHeartbeat(null);
    }
  }, [agentId]);

  const startMonitoring = useCallback(() => {
    setIsMonitoring(true);
  }, []);

  const stopMonitoring = useCallback(() => {
    setIsMonitoring(false);
  }, []);

  useEffect(() => {
    if (!isMonitoring) return;

    // Fetch initial status
    fetchStatus();

    // Set up polling interval
    const interval = setInterval(fetchStatus, 5000); // Poll every 5 seconds

    return () => {
      clearInterval(interval);
    };
  }, [isMonitoring, fetchStatus]);

  return {
    isOnline,
    lastHeartbeat,
    startMonitoring,
    stopMonitoring,
    isMonitoring
  };
}