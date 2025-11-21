import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { History as HistoryIcon, Terminal, Timer, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Dialog } from '../../../../components/Dialog';
import type { SessionScreenCard } from '../../../../components/ToolActivityPanel';
import { SessionLiveStreamPreview } from '../../../../components/session-viewer/live-stream/SessionLiveStreamPreview';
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
  lastActivity?: string;
  shell?: string;
  closable: boolean;
  historyAvailable: boolean;
}

interface SessionHistoryTabProps {
  item: ContainerProfile;
}

interface TerminalCommandHistoryEntry {
  id: string;
  timestamp: number;
  command: string;
  workingDirectory: string;
  exitCode?: number;
  output?: string;
  error?: string;
  duration?: number;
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
  const sessionsPerPage = 3;
  const [closingSessions, setClosingSessions] = useState<Set<string>>(new Set());
  const [showHistoryDialog, setShowHistoryDialog] = useState(false);
  const [historySessionId, setHistorySessionId] = useState<string | null>(null);
  const [historyEntries, setHistoryEntries] = useState<TerminalCommandHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const commandHistoryCache = useRef<Map<string, TerminalCommandHistoryEntry[]>>(new Map());
  const [commandSummaries, setCommandSummaries] = useState<Record<string, string>>({});

  const activeSessionCount = useMemo(
    () => sessions.filter(session => session.status === 'active').length,
    [sessions]
  );

