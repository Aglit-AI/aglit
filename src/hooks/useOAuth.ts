import { useCallback, useState } from 'react';

import {
  ConnectionsResponse,
  ProvidersResponse,
  RevokeConnectionResponse,
} from '../../shared/types/agent-types';
import { getApiUrl } from '../config/api';
import api from '../services/api';
import { MCPConnection, MCPProvider } from '../types/toolTypes';
import { makeRequest } from '../utils/toolUtils';

// Hook for OAuth management
export function useOAuth() {
  const [connections, setConnections] = useState<MCPConnection[]>([]);
  const [providers, setProviders] = useState<MCPProvider[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConnections = useCallback(async (userId: string) => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(
        `/mcp/auth/connections/${userId}`
      )) as ConnectionsResponse;
      setConnections(response.connections);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest('/providers')) as ProvidersResponse;
      setProviders(response.providers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, []);

  const startAuth = useCallback(async (providerId: string, userId: string): Promise<string> => {
    try {
      setError(null);
      // The MCP auth route redirects directly, so we construct the URL and open it
      const authUrl = getApiUrl(`/mcp/auth/${providerId}?userId=${userId}`);

      // Open in user's default browser (works in both Electron and web)
      if (typeof window !== 'undefined') {
        // Use unified API service to open external URLs
        await api.openExternal(authUrl);
      }

      return authUrl;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    }
  }, []);

  const waitForAuth = useCallback(
    async (providerId: string, userId: string, maxWaitTime: number = 120000): Promise<boolean> => {
      const startTime = Date.now();
      const pollInterval = 2000; // Check every 2 seconds

      return new Promise((resolve, reject) => {
        const checkAuth = async () => {
          try {
            const response = (await makeRequest(
              `/mcp/auth/connections/${userId}`
            )) as ConnectionsResponse;
            const hasConnection = response.connections?.some(
              (conn: MCPConnection) => conn.providerId === providerId
            );

            if (hasConnection) {
              resolve(true);
              return;
            }

            // Check if we've exceeded max wait time
            if (Date.now() - startTime > maxWaitTime) {
              reject(
                new Error(
                  'Authentication timeout - please complete authentication in the browser and try again'
                )
              );
              return;
            }

            // Continue polling
            setTimeout(checkAuth, pollInterval);
          } catch (error) {
            reject(error);
          }
        };

        // Start checking immediately
        checkAuth();
      });
    },
    []
  );

  const revokeConnection = useCallback(
    async (userId: string, providerId: string): Promise<boolean> => {
      try {
        setError(null);
        const response = (await makeRequest(`/mcp/auth/connections/${userId}/${providerId}`, {
          method: 'DELETE',
        })) as RevokeConnectionResponse;
        return response.success;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    connections,
    providers,
    loading,
    error,
    loadConnections,
    loadProviders,
    startAuth,
    waitForAuth,
    revokeConnection,
  };
}
