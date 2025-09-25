import { useCallback, useEffect, useState } from 'react';
import api from './api';

interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat: string | null;
  remoteAccessEnabled: boolean;
  remoteAccessDomain: string | null;
  tunnelStatus: string | null;
  isActive: boolean;
  trycloudflareUrl: string | null;
}

export function useAgentRemoteStatus(agentId: string) {
  const [isOnline, setIsOnline] = useState(false);
  const [lastHeartbeat, setLastHeartbeat] = useState<string | null>(null);
  const [remoteAccessEnabled, setRemoteAccessEnabled] = useState(false);
  const [remoteAccessDomain, setRemoteAccessDomain] = useState<string | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<string | null>(null);
  const [isActive, setIsActive] = useState(false);
  const [trycloudflareUrl, setTrycloudflareUrl] = useState<string | null>(null);
  const [isMonitoring, setIsMonitoring] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const status = await api.call<AgentStatus>({
        method: 'GET',
        path: `/agents/${agentId}/status`
      });
      setIsOnline(status.isOnline);
      setLastHeartbeat(status.lastHeartbeat);
      setRemoteAccessEnabled(status.remoteAccessEnabled);
      setRemoteAccessDomain(status.remoteAccessDomain);
      setTunnelStatus(status.tunnelStatus);
      setIsActive(status.isActive);
      setTrycloudflareUrl(status.trycloudflareUrl);
    } catch (error) {
      console.error('Failed to fetch agent status:', error);
      setIsOnline(false);
      setLastHeartbeat(null);
      setRemoteAccessEnabled(false);
      setRemoteAccessDomain(null);
      setTunnelStatus(null);
      setIsActive(false);
      setTrycloudflareUrl(null);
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
    remoteAccessEnabled,
    remoteAccessDomain,
    tunnelStatus,
    isActive,
    trycloudflareUrl,
    startMonitoring,
    stopMonitoring,
    isMonitoring
  };
}
