import React, { useState, useEffect } from 'react';
import { Link, ExternalLink, Trash2, Plus, CheckCircle, AlertCircle } from 'lucide-react';
import { mcpIntegrationService, MCPConnection, MCPProvider } from '../services/mcpIntegrationService';

interface OAuthManagerProps {
  userId: string;
  onConnectionChange?: (connections: MCPConnection[]) => void;
}

export function OAuthManager({ userId, onConnectionChange }: OAuthManagerProps) {
  const [connections, setConnections] = useState<MCPConnection[]>([]);
  const [providers, setProviders] = useState<MCPProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadData();
  }, [userId]);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      
      const [connectionsData, providersData] = await Promise.all([
        mcpIntegrationService.getUserConnections(userId),
        mcpIntegrationService.getProviders()
      ]);
      
      setConnections(connectionsData);
      setProviders(providersData);
      onConnectionChange?.(connectionsData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load connections');
    } finally {
      setLoading(false);
    }
  };

  const handleConnect = async (providerId: string) => {
    try {
      const authUrl = await mcpIntegrationService.startAuth(providerId, userId);
      
      // Open OAuth flow in a new window
      const popup = window.open(
        authUrl, 
        'oauth', 
        'width=500,height=600,scrollbars=yes,resizable=yes'
      );

      // Listen for OAuth completion
      const handleMessage = (event: any) => {
        if (event.data.type === 'oauth-success') {
          popup?.close();
          loadData(); // Reload connections
          window.removeEventListener('message', handleMessage);
        } else if (event.data.type === 'oauth-error') {
          popup?.close();
          setError(event.data.error);
          window.removeEventListener('message', handleMessage);
        }
      };

      window.addEventListener('message', handleMessage);

      // Handle popup closed manually
      const checkClosed = window.setInterval(() => {
        if (popup?.closed) {
          window.clearInterval(checkClosed);
          window.removeEventListener('message', handleMessage);
          // Reload connections in case auth was successful
          setTimeout(() => loadData(), 1000);
        }
      }, 1000);
      
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start authentication');
    }
  };

  const handleDisconnect = async (providerId: string) => {
    if (!window.confirm('Are you sure you want to disconnect this account?')) {
      return;
    }

    try {
      const success = await mcpIntegrationService.revokeConnection(userId, providerId);
      if (success) {
        await loadData();
      } else {
        setError('Failed to disconnect account');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect account');
    }
  };

  const getProviderInfo = (providerId: string) => {
    return providers.find(p => p.id === providerId);
  };

  const isConnected = (providerId: string) => {
    return connections.some(c => c.providerId === providerId);
  };

  const getProviderIcon = (providerId: string) => {
    switch (providerId) {
      case 'google':
        return '📧'; // Gmail icon
      case 'microsoft':
        return '📮'; // Outlook icon
      default:
        return '🔗';
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent-yellow"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Link size={20} />
        <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
          Connected Accounts
        </h3>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 flex items-center gap-2">
          <AlertCircle size={16} className="text-red-600 dark:text-red-400" />
          <span className="text-sm text-red-700 dark:text-red-300">{error}</span>
        </div>
      )}

      <div className="space-y-3">
        {providers.map(provider => {
          const connection = connections.find(c => c.providerId === provider.id);
          const connected = !!connection;

          return (
            <div
              key={provider.id}
              className="p-4 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-cream-50 dark:bg-dark-surface-200"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="text-2xl">{getProviderIcon(provider.id)}</span>
                  <div>
                    <h4 className="font-medium text-warm-900 dark:text-dark-bg-800">
                      {provider.name}
                    </h4>
                    {connected ? (
                      <div className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
                        <CheckCircle size={14} />
                        Connected since {new Date(connection.createdAt).toLocaleDateString()}
                      </div>
                    ) : (
                      <div className="text-sm text-warm-600 dark:text-dark-surface-600">
                        Not connected
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {connected ? (
                    <button
                      onClick={() => handleDisconnect(provider.id)}
                      className="px-3 py-1.5 rounded-md bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/50 transition-colors flex items-center gap-1 text-sm"
                    >
                      <Trash2 size={14} />
                      Disconnect
                    </button>
                  ) : (
                    <button
                      onClick={() => handleConnect(provider.id)}
                      className="px-3 py-1.5 rounded-full bg-gradient-to-r from-[#1A1A1A] to-[#333] text-white shadow-md hover:shadow-lg transition transform hover:-translate-y-0.5 flex items-center gap-1 text-sm"
                    >
                      <Plus size={14} />
                      Connect
                    </button>
                  )}
                </div>
              </div>

              {provider.scopes.length > 0 && (
                <div className="mt-3 pt-3 border-t border-warm-200 dark:border-dark-surface-300">
                  <div className="text-xs text-warm-600 dark:text-dark-surface-600 mb-1">
                    Permissions:
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {provider.scopes.slice(0, 3).map(scope => {
                      const scopeName = scope.split('/').pop()?.split('.').pop() || scope;
                      return (
                        <span
                          key={scope}
                          className="px-2 py-0.5 rounded text-xs bg-warm-200 dark:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700"
                        >
                          {scopeName}
                        </span>
                      );
                    })}
                    {provider.scopes.length > 3 && (
                      <span className="px-2 py-0.5 rounded text-xs bg-warm-200 dark:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700">
                        +{provider.scopes.length - 3} more
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {providers.length === 0 && (
        <div className="text-center py-8">
          <div className="text-warm-600 dark:text-dark-surface-600 mb-2">
            No OAuth providers configured
          </div>
          <div className="text-sm text-warm-500 dark:text-dark-surface-500">
            Configure Google or Microsoft OAuth credentials to enable integrations
          </div>
        </div>
      )}

      <div className="text-xs text-warm-500 dark:text-dark-surface-500 p-3 bg-warm-100 dark:bg-dark-surface-100 rounded-lg">
        <div className="flex items-center gap-1 mb-1">
          <ExternalLink size={12} />
          <span className="font-medium">How it works:</span>
        </div>
        <p>
          Connecting your accounts allows AI tools to interact with your Google and Microsoft services
          securely. Your credentials are encrypted and never stored permanently.
        </p>
      </div>
    </div>
  );
}
