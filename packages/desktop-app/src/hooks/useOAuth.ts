import { useCallback, useState } from 'react';

import {
  ConnectionsResponse,
  ProvidersResponse,
  RevokeConnectionResponse,
} from '../../shared/types/agent-types';
import api from '../services/api';
import { MCPConnection, MCPProvider } from '../types/toolTypes';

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
      const response = await api.call<ConnectionsResponse>({
        method: 'GET',
        path: `/mcp/auth/connections/${userId}`,
      });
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
      const response = await api.call<ProvidersResponse>({
        method: 'GET',
        path: '/providers',
      });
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
      // TODO: OAuth URL construction should be handled by a dedicated service
      // const authUrl = api.resolveUrl(`/mcp/auth/${providerId}?userId=${userId}`);

      // // Open in user's default browser (works in both Electron and web)
      // if (typeof window !== 'undefined') {
      //   // Use unified API service to open external URLs
      //   await api.openExternal(authUrl);
      // }

      // TODO: Return proper OAuth URL when dedicated service is implemented
      return `http://localhost:8081/mcp/auth/${providerId}?userId=${userId}`;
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
            const response = await api.call<ConnectionsResponse>({
              method: 'GET',
              path: `/mcp/auth/connections/${userId}`,
            });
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
        const response = await api.call<RevokeConnectionResponse>({
          method: 'DELETE',
          path: `/mcp/auth/connections/${userId}/${providerId}`,
        });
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
