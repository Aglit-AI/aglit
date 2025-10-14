import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { Terminal, Timer, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import api from '../../../../hooks/api';

interface ContainerProfile {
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
  command: string;
  duration: string;
  profileId: string;
  folder?: string;
}

interface SessionHistoryTabProps {
  item: ContainerProfile;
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
  const [sessions, setSessions] = useState<SessionHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [sessionsPerPage] = useState(10);

  const activeSessionCount = useMemo(
    () => sessions.filter(session => session.status === 'active').length,
    [sessions]
  );

  const loadSessionHistory = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent === true;

      try {
        if (!silent) {
          setLoading(true);
        }

        // Try to get real container session data from the terminal service
        try {
          const response = await api.call<{ sessions: any[] }>({
            method: 'GET',
            path: `/terminals/profiles/${item.id}/sessions`,
          });

          if (response.sessions) {
            const sessionEntries: SessionHistoryEntry[] = response.sessions.map((session: any) => ({
              id: session.sessionId || session.id,
              status: session.isActive ? 'active' : 'completed',
              startTime: session.createdAt || session.startTime,
              command: session.lastCommand || session.command || 'Container session',
              duration: session.isActive ? 'Current session' : 'Completed',
              profileId: item.id,
              folder: session.workingDirectory || session.folder,
            }));

            setSessions(sessionEntries);
            return;
          }
        } catch (error) {
          console.log('Container session endpoint not available, using fallback data');
        }

        // Fallback: create session entries based on profile state
        const sessionEntries: SessionHistoryEntry[] = [];

        // Add active session if profile is active
        if (item.isActive) {
          sessionEntries.push({
            id: `${item.id}-current`,
            status: 'active',
            startTime: item.lastUsed || new Date().toISOString(),
            command: 'echo "Container session started"',
            duration: 'Active session',
            profileId: item.id,
            folder: '~',
          });
        }

        // Add last used session if available and profile is not currently active
        if (item.lastUsed && !item.isActive) {
          sessionEntries.push({
            id: `${item.id}-last`,
            status: 'completed',
            startTime: item.lastUsed,
            command: 'Previous container session',
            duration: 'Session completed',
            profileId: item.id,
            folder: '~',
          });
        }

        setSessions(sessionEntries);
      } catch (error) {
        console.error('Failed to load session history:', error);
        setSessions([]);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [item.id, item.isActive, item.lastUsed]
  );

  useEffect(() => {
    void loadSessionHistory();
  }, [loadSessionHistory]);

  useEffect(() => {
    if (!item.isActive) {
      return;
    }

    const intervalId = window.setInterval(() => {
      void loadSessionHistory({ silent: true });
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [item.id, item.isActive, loadSessionHistory]);

  const handleCloseAllSessions = async () => {
    try {
      setIsClosingAll(true);
      console.log('Closing all container sessions...');

      // Root Agent ID: root-agent
      await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: 'close_terminal',
            arguments: {
              closeAll: true,
            },
          },
        },
      });

      console.log('✅ All container sessions closed successfully');
      await loadSessionHistory({ silent: true });
    } catch (error) {
      console.error('Failed to close container sessions:', error);
    } finally {
      setIsClosingAll(false);
    }
  };

  const indexOfLastSession = currentPage * sessionsPerPage;
  const indexOfFirstSession = indexOfLastSession - sessionsPerPage;
  const currentSessions = sessions.slice(indexOfFirstSession, indexOfLastSession);
  const totalPages = Math.max(1, Math.ceil(Math.max(sessions.length, 1) / sessionsPerPage));

  const sessionsByFolder = useMemo(() => {
    return currentSessions.reduce(
      (acc, session) => {
        const folder = session.folder || 'Container sessions';
        if (!acc[folder]) {
          acc[folder] = [];
        }
        acc[folder].push(session);
        return acc;
      },
      {} as Record<string, SessionHistoryEntry[]>
    );
  }, [currentSessions]);

  const headerActions = (
    <div className="flex items-center gap-3">
      <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
        {activeSessionCount} active
      </span>
      <button
        onClick={handleCloseAllSessions}
        disabled={isClosingAll || activeSessionCount === 0}
        className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-sm font-medium text-rose-600 transition-colors hover:border-rose-300 hover:bg-rose-100 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 dark:border-rose-500/40 dark:bg-rose-900/20 dark:text-rose-200 dark:hover:border-rose-400/60 dark:hover:bg-rose-900/30 dark:disabled:border-neutral-700 dark:disabled:bg-neutral-800 dark:disabled:text-neutral-600"
      >
        <X size={16} />
        {isClosingAll ? 'Closing…' : 'Close all'}
      </button>
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Session history"
        description="Inspect recent container sessions launched from this profile."
        headerRight={headerActions}
      >
        {loading ? (
          <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
            Loading sessions…
          </div>
        ) : sessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-neutral-200/80 bg-neutral-50/80 px-6 py-10 text-center text-sm text-neutral-500 dark:border-neutral-700/60 dark:bg-neutral-900/30 dark:text-neutral-400">
            <Terminal size={28} />
            <div>
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                No sessions yet
              </div>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                Launch this profile to start tracking container history.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {Object.entries(sessionsByFolder).map(([folder, folderSessions]) => (
              <div key={folder} className="space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-neutral-100 text-base text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                    📁
                  </span>
                  <span className="text-sm font-medium normal-case text-neutral-700 dark:text-neutral-200">
                    {folder}
                  </span>
                </div>

                <div className="space-y-3">
                  {folderSessions.map(session => (
                    <article
                      key={session.id}
                      className="flex flex-col gap-4 rounded-xl border border-neutral-200/70 bg-white/80 p-4 shadow-sm transition-colors hover:border-sky-300 hover:shadow-md dark:border-neutral-700/70 dark:bg-neutral-900/70 dark:hover:border-sky-500/40 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex flex-1 items-start gap-3">
                        <div
                          className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                            session.status === 'active'
                              ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                              : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'
                          }`}
                        >
                          <Terminal className="h-5 w-5" />
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-neutral-800 dark:text-neutral-100">
                            {session.status === 'active' ? 'Active session' : 'Previous session'}
                            {session.status === 'active' && (
                              <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                                Live
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-neutral-500 dark:text-neutral-400">
                            Started {formatRelativeTime(session.startTime)}
                          </div>
                          <div className="font-mono text-sm text-sky-600 dark:text-sky-400">
                            {session.command}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col items-start gap-1 text-sm text-neutral-600 dark:text-neutral-300 sm:items-end">
                        <span className="font-medium text-neutral-800 dark:text-neutral-100">
                          {session.duration}
                        </span>
                        <span className="inline-flex items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                          <Timer size={12} />
                          {session.status === 'active' ? 'Tracking live usage' : 'Session archived'}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            ))}

            {sessions.length > sessionsPerPage ? (
              <div className="flex items-center justify-between gap-3 text-sm text-neutral-500 dark:text-neutral-400">
                <button
                  onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                  disabled={currentPage === 1}
                  className="inline-flex items-center gap-1 rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                >
                  Previous
                </button>
                <span className="text-xs">
                  Page {currentPage} of {Math.max(totalPages, 1)}
                </span>
                <button
                  onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                  disabled={currentPage === totalPages}
                  className="inline-flex items-center gap-1 rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                >
                  Next
                </button>
              </div>
            ) : null}
          </div>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title="Usage overview"
        description="Quick stats that show how heavily this profile is used."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-neutral-700/70 dark:bg-neutral-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Total sessions
            </div>
            <div className="mt-2 text-2xl font-semibold text-neutral-800 dark:text-neutral-100">
              {sessions.length}
            </div>
          </div>
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-neutral-700/70 dark:bg-neutral-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Active sessions
            </div>
            <div className="mt-2 text-2xl font-semibold text-neutral-800 dark:text-neutral-100">
              {activeSessionCount}
            </div>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
