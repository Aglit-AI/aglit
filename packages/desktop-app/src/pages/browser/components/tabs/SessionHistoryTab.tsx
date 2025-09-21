import React from 'react';
import { Clock, Globe } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface BrowserProfile {
  id: string;
  name: string;
  isActive: boolean;
  lastUsed?: string;
  createdAt: string;
}

interface SessionHistoryTabProps {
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

export function SessionHistoryTab({ item }: SessionHistoryTabProps) {
  // Mock session data - in a real implementation, this would come from the backend
  const sessions = [
    ...(item.isActive ? [{
      id: 'current',
      status: 'active' as const,
      startTime: new Date().toISOString(),
      url: 'https://example.com',
      duration: 'Current session'
    }] : []),
    ...(item.lastUsed ? [{
      id: 'last',
      status: 'completed' as const,
      startTime: item.lastUsed,
      url: 'https://google.com',
      duration: '2h 15m'
    }] : [])
  ];

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Clock size={20} className="text-purple-500" />
            Session History
          </h3>

          {sessions.length === 0 ? (
            <div className={typography.emptyState.container}>
              <Clock className={typography.emptyState.icon} />
              <h4 className={typography.emptyState.title}>
                No Sessions Yet
              </h4>
              <p className={typography.emptyState.description}>
                This browser profile has not been used yet. Launch it to start your first session.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sessions.map(session => (
                <div
                  key={session.id}
                  className={typography.cardBordered}
                >
                  <div className="flex items-center gap-4">
                    <div className={`p-2 rounded-lg ${
                      session.status === 'active'
                        ? 'bg-green-100 dark:bg-green-900/20'
                        : 'bg-neutral-100 dark:bg-neutral-800'
                    }`}>
                      <Globe className={`w-5 h-5 ${
                        session.status === 'active'
                          ? 'text-green-600 dark:text-green-400'
                          : 'text-neutral-600 dark:text-neutral-400'
                      }`} />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={typography.fieldValueEmphasized}>
                          {session.status === 'active' ? 'Active Session' : 'Previous Session'}
                        </span>
                        {session.status === 'active' && (
                          <span className={`px-2 py-1 rounded-full text-xs font-medium ${typography.tag.green}`}>
                            Live
                          </span>
                        )}
                      </div>
                      <div className={`${typography.small} mt-1`}>
                        Started {formatRelativeTime(session.startTime)}
                      </div>
                      <div className={`${typography.codeInline} mt-1`}>
                        {session.url}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className={typography.fieldValueEmphasized}>
                        {session.duration}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Usage Statistics
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div className={typography.card}>
              <div className={typography.small}>Total Sessions</div>
              <div className={typography.largeValue}>
                {sessions.length}
              </div>
            </div>
            <div className={typography.card}>
              <div className={typography.small}>Current Status</div>
              <div className={typography.mediumValue}>
                {item.isActive ? (
                  <span className={typography.status.success}>Active</span>
                ) : (
                  <span className={typography.status.neutral}>Inactive</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}