import React from 'react';

import { useAgentStatusStore } from '../../../../stores/agentStatusStore';

export interface OnlineStatusIndicatorProps {
  isOnline: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  showLabel?: boolean;
  lastSeen?: Date | string;
  isPublished?: boolean;
}

export function OnlineStatusIndicator({
  isOnline,
  size = 'md',
  className = '',
  showLabel = false,
  lastSeen,
  isPublished = false,
}: OnlineStatusIndicatorProps) {
  const sizeClasses = {
    sm: 'w-2 h-2',
    md: 'w-3 h-3',
    lg: 'w-4 h-4',
  };

  const labelSizeClasses = {
    sm: 'text-[10px]',
    md: 'text-xs',
    lg: 'text-sm',
  };

  const formatLastSeen = (date: Date | string | undefined) => {
    if (!date || isOnline) return null;
    const d = date instanceof Date ? date : new Date(date);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    const minutes = Math.floor(diff / (1000 * 60));

    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  };

  const lastSeenText = formatLastSeen(lastSeen);

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <div className="relative">
        <div
          className={`${sizeClasses[size]} rounded-full transition-all duration-300 ${
            isOnline || isPublished
              ? 'bg-green-500 shadow-sm'
              : 'bg-neutral-400 dark:bg-neutral-500'
          }`}
        />
        {(isOnline || isPublished) && (
          <>
            {/* Pulsing animation ring */}
            <div
              className={`absolute inset-0 ${sizeClasses[size]} rounded-full bg-green-500 animate-ping opacity-75`}
            />
            {/* Breathing glow effect */}
            <div
              className={`absolute inset-0 ${sizeClasses[size]} rounded-full bg-green-400 opacity-40 animate-pulse`}
            />
          </>
        )}
      </div>

      {showLabel && (
        <span
          className={`${labelSizeClasses[size]} font-medium transition-colors duration-300 ${
            isOnline || isPublished
              ? 'text-green-600 dark:text-green-400'
              : 'text-neutral-500 dark:text-neutral-400'
          }`}
        >
          {isOnline ? 'Online' : isPublished ? 'Published' : lastSeenText || 'Offline'}
        </span>
      )}
    </div>
  );
}

// Convenience component for agent cards
export function AgentStatusIndicator({
  agentId,
  size = 'md',
  showLabel = false,
}: {
  agentId: string;
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
}) {
  const status = useAgentStatusStore(state => state.getAgentStatus(agentId));

  React.useEffect(() => {
    if (!agentId) return;

    // Refresh status when component mounts
    useAgentStatusStore.getState().refreshAgent(agentId);
  }, [agentId]);

  // Show indicator when any remote feature is published and reachable
  const hasRemoteFeature =
    status?.remoteMcpEnabled ||
    status?.remotePublicChatEnabled ||
    status?.remoteUserChatEnabled;
  const hasRemoteEndpoint = Boolean(
    status?.tunnelUrl ||
      status?.remotePublicChatUrl ||
      status?.remoteUserChatUrl ||
      status?.remotePublicChatDomain
  );
  const isPublished = Boolean(hasRemoteFeature && hasRemoteEndpoint);

  if (!isPublished) {
    return null;
  }

  const isOnline = Boolean(status?.isOnline);
  const lastHeartbeat =
    status?.lastHeartbeat ? new Date(status.lastHeartbeat) : undefined;

  return (
    <OnlineStatusIndicator
      isOnline={isOnline}
      size={size}
      showLabel={showLabel}
      lastSeen={lastHeartbeat}
      isPublished={isPublished}
    />
  );
}
