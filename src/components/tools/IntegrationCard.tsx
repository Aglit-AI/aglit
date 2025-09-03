import React from 'react';

import { AlertCircle, CheckCircle, ExternalLink, Plus, Settings } from 'lucide-react';

import { ToolCard } from './ui';

interface Integration {
  id: string;
  name: string;
  description: string;
  icon: React.ReactNode;
  status: 'available' | 'connected' | 'error';
  toolCount?: number;
  lastConnected?: string;
}

interface IntegrationCardProps {
  integration: Integration;
  onConnect?: (integrationId: string) => void;
  onConfigure?: (integrationId: string) => void;
  onDisconnect?: (integrationId: string) => void;
}

export function IntegrationCard({
  integration,
  onConnect,
  onConfigure,
  onDisconnect,
}: IntegrationCardProps) {
  const getStatusIcon = () => {
    switch (integration.status) {
      case 'connected':
        return <CheckCircle className="w-4 h-4 text-green-600" />;
      case 'error':
        return <AlertCircle className="w-4 h-4 text-red-600" />;
      default:
        return null;
    }
  };

  const getStatusText = () => {
    switch (integration.status) {
      case 'connected':
        return `Connected • ${integration.toolCount || 0} tools`;
      case 'error':
        return 'Connection error';
      default:
        return 'Available';
    }
  };

  const getStatusColor = () => {
    switch (integration.status) {
      case 'connected':
        return 'text-green-600 dark:text-green-400';
      case 'error':
        return 'text-red-600 dark:text-red-400';
      default:
        return 'text-warm-500 dark:text-dark-surface-500';
    }
  };

  return (
    <ToolCard hoverable className="p-4">
      <div className="flex items-start justify-between">
        <div className="flex items-start space-x-3 flex-1 min-w-0">
          <div className="flex-shrink-0 mt-0.5">{integration.icon}</div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center space-x-2 mb-1">
              <h4 className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 truncate">
                {integration.name}
              </h4>
              {getStatusIcon()}
            </div>

            <p className="text-xs text-warm-600 dark:text-dark-surface-600 line-clamp-2 mb-2">
              {integration.description}
            </p>

            <div className="flex items-center justify-between">
              <span className={`text-xs ${getStatusColor()}`}>{getStatusText()}</span>

              {integration.lastConnected && integration.status === 'connected' && (
                <span className="text-xs text-warm-400 dark:text-dark-surface-500">
                  {integration.lastConnected}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-col space-y-2 ml-3">
          {integration.status === 'available' && (
            <button
              onClick={() => onConnect?.(integration.id)}
              className="inline-flex items-center space-x-1 px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors"
            >
              <Plus className="w-3 h-3" />
              <span>Connect</span>
            </button>
          )}

          {integration.status === 'connected' && (
            <>
              <button
                onClick={() => onConfigure?.(integration.id)}
                className="inline-flex items-center space-x-1 px-3 py-1.5 text-xs bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-md transition-colors"
              >
                <Settings className="w-3 h-3" />
                <span>Configure</span>
              </button>
              <button
                onClick={() => onDisconnect?.(integration.id)}
                className="inline-flex items-center space-x-1 px-3 py-1.5 text-xs bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/30 text-red-700 dark:text-red-400 rounded-md transition-colors"
              >
                <span>Disconnect</span>
              </button>
            </>
          )}

          {integration.status === 'error' && (
            <>
              <button
                onClick={() => onConnect?.(integration.id)}
                className="inline-flex items-center space-x-1 px-3 py-1.5 text-xs bg-yellow-100 dark:bg-yellow-900/20 hover:bg-yellow-200 dark:hover:bg-yellow-900/30 text-yellow-700 dark:text-yellow-600 rounded-md transition-colors"
              >
                <span>Reconnect</span>
              </button>
            </>
          )}
        </div>
      </div>
    </ToolCard>
  );
}
