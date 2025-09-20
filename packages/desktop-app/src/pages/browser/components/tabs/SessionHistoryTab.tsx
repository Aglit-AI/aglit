import React from 'react';
import { Clock, Globe } from 'lucide-react';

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
    <div className="p-6">
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2">
            <Clock size={20} className="text-purple-500" />
            Session History
          </h3>

          {sessions.length === 0 ? (
            <div className="text-center py-12">
              <Clock className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
              <h4 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                No Sessions Yet
              </h4>
              <p className="text-neutral-600 dark:text-neutral-400">
                This browser profile has not been used yet. Launch it to start your first session.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sessions.map(session => (
                <div
                  key={session.id}
                  className="flex items-center gap-4 p-4 border border-neutral-200 dark:border-neutral-700 rounded-lg"
                >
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
                      <span className="font-medium text-neutral-900 dark:text-neutral-100">
                        {session.status === 'active' ? 'Active Session' : 'Previous Session'}
                      </span>
                      {session.status === 'active' && (
                        <span className="px-2 py-1 bg-green-100 dark:bg-green-900/20 text-green-600 dark:text-green-400 text-xs rounded-full">
                          Live
                        </span>
                      )}
                    </div>
                    <div className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
                      Started {formatRelativeTime(session.startTime)}
                    </div>
                    <div className="text-xs text-neutral-500 dark:text-neutral-500 mt-1 font-mono">
                      {session.url}
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      {session.duration}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
            Usage Statistics
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
              <div className="text-sm text-neutral-600 dark:text-neutral-400">Total Sessions</div>
              <div className="text-2xl font-semibold text-neutral-900 dark:text-neutral-100 mt-1">
                {sessions.length}
              </div>
            </div>
            <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
              <div className="text-sm text-neutral-600 dark:text-neutral-400">Current Status</div>
              <div className="text-lg font-medium mt-1">
                {item.isActive ? (
                  <span className="text-green-600 dark:text-green-400">Active</span>
                ) : (
                  <span className="text-neutral-500">Inactive</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}