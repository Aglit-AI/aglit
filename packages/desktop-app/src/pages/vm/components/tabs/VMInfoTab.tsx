import React from 'react';
import { Server } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface VMProfile {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  lastUsed?: string;
  isProfile: boolean;
  isActive?: boolean;
  status?: string;
  resources?: {
    cpu: number;
    memory: number;
    vram?: number;
  };
  tags?: Array<{
    id: string;
    name: string;
    color?: string;
  }>;
}

interface VMInfoTabProps {
  item: VMProfile;
}

function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return 'Just now';
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)} minutes ago`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)} hours ago`;

  const days = Math.floor(diffInSeconds / 86400);
  if (days < 7) return `${days} days ago`;
  return date.toLocaleDateString();
}

function formatMemory(mb: number) {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)}GB`;
  }
  return `${mb}MB`;
}

export function VMInfoTab({ item }: VMInfoTabProps) {
  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Server size={20} className="text-purple-500" />
            {item.isProfile ? 'Profile' : 'Instance'} Information
          </h3>
          <div className={typography.fieldGrid}>
            <div>
              <span className={typography.fieldLabel}>Name:</span>
              <div className={typography.fieldValueEmphasized}>
                {item.name}
              </div>
            </div>
            <div>
              <span className={typography.fieldLabel}>Type:</span>
              <div className={typography.fieldValue}>
                {item.isProfile ? 'Profile Template' : 'VM Instance'}
              </div>
            </div>
            <div>
              <span className={typography.fieldLabel}>Created:</span>
              <div className={typography.fieldValue}>
                {new Date(item.createdAt).toLocaleDateString()}
              </div>
            </div>
            <div>
              <span className={typography.fieldLabel}>Last Used:</span>
              <div className={typography.fieldValue}>
                {item.lastUsed ? formatRelativeTime(item.lastUsed) : 'Never'}
              </div>
            </div>
            <div>
              <span className={typography.fieldLabel}>Status:</span>
              <div className={typography.fieldValue}>
                {item.isProfile ? (
                  <span className={typography.status.info}>Template</span>
                ) : item.status === 'running' ? (
                  <span className={typography.status.success}>Running</span>
                ) : item.status === 'paused' ? (
                  <span className={typography.status.warning}>Paused</span>
                ) : (
                  <span className={typography.status.neutral}>Stopped</span>
                )}
              </div>
            </div>
            {item.description && (
              <div className={typography.fieldFull}>
                <span className={typography.fieldLabel}>Description:</span>
                <div className={typography.fieldValue}>
                  {item.description}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Tags */}
        {item.tags && item.tags.length > 0 && (
          <div>
            <h3 className={typography.subsectionHeader}>Tags</h3>
            <div className={typography.tagContainer}>
              {item.tags.map(tag => (
                <span
                  key={tag.id}
                  className={
                    tag.color === 'blue' ? typography.tag.blue :
                    tag.color === 'green' ? typography.tag.green :
                    tag.color === 'yellow' ? typography.tag.yellow :
                    tag.color === 'purple' ? typography.tag.purple :
                    typography.tag.gray
                  }
                >
                  {tag.name}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Basic Resource Info */}
        {item.resources && (
          <div>
            <h3 className={typography.subsectionHeader}>
              Resource Summary
            </h3>
            <div className="grid grid-cols-3 gap-4">
              <div className={typography.card}>
                <div className={typography.small}>CPU Cores</div>
                <div className={typography.mediumValue}>
                  {item.resources.cpu}
                </div>
              </div>
              <div className={typography.card}>
                <div className={typography.small}>Memory</div>
                <div className={typography.mediumValue}>
                  {formatMemory(item.resources.memory)}
                </div>
              </div>
              {item.resources.vram && (
                <div className={typography.card}>
                  <div className={typography.small}>Video RAM</div>
                  <div className={typography.mediumValue}>
                    {formatMemory(item.resources.vram)}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}