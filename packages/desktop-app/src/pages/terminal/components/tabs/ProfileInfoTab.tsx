import React from 'react';
import { Monitor } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface TerminalProfile {
  id: string;
  name: string;
  description?: string;
  defaultWorkingDirectory?: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
}

interface ProfileInfoTabProps {
  item: TerminalProfile;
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
            <Monitor size={20} className="text-green-500" />
            Profile Information
          </h3>
          <div className={typography.fieldGrid}>
            <div>
              <span className={typography.fieldLabel}>Profile Name:</span>
              <div className={typography.fieldValueEmphasized}>
                {item.name}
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
            <div className={typography.fieldFull}>
              <span className={typography.fieldLabel}>Working Directory:</span>
              <div className={typography.code}>
                {item.defaultWorkingDirectory || '~ (home directory)'}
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

        <div>
          <h3 className={typography.subsectionHeader}>
            Terminal Information
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div className={typography.card}>
              <div className={typography.small}>Shell Type</div>
              <div className={typography.mediumValue}>
                bash
              </div>
            </div>
            <div className={typography.card}>
              <div className={typography.small}>Execution Mode</div>
              <div className={typography.mediumValue}>
                Interactive
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}