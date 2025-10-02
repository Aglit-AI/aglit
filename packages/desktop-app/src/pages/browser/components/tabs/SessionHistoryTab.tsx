import React, { useEffect, useState } from 'react';
import { Clock, Globe, X } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import api from '../../../../hooks/api';

interface BrowserProfile {
  id: string;
  name: string;
  isActive: boolean;
  lastUsed?: string;
  createdAt: string;
}

interface SessionHistoryEntry {
  id: string;
  status: 'active' | 'completed';
  startTime: string;
  url: string;
  profileId: string;
  folder?: string;
  duration: string;
  endTime?: string;
  runtime?: string;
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

function formatDuration(startTime: string, endTime?: string, isActive?: boolean): string {
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : new Date();

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return isActive ? 'Active session' : 'Session completed';
  }

  const diffMs = Math.max(0, end.getTime() - start.getTime());
  const totalSeconds = Math.floor(diffMs / 1000);
  const totalMinutes = Math.floor(totalSeconds / 60);
  const totalHours = Math.floor(totalMinutes / 60);
  const totalDays = Math.floor(totalHours / 24);

  const parts: string[] = [];
  if (totalDays > 0) {
    parts.push(`${totalDays}d`);
  }
  const remainingHours = totalHours % 24;
  if (remainingHours > 0) {
    parts.push(`${remainingHours}h`);
  }
  const remainingMinutes = totalMinutes % 60;
  if (remainingMinutes > 0 && parts.length < 2) {
    parts.push(`${remainingMinutes}m`);
  }

  if (parts.length === 0) {
    parts.push('<1m');
  }

  const label = parts.join(' ');
  return isActive ? `Active for ${label}` : `Completed in ${label}`;
}

