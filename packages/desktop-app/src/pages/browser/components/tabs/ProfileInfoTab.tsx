import React from 'react';
import { Monitor } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface BrowserProfile {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt: string;
  lastUsed?: string;
}

interface ProfileInfoTabProps {
  item: BrowserProfile;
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

export function ProfileInfoTab({ item }: ProfileInfoTabProps) {
  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Monitor size={20} className="text-blue-500" />
            Profile Information
          </h3>
          <div className={typography.fieldGrid}>
            <div>
              <span className={typography.fieldLabel}>Created:</span>
              <div className={typography.fieldValue}>
                {formatRelativeTime(item.createdAt)}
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
                {item.isActive ? (
                  <span className={typography.status.success}>Active</span>
                ) : (
                  <span className={typography.status.neutral}>Inactive</span>
                )}
              </div>
            </div>
            <div>
              <span className={typography.fieldLabel}>Profile ID:</span>
              <div className="text-sm text-neutral-600 dark:text-neutral-400 font-mono">
                {item.id}
              </div>
            </div>
          </div>
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Description
          </h3>
          <div className={typography.card}>
            <p className={typography.body}>
              {item.description || 'No description provided for this browser profile.'}
            </p>
          </div>
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Browser Configuration
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div className={typography.card}>
              <div className={typography.small}>Session Type</div>
              <div className={typography.mediumValue}>
                Automated
              </div>
            </div>
            <div className={typography.card}>
              <div className={typography.small}>Browser Engine</div>
              <div className={typography.mediumValue}>
                Chromium
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}