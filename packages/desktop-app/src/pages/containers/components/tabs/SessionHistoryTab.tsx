import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Terminal, Timer, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import {
  formatDuration,
  formatRelativeTime,
  getDescription,
  getEmptyStateMessage,
} from '../../../../components/shared/sessionHistoryTabHelpers';
import { p1_profileTools } from '../../../../generated/tool-client';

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
}

interface SessionHistoryTabProps {
  item: ContainerProfile;
}

export function SessionHistoryTab({ item }: SessionHistoryTabProps) {
  const { t } = useTypedTranslation();
  const [sessions, setSessions] = useState<SessionHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const sessionsPerPage = 3;
  const [closingSessions, setClosingSessions] = useState<Set<string>>(new Set());
  const emptyState = getEmptyStateMessage('terminal', t);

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

        // Get container session data from the terminal service using tools API
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'terminal',
              action: 'get_sessions' as const,
              args: { profileId: item.id },
            },
            'UI: Get terminal profile sessions for history tab'
          );

          const resultData = result.data as { sessions?: any[] } | undefined;
          if (result.success && resultData?.sessions) {
            const sessions = resultData.sessions;
            // Cast to extended session type that may have additional runtime properties
            interface ExtendedSession {
              sessionId?: string;
              id?: string;
              createdAt?: string;
              startTime?: string;
              lastActivity?: string;
              commandHistory?: Array<{ command?: string }>;
              lastCommand?: string;
              command?: string;
              folder?: string;
              workingDirectory?: string;
              profileId?: string;
              isActive?: boolean;
              closable?: boolean;
              shell?: string;
            }
            const sessionEntries: SessionHistoryEntry[] = (sessions as ExtendedSession[])
              .map((session: ExtendedSession) => {
                const createdAt =
                  session.createdAt || session.startTime || new Date().toISOString();
                const lastActivity = session.lastActivity || createdAt;
                const commandHistory: Array<{ command?: string }> = Array.isArray(
                  session.commandHistory
                )
                  ? session.commandHistory
                  : [];
                const lastCommandEntry =
                  commandHistory.length > 0 ? commandHistory[commandHistory.length - 1] : null;

                const status: SessionHistoryEntry['status'] = session.isActive
                  ? 'active'
                  : 'completed';

                return {
                  id: session.sessionId || session.id || '',
                  status,
                  startTime: createdAt,
                  command:
                    session.lastCommand ||
                    session.command ||
                    lastCommandEntry?.command ||
                    t('common.sessionHistory.containerSession'),
                  duration: formatDuration(
                    createdAt,
                    session.isActive ? undefined : lastActivity,
                    session.isActive,
                    t
                  ),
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
        } catch {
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
            command: t('common.sessionHistory.containerSessionStarted'),
            duration: formatDuration(item.lastUsed || new Date().toISOString(), undefined, true, t),
            profileId: item.id,
            folder: '~',
            lastActivity: item.lastUsed,
            shell: undefined,
            closable: false,
          });
        }

        // Add last used session if available and profile is not currently active
        if (item.lastUsed && !item.isActive) {
          sessionEntries.push({
            id: `${item.id}-last`,
            status: 'completed' as SessionHistoryEntry['status'],
            startTime: item.lastUsed,
            command: t('common.sessionHistory.previousContainerSession'),
            duration: formatDuration(item.lastUsed, item.lastUsed, false, t),
            profileId: item.id,
            folder: '~',
            lastActivity: item.lastUsed,
            shell: undefined,
            closable: false,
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
    [item.id, item.isActive, item.lastUsed, t]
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

  const handleCloseSession = useCallback(
    async (sessionId: string) => {
      setClosingSessions(prev => {
        const next = new Set(prev);
        next.add(sessionId);
        return next;
      });

      try {
        await p1_profileTools.profile(
          { profile: 'terminal', action: 'close_session', args: { sessionId } },
          'UI: Close terminal session from session history'
        );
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
          p1_profileTools
            .profile(
              { profile: 'terminal', action: 'close_session', args: { sessionId } },
              'UI: Close terminal session from close all'
            )
            .catch((error: unknown) => {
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

  const indexOfLastSession = currentPage * sessionsPerPage;
  const indexOfFirstSession = indexOfLastSession - sessionsPerPage;
  const currentSessions = sessions.slice(indexOfFirstSession, indexOfLastSession);
  const totalPages = Math.max(1, Math.ceil(Math.max(sessions.length, 1) / sessionsPerPage));

  const sessionsByFolder = useMemo(() => {
    return currentSessions.reduce(
      (acc, session) => {
        const folder = session.folder || t('common.sessionHistory.folders.container');
        if (!acc[folder]) {
          acc[folder] = [];
        }
        acc[folder].push(session);
        return acc;
      },
      {} as Record<string, SessionHistoryEntry[]>
    );
  }, [currentSessions, t]);

  const headerActions = (
    <div className="flex items-center gap-3">
      <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
        {t('common.sessionHistory.activeCount', { count: activeSessionCount })}
      </span>
      <button
        onClick={handleCloseAllSessions}
        disabled={isClosingAll || activeClosableSessions.length === 0}
        className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-sm font-medium text-rose-600 transition-colors hover:border-rose-300 hover:bg-rose-100 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 dark:border-rose-500/40 dark:bg-rose-900/20 dark:text-rose-200 dark:hover:border-rose-400/60 dark:hover:bg-rose-900/30 dark:disabled:border-neutral-700 dark:disabled:bg-neutral-800 dark:disabled:text-neutral-600"
      >
        <X size={16} />
        {isClosingAll ? t('common.sessionHistory.closing') : t('common.sessionHistory.closeAll')}
      </button>
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('common.sessionHistory.title')}
        description={getDescription('terminal', t)}
        headerRight={headerActions}
      >
        <div className="min-h-[450px]">
          {loading ? (
            <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
              {t('common.sessionHistory.loadingSessions')}
            </div>
          ) : sessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-neutral-200/80 bg-neutral-50/80 px-6 py-10 text-center text-sm text-neutral-500 dark:border-slate-700/60 dark:bg-slate-900/30 dark:text-neutral-400">
              <Terminal size={28} />
              <div>
                <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                  {emptyState.title}
                </div>
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  {emptyState.description}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {Object.entries(sessionsByFolder).map(([folder, folderSessions]) => (
                <div key={folder} className="space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-neutral-100 text-base text-neutral-600 dark:bg-slate-800 dark:text-slate-300">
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
                        className="flex flex-col gap-4 rounded-xl border border-neutral-200/70 bg-white/80 p-4 shadow-sm transition-colors dark:border-slate-700/70 dark:bg-slate-900/70 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex flex-1 items-start gap-3">
                          <div
                            className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                              session.status === 'active'
                                ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                                : 'bg-neutral-100 text-neutral-600 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            <Terminal className="h-5 w-5" />
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-neutral-800 dark:text-neutral-100">
                              {session.status === 'active'
                                ? t('common.sessionHistory.activeSession')
                                : t('common.sessionHistory.previousSession')}
                            </div>
                            <div className="text-xs text-neutral-500 dark:text-neutral-400">
                              {t('common.sessionHistory.startedPrefix')}{' '}
                              {formatRelativeTime(session.startTime, t)}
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
                              ? t('common.sessionHistory.trackingLiveUsage')
                              : t('common.sessionHistory.sessionArchived')}
                          </span>
                          <div className="mt-3 flex flex-wrap gap-2">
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
                                {closingSessions.has(session.id)
                                  ? t('common.sessionHistory.closing')
                                  : t('common.sessionHistory.closeSession')}
                              </button>
                            ) : null}
                          </div>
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
                    className="inline-flex items-center gap-1 rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {t('common.action.previous')}
                  </button>
                  <span className="text-xs">
                    {t('common.sessionHistory.pageOf', {
                      page: currentPage,
                      total: Math.max(totalPages, 1),
                    })}
                  </span>
                  <button
                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                    disabled={currentPage === totalPages}
                    className="inline-flex items-center gap-1 rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {t('common.action.next')}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('common.sessionHistory.usageOverviewTitle')}
        description={t('common.sessionHistory.containerUsageOverviewDescription')}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              {t('common.sessionHistory.totalSessions')}
            </div>
            <div className="mt-2 text-2xl font-semibold text-neutral-800 dark:text-neutral-100">
              {sessions.length}
            </div>
          </div>
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              {t('common.sessionHistory.activeSessions')}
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