export function SessionHistoryTab({ item }: SessionHistoryTabProps) {
  const [sessions, setSessions] = useState<SessionHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [sessionsPerPage] = useState(10);

  useEffect(() => {
    loadSessionHistory();
  }, [item.id, item.isActive]); // Reload when profile changes or becomes active

  const loadSessionHistory = async () => {
    try {
      setLoading(true);

      // Try to get real browser session data from the browser service
      try {
        const response = await api.call<{ sessions: any[] }>({
          method: 'GET',
          path: `/browser-profiles/${item.id}/sessions`
        });

        if (response.sessions) {
          const sessionEntries: SessionHistoryEntry[] = response.sessions.map((session: any) => {
            const status: 'active' | 'completed' = session.status || (session.isActive ? 'active' : 'completed');
            const startTime: string = session.createdAt || session.startTime || new Date().toISOString();
            const endTime: string | undefined = session.endedAt || session.endTime;
            const currentUrl: string = session.currentUrl || session.url || 'https://google.com';

            return {
              id: session.sessionId || session.id,
              status,
              startTime,
              endTime,
              url: currentUrl,
              profileId: item.id,
              folder: session.workingDirectory || session.folder || session.sessionPath || 'Browser Sessions',
              runtime: session.runtime,
              duration: formatDuration(startTime, endTime, status === 'active')
            };
          });

          setSessions(sessionEntries);
          return;
        }
      } catch (error) {
        console.log('Browser session endpoint not available, using fallback data');
      }

      // Fallback: create session entries based on profile state
      const sessionEntries: SessionHistoryEntry[] = [];

      // Add active session if profile is active
      if (item.isActive) {
        sessionEntries.push({
          id: `${item.id}-current`,
          status: 'active',
          startTime: item.lastUsed || new Date().toISOString(),
          url: 'https://google.com', // Default URL from launch
          profileId: item.id,
          folder: 'Browser Sessions',
          duration: formatDuration(item.lastUsed || new Date().toISOString(), undefined, true)
        });
      }

      // Add last used session if available and profile is not currently active
      if (item.lastUsed && !item.isActive) {
        sessionEntries.push({
          id: `${item.id}-last`,
          status: 'completed',
          startTime: item.lastUsed,
          url: 'Previously visited site',
          profileId: item.id,
          folder: 'Browser Sessions',
          duration: formatDuration(item.lastUsed, item.lastUsed, false)
        });
      }

      setSessions(sessionEntries);
    } catch (error) {
      console.error('Failed to load session history:', error);
      setSessions([]);
    } finally {
      setLoading(false);
    }
  };

  const handleCloseAllBrowsers = async () => {
    try {
      setIsClosingAll(true);
      console.log('Closing all browser sessions...');

      // Root Agent ID: root-agent
      await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: 'close_browser',
            arguments: {
              closeAll: true
            }
          }
        }
      });

      console.log('✅ All browser sessions closed successfully');
      await loadSessionHistory();
    } catch (error) {
      console.error('Failed to close browsers:', error);
    } finally {
      setIsClosingAll(false);
    }
  };

  // Pagination logic
  const indexOfLastSession = currentPage * sessionsPerPage;
  const indexOfFirstSession = indexOfLastSession - sessionsPerPage;
  const currentSessions = sessions.slice(indexOfFirstSession, indexOfLastSession);
  const totalPages = Math.ceil(sessions.length / sessionsPerPage);

  // Group sessions by folder for organization
  const sessionsByFolder = currentSessions.reduce((acc, session) => {
    const folder = session.folder || 'Browser Sessions';
    if (!acc[folder]) {
      acc[folder] = [];
    }
    acc[folder].push(session);
    return acc;
  }, {} as Record<string, SessionHistoryEntry[]>);

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <div className="flex justify-between items-center mb-4">
            <h3 className={typography.sectionHeader}>
              <Clock size={20} className="text-purple-500" />
              Session History
            </h3>
            <button
              onClick={handleCloseAllBrowsers}
              disabled={isClosingAll || sessions.filter(s => s.status === 'active').length === 0}
              className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-red-600 hover:text-red-700 disabled:text-neutral-400 disabled:cursor-not-allowed border border-red-300 hover:border-red-400 disabled:border-neutral-300 rounded-lg transition-colors"
            >
              <X size={16} />
              {isClosingAll ? 'Closing...' : 'Close All'}
            </button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-5 h-5 border-2 border-purple-500 border-t-transparent rounded-full animate-spin"></div>
              <span className="ml-2 text-neutral-600 dark:text-neutral-400">Loading sessions...</span>
            </div>
          ) : sessions.length === 0 ? (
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
            <>
              <div className="space-y-4">
                {Object.entries(sessionsByFolder).map(([folder, folderSessions]) => (
                  <div key={folder} className="space-y-3">
                    <h4 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 border-b border-neutral-200 dark:border-neutral-700 pb-1">
                      📁 {folder}
                    </h4>
                    {folderSessions.map(session => (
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
                            <div className="mt-1 text-sm text-blue-600 dark:text-blue-400 font-mono">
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
                ))}
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex justify-center items-center gap-2 mt-6">
                  <button
                    onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                    disabled={currentPage === 1}
                    className="px-3 py-2 text-sm border border-neutral-300 dark:border-neutral-600 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-neutral-50 dark:hover:bg-neutral-800"
                  >
                    Previous
                  </button>

                  <span className="px-3 py-2 text-sm text-neutral-600 dark:text-neutral-400">
                    Page {currentPage} of {totalPages}
                  </span>

                  <button
                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                    disabled={currentPage === totalPages}
                    className="px-3 py-2 text-sm border border-neutral-300 dark:border-neutral-600 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-neutral-50 dark:hover:bg-neutral-800"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Usage Statistics
          </h3>
          <div className="grid grid-cols-3 gap-4">
            <div className={typography.card}>
              <div className={typography.small}>Total Sessions</div>
              <div className={typography.largeValue}>
                {sessions.length}
              </div>
            </div>
            <div className={typography.card}>
              <div className={typography.small}>Active Sessions</div>
              <div className={typography.largeValue}>
                {sessions.filter(s => s.status === 'active').length}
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
