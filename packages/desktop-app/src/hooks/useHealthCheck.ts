import { useCallback, useState } from 'react';

import { makeRequest } from '../utils/toolUtils';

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
      const response = (await makeRequest('/health')) as {
        status: string;
        totalProviders: number;
        totalTools: number;
        activeConnections: number;
        recentExecutions: number;
      };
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