  const activeClosableSessions = useMemo(
    () => sessions.filter(session => session.status === 'active' && session.closable),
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
            const sessionEntries: SessionHistoryEntry[] = response.sessions
              .map((session: any) => {
                const createdAt =
                  session.createdAt || session.startTime || new Date().toISOString();
                const lastActivity = session.lastActivity || createdAt;
                const commandHistory = Array.isArray(session.commandHistory)
                  ? session.commandHistory
                  : [];
                const lastCommandEntry = commandHistory.length
                  ? commandHistory[commandHistory.length - 1]
                  : null;

                const status: SessionHistoryEntry['status'] = session.isActive
                  ? 'active'
                  : 'completed';

                return {
                  id: session.sessionId || session.id,
                  status,
                  startTime: createdAt,
                  command:
                    session.lastCommand ||
                    session.command ||
                    lastCommandEntry?.command ||
                    'Container session',
                  duration: session.isActive ? 'Active session' : 'Session completed',
                  profileId: session.profileId || item.id,
                  folder: session.workingDirectory || session.folder,
                  lastActivity,
                  shell: session.shell,
                  closable: true,
                  historyAvailable: true,
                };
              })
              .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime());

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
            status: 'active' as SessionHistoryEntry['status'],
            startTime: item.lastUsed || new Date().toISOString(),
            command: 'echo "Container session started"',
            duration: 'Active session',
            profileId: item.id,
            folder: '~',
            lastActivity: item.lastUsed,
            shell: undefined,
            closable: false,
            historyAvailable: false,
          });
        }

        // Add last used session if available and profile is not currently active
        if (item.lastUsed && !item.isActive) {
          sessionEntries.push({
            id: `${item.id}-last`,
            status: 'completed' as SessionHistoryEntry['status'],
            startTime: item.lastUsed,
            command: 'Previous container session',
            duration: 'Session completed',
            profileId: item.id,
            folder: '~',
            lastActivity: item.lastUsed,
            shell: undefined,
            closable: false,
            historyAvailable: false,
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

  useEffect(() => {
    setCommandSummaries(prev => {
      let changed = false;
      const next = { ...prev };
      for (const session of sessions) {
        if (!next[session.id]) {
          next[session.id] = session.command || 'Terminal session';
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [sessions]);

  useEffect(() => {
    let cancelled = false;
    const fetchHistories = async () => {
      const pending = sessions.filter(
        session => session.historyAvailable && !commandHistoryCache.current.has(session.id)
      );

      if (!pending.length) {
        return;
      }

      for (const session of pending) {
        try {
          const response = await api.call<{ history?: TerminalCommandHistoryEntry[] } | null>({
            method: 'GET',
            path: '/terminal/sessions/:sessionId/history',
            params: { sessionId: session.id },
          });

          if (cancelled) {
            return;
          }

          const entries = Array.isArray(response?.history) ? response!.history : [];
          commandHistoryCache.current.set(session.id, entries);

          const summaryText =
            entries.length > 0
              ? entries
                  .slice(-8)
                  .map(entry => {
                    const command = entry.command || '';
                    const cwd = entry.workingDirectory ? ` (${entry.workingDirectory})` : '';
                    return `$ ${command}${cwd}`;
                  })
                  .join('\n')
              : session.command || 'Terminal session';

          setCommandSummaries(prev => {
            if (prev[session.id] === summaryText) {
              return prev;
            }
            return { ...prev, [session.id]: summaryText };
          });
        } catch (error) {
          if (!cancelled) {
            console.error(`Failed to prefetch command history for ${session.id}:`, error);
          }
        }
      }
    };

    void fetchHistories();

    return () => {
      cancelled = true;
    };
  }, [sessions]);

  const handleCloseSession = useCallback(
    async (sessionId: string) => {
      setClosingSessions(prev => {
        const next = new Set(prev);
        next.add(sessionId);
        return next;
      });

      try {
        await api.call({
          method: 'DELETE',
          path: '/terminal/sessions/:sessionId',
          params: { sessionId },
        });
        await loadSessionHistory({ silent: true });
      } catch (error) {
        console.error(`Failed to close container session ${sessionId}:`, error);
      } finally {
        setClosingSessions(prev => {
          const next = new Set(prev);
          next.delete(sessionId);
          return next;
        });
      }
    },
    [loadSessionHistory]
  );

  const handleCloseAllSessions = useCallback(async () => {
    const sessionIds = activeClosableSessions.map(session => session.id);
    if (!sessionIds.length) {
      return;
    }

    setIsClosingAll(true);
    setClosingSessions(prev => {
      const next = new Set(prev);
      sessionIds.forEach(id => next.add(id));
      return next;
    });

    try {
      await Promise.all(
        sessionIds.map(sessionId =>
          api
            .call({
              method: 'DELETE',
              path: '/terminal/sessions/:sessionId',
              params: { sessionId },
            })
            .catch(error => {
              console.error(`Failed to close container session ${sessionId}:`, error);
            })
        )
      );
      await loadSessionHistory({ silent: true });
    } finally {
      setIsClosingAll(false);
      setClosingSessions(prev => {
        const next = new Set(prev);
        sessionIds.forEach(id => next.delete(id));
        return next;
      });
    }
  }, [activeClosableSessions, loadSessionHistory]);

  const handleViewHistory = useCallback(async (sessionId: string) => {
    if (!sessionId) {
      return;
    }

    setHistorySessionId(sessionId);
    setShowHistoryDialog(true);
    setHistoryError(null);

    const cached = commandHistoryCache.current.get(sessionId) ?? null;
    if (cached) {
      setHistoryEntries(cached);
      setHistoryLoading(false);
      return;
    }

    setHistoryEntries([]);
    setHistoryLoading(true);

    try {
      const response = await api.call<{ history?: TerminalCommandHistoryEntry[] } | null>({
        method: 'GET',
        path: '/terminal/sessions/:sessionId/history',
        params: { sessionId },
      });

      const entries = Array.isArray(response?.history) ? response!.history : [];
      commandHistoryCache.current.set(sessionId, entries);
      setHistoryEntries(entries);
    } catch (error) {
      console.error(`Failed to load command history for ${sessionId}:`, error);
      setHistoryError('Failed to load session history.');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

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
        disabled={isClosingAll || activeClosableSessions.length === 0}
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
        <div className="min-h-[450px]">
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
                    {folderSessions.map(session => {
                      const isHistoryInteractive = session.historyAvailable;
                      const summaryText =
                        commandSummaries[session.id] ?? session.command ?? 'Terminal session';
                      const streamCard: SessionScreenCard = {
                        id: `${session.id}-terminal-preview`,
                        title:
                          session.status === 'active'
                            ? 'Active Terminal Session'
                            : 'Terminal Session Replay',
                        subtitle: session.folder ?? '~',
                        kind: 'terminal',
                        status: session.status === 'active' ? 'running' : 'done',
                        timestamp: new Date(session.startTime || Date.now()),
                        description: session.duration,
                        media: {
                          kind: 'text',
                          text: summaryText,
                          format: 'ansi',
                          metadata: {
                            sessionId: session.id,
                            terminalSessionId: session.id,
                          },
                        },
                        streamId: `${session.id}:terminal`,
                        sessionId: session.id,
                        lastUpdatedAt: session.lastActivity
                          ? new Date(session.lastActivity).getTime()
                          : undefined,
                        isLive: session.status === 'active',
                      };

                      return (
                        <article
                          key={session.id}
                          role={isHistoryInteractive ? 'button' : undefined}
                          tabIndex={isHistoryInteractive ? 0 : -1}
                          onClick={() => {
                            if (isHistoryInteractive) {
                              void handleViewHistory(session.id);
                            }
                          }}
                          onKeyDown={event => {
                            if (!isHistoryInteractive) return;
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              void handleViewHistory(session.id);
                            }
                          }}
                          className={`flex flex-col gap-4 rounded-xl border border-neutral-200/70 bg-white/80 p-4 shadow-sm transition-colors dark:border-neutral-700/70 dark:bg-neutral-900/70 sm:flex-row sm:items-center sm:justify-between ${isHistoryInteractive ? 'cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-400 hover:border-sky-300 hover:shadow-md dark:hover:border-sky-500/40' : ''}`}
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
                                {session.status === 'active'
                                  ? 'Active session'
                                  : 'Previous session'}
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
                              {session.status === 'active'
                                ? 'Tracking live usage'
                                : 'Session archived'}
                            </span>
                            <div className="mt-3 flex flex-wrap gap-2">
                              {session.historyAvailable ? (
                                <button
                                  onClick={event => {
                                    event.stopPropagation();
                                    void handleViewHistory(session.id);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-300/60 px-2.5 py-1 text-xs font-medium text-sky-700 transition-colors hover:border-sky-400 hover:bg-sky-50 dark:border-sky-500/40 dark:text-sky-200 dark:hover:border-sky-400/60 dark:hover:bg-sky-900/20"
                                >
                                  <HistoryIcon size={12} />
                                  View history
                                </button>
                              ) : null}
                              {session.status === 'active' && session.closable ? (
                                <button
                                  onClick={event => {
                                    event.stopPropagation();
                                    void handleCloseSession(session.id);
                                  }}
                                  disabled={closingSessions.has(session.id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 transition-colors hover:border-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 dark:border-rose-500/40 dark:text-rose-200 dark:hover:border-rose-400/60 dark:hover:bg-rose-950/30 dark:disabled:border-neutral-700 dark:disabled:bg-neutral-800 dark:disabled:text-neutral-600"
                                >
                                  <X size={12} />
                                  {closingSessions.has(session.id) ? 'Closing…' : 'Close session'}
                                </button>
                              ) : null}
                            </div>
                          </div>

                          <div className="mt-4 w-full sm:mt-0 sm:max-w-[320px]">
                            <SessionLiveStreamPreview
                              sessionId={streamCard.sessionId ?? session.id}
                              streamId={streamCard.streamId ?? streamCard.id}
                              initialCard={streamCard}
                              appearance="compact"
                              skipStoreUpdate
                            />
                          </div>
                        </article>
                      );
                    })}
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
        </div>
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

      <Dialog
        isOpen={showHistoryDialog}
        onClose={() => {
          setShowHistoryDialog(false);
          setHistorySessionId(null);
          setHistoryError(null);
        }}
        title="Terminal Session History"
        maxWidth="xl"
      >
        <div className="space-y-5">
          {historySessionId ? (
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Session ID:{' '}
              <span className="font-mono text-neutral-700 dark:text-neutral-200">
                {historySessionId}
              </span>
            </div>
          ) : null}

          {historyLoading ? (
            <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
              Loading command history…
            </div>
          ) : historyError ? (
            <div className="rounded-xl border border-rose-300/60 bg-rose-50/60 p-4 text-sm text-rose-600 dark:border-rose-500/40 dark:bg-rose-900/20 dark:text-rose-200">
              {historyError}
            </div>
          ) : historyEntries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-neutral-300/70 bg-neutral-50/80 p-6 text-center text-sm text-neutral-500 dark:border-neutral-700/60 dark:bg-neutral-900/30 dark:text-neutral-400">
              No commands recorded for this session yet.
            </div>
          ) : (
            <div className="space-y-4">
              {historyEntries.map(entry => {
                const timestamp = new Date(entry.timestamp);
                const timestampLabel = Number.isNaN(timestamp.getTime())
                  ? 'Unknown time'
                  : timestamp.toLocaleString();
                const exitCode = typeof entry.exitCode === 'number' ? entry.exitCode : null;
                const durationLabel =
                  typeof entry.duration === 'number' ? `${Math.max(entry.duration, 0)}ms` : null;

                return (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-neutral-200/70 bg-white/90 p-4 shadow-sm dark:border-neutral-700/70 dark:bg-neutral-900/70"
                  >
                    <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
                      <span className="font-medium text-neutral-700 dark:text-neutral-200">
                        {timestampLabel}
                      </span>
                      <span className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                        {entry.workingDirectory}
                      </span>
                      {durationLabel ? (
                        <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300">
                          {durationLabel}
                        </span>
                      ) : null}
                      {exitCode !== null ? (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${exitCode === 0 ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-rose-100 text-rose-600 dark:bg-rose-900/30 dark:text-rose-200'}`}
                        >
                          exit {exitCode}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-3 space-y-3">
                      <div className="rounded-lg bg-neutral-950/90 px-3 py-2 font-mono text-[12px] text-neutral-100 shadow-inner dark:bg-black/70">
                        <span className="text-sky-300">$</span> {entry.command}
                      </div>
                      {entry.output ? (
                        <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-100 px-3 py-2 text-xs text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200">
                          {entry.output}
                        </pre>
                      ) : null}
                      {entry.error ? (
                        <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-900/20 dark:text-rose-200">
                          {entry.error}
                        </pre>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setShowHistoryDialog(false);
                setHistorySessionId(null);
                setHistoryError(null);
              }}
              className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Close
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
