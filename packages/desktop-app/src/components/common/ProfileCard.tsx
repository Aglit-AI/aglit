import React from 'react';
import { Calendar, ExternalLink, Settings, Trash2 } from 'lucide-react';

export interface ProfileTag {
  id: string;
  name: string;
  color: 'blue' | 'green' | 'red' | 'yellow' | 'purple' | 'gray';
}

export interface ProfileCardMetadata {
  createdAt: string;
  lastUsed?: string;
  additionalInfo?: { icon: React.ReactNode; text: string };
}

export interface ProfileCardActions {
  launch: {
    label: string;
    icon: React.ReactNode;
    onClick: () => void;
    isLoading?: boolean;
    loadingText?: string;
  };
  settings: {
    onClick: () => void;
  };
  delete: {
    onClick: () => void;
  };
}

export interface ProfileCardProps {
  id: string;
  name: string;
  description?: string;
  icon: React.ReactNode;
  isActive?: boolean;
  metadata: ProfileCardMetadata;
  actions: ProfileCardActions;
  tags?: ProfileTag[];
  onTagClick?: (tag: ProfileTag) => void;
  securityIndicator?: {
    show: boolean;
    icon: React.ReactNode;
    title: string;
  };
  className?: string;
}

const formatRelativeTime = (dateString: string) => {
  const date = new Date(dateString);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));

  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return date.toLocaleDateString();
};

const getTagColorClasses = (color: ProfileTag['color']) => {
  switch (color) {
    case 'blue':
      return 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200';
    case 'green':
      return 'bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200';
    case 'red':
      return 'bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200';
    case 'yellow':
      return 'bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200';
    case 'purple':
      return 'bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200';
    case 'gray':
    default:
      return 'bg-gray-100 dark:bg-gray-900 text-gray-800 dark:text-gray-200';
  }
};

export function ProfileCard({
  id,
  name,
  description,
  icon,
  isActive = false,
  metadata,
  actions,
  tags,
  onTagClick,
  securityIndicator,
  className = '',
}: ProfileCardProps) {
  return (
    <div
      className={`bg-white dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700 p-6 hover:shadow-lg transition-shadow h-[320px] flex flex-col ${className}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-10 h-10 rounded-full flex items-center justify-center ${
              isActive
                ? 'bg-green-100 dark:bg-green-900'
                : 'bg-neutral-100 dark:bg-neutral-700'
            }`}
          >
            <div
              className={`${
                isActive
                  ? 'text-green-600 dark:text-green-400'
                  : 'text-neutral-600 dark:text-neutral-400'
              }`}
            >
              {icon}
            </div>
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <h3 className="font-medium text-neutral-900 dark:text-neutral-100">
                {name}
              </h3>
              {securityIndicator?.show && (
                <div
                  className="w-4 h-4 text-blue-500"
                  title={securityIndicator.title}
                >
                  {securityIndicator.icon}
                </div>
              )}
            </div>
            {isActive && (
              <span className="text-xs text-green-600 dark:text-green-400 font-medium">
                Active
              </span>
            )}
          </div>
        </div>
        <button
          onClick={actions.delete.onClick}
          className="p-1 hover:bg-red-50 dark:hover:bg-red-900/20 rounded text-neutral-400 hover:text-red-600 dark:hover:text-red-400"
          title="Delete profile"
        >
          <Trash2 size={14} />
        </button>
      </div>

      {/* Description */}
      <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4 line-clamp-2">
        {description || 'No description'}
      </p>

      {/* Tags */}
      {tags && tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-4">
          {tags.map(tag => (
            <button
              key={tag.id}
              onClick={() => onTagClick?.(tag)}
              className={`text-xs px-2 py-1 rounded-full font-medium hover:opacity-80 transition-opacity ${getTagColorClasses(tag.color)}`}
              title={`Filter by ${tag.name}`}
            >
              {tag.name}
            </button>
          ))}
        </div>
      )}

      {/* Metadata */}
      <div className="space-y-2 mb-4 text-xs text-neutral-500 dark:text-neutral-500 flex-1">
        <div className="flex items-center gap-2">
          <Calendar size={12} />
          Created {formatRelativeTime(metadata.createdAt)}
        </div>
        {metadata.lastUsed && (
          <div className="flex items-center gap-2">
            <ExternalLink size={12} />
            Last used {formatRelativeTime(metadata.lastUsed)}
          </div>
        )}
        {metadata.additionalInfo && (
          <div className="flex items-center gap-2">
            {metadata.additionalInfo.icon}
            <span className="truncate">{metadata.additionalInfo.text}</span>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex gap-2 mt-auto">
        <button
          onClick={actions.launch.onClick}
          disabled={actions.launch.isLoading}
          className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-400 text-white rounded-lg transition-colors"
        >
          {actions.launch.isLoading ? (
            <>
              <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
              {actions.launch.loadingText || 'Loading...'}
            </>
          ) : (
            <>
              {actions.launch.icon}
              {actions.launch.label}
            </>
          )}
        </button>
        <button
          onClick={actions.settings.onClick}
          className="flex items-center gap-2 px-3 py-2 bg-white dark:bg-neutral-700 border border-neutral-300 dark:border-neutral-600 hover:bg-neutral-50 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-300 rounded-lg transition-colors"
          title="Profile Settings"
        >
          <Settings size={16} />
          Settings
        </button>
      </div>
    </div>
  );
}