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
      return 'bg-blue-900/40 text-blue-200';
    case 'green':
      return 'bg-green-900/40 text-green-200';
    case 'red':
      return 'bg-red-900/40 text-red-200';
    case 'yellow':
      return 'bg-yellow-900/40 text-yellow-200';
    case 'purple':
      return 'bg-purple-900/40 text-purple-200';
    case 'gray':
    default:
      return 'bg-slate-800 text-slate-200';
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
      className={`bg-slate-900/70 rounded-lg border border-slate-700/60 p-6 hover:shadow-lg hover:border-slate-600 transition-all h-[320px] flex flex-col ${className}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-10 h-10 rounded-full flex items-center justify-center ${
              isActive ? 'bg-green-900/40' : 'bg-slate-800'
            }`}
          >
            <div className={`${isActive ? 'text-green-400' : 'text-slate-400'}`}>{icon}</div>
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <h3 className="font-medium text-slate-100">{name}</h3>
              {securityIndicator?.show && (
                <div className="w-4 h-4 text-blue-400" title={securityIndicator.title}>
                  {securityIndicator.icon}
                </div>
              )}
            </div>
            {isActive && <span className="text-xs text-green-400 font-medium">Active</span>}
          </div>
        </div>
        <button
          onClick={actions.delete.onClick}
          className="p-1 hover:bg-red-900/30 rounded text-slate-500 hover:text-red-400"
          title="Delete profile"
        >
          <Trash2 size={14} />
        </button>
      </div>

      {/* Description */}
      <p className="text-sm text-slate-400 mb-4 line-clamp-2">{description || 'No description'}</p>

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
      <div className="space-y-2 mb-4 text-xs text-slate-500 flex-1">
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
          className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-sky-600 hover:bg-sky-700 disabled:bg-sky-800 disabled:opacity-50 text-white rounded-lg transition-colors"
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
          className="flex items-center gap-2 px-3 py-2 bg-slate-800 border border-slate-700 hover:bg-slate-700 hover:border-slate-600 text-slate-300 rounded-lg transition-colors"
          title="Profile Settings"
        >
          <Settings size={16} />
          Settings
        </button>
      </div>
    </div>
  );
}
