import { useCallback, useState } from 'react';

import api from '../services/api';

// Hook for health checking
export function useHealthCheck() {
  const [health, setHealth] = useState<{
    status: string;
    totalProviders: number;
    totalTools: number;
    activeConnections: number;
    recentExecutions: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkHealth = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await api.call<{
        status: string;
        totalProviders: number;
        totalTools: number;
        activeConnections: number;
        recentExecutions: number;
      }>({
        method: 'GET',
        path: '/health',
      });
      setHealth(response);
      return response;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return {
    health,
    loading,
    error,
    checkHealth,
  };
}
