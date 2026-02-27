import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import {
  Clock,
  Earth as Globe,
  History as HistoryIcon,
  Monitor,
  PlayCircle,
  Terminal,
  Timer,
  X,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { p1_profileTools } from '../../generated/tool-client';
import { SESSION_ASSET_SCHEME, resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import { DetailSectionCard } from '../DetailSectionCard';
import { Dialog } from '../Dialog';
import { SecureImage, SecureVideo } from './SecureMedia';

export type SessionType = 'browser' | 'terminal' | 'desktop';

interface SessionHistoryEntry {
  id: string;
  status: 'active' | 'completed';
  startTime: string;
  endTime?: string;
  url?: string;
  command?: string;
  appName?: string;
  appId?: string;
  profileId: string;
  folder?: string;
  duration: string;
  runtime?: string;
  isActive?: boolean;
  recordingPath?: string;
  thumbnailPath?: string;
  streamId?: string;
  closable?: boolean;
  historyAvailable?: boolean;
}

export interface SessionHistoryTabProps {
  /** Type of sessions to display */
  sessionType: SessionType;
  /** Profile ID to filter sessions (for browser/terminal profiles) */
  profileId?: string;
  /** App IDs to filter sessions (for desktop app profiles) */
  appIds?: string[];
  /** Callback when profile state changes */
  onProfileStateChange?: () => void | Promise<void>;
  /** Whether the profile is currently active */
  isActive?: boolean;
  /** Last used timestamp */
  lastUsed?: string;
  /** Usage stats for display */
  usageStats?: {
    totalSessions?: number;
    completedSessions?: number;
    activeSessions?: number;
  };
}

const deriveLatestFrameThumbnailPath = (path?: string | null): string | undefined => {
  if (typeof path !== 'string' || path.trim().length === 0) {
    return undefined;
  }
  const match = path.match(/^(.*\/live-streams\/[^/]+)\/frames\/frame-\d+\.(\w+)(\?.*)?$/i);
  if (!match) {
    return undefined;
  }
  const [, prefix, extension, suffix = ''] = match;
  return `${prefix}/latest.${extension}${suffix}`;
};

const appendThumbnailVersion = (
  path: string | null,
  version: string | number | null | undefined
): string | null => {
  if (!path) {
    return null;
  }
  if (version === null || version === undefined || version === '') {
    return path;
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}_thumb_v=${encodeURIComponent(String(version))}`;
};

/**
 * Sanitize streamId to match the format used in live stream frame storage.
 * Same logic as sanitizeStreamId in stream-snapshot-service.ts
 */
const sanitizeStreamId = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

/**
 * Generate a thumbnail path for an active session based on its streamId.
 * For active streams, the latest frame is available at the session asset path:
 * {scheme}://session/agents/{agentId}/sessions/{sessionId}/live-streams/{sanitizedStreamId}/latest.webp
 */
const generateLiveStreamThumbnailPath = (
  streamId?: string | null,
  agentId?: string | null,
  sessionId?: string | null
): string | undefined => {
  if (typeof streamId !== 'string' || streamId.trim().length === 0) {
    return undefined;
  }
  if (typeof agentId !== 'string' || agentId.trim().length === 0) {
    return undefined;
  }
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    return undefined;
  }
  // Sanitize streamId to match the format used in frame storage
  const sanitized = sanitizeStreamId(streamId.trim());
  // Return the proper session asset URI format
  return `${SESSION_ASSET_SCHEME}agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/live-streams/${sanitized}/latest.webp`;
};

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

function getSessionIcon(type: SessionType) {
  switch (type) {
    case 'browser':
      return Globe;
    case 'terminal':
      return Terminal;
    case 'desktop':
      return Monitor;
  }
}

function getEmptyStateMessage(type: SessionType) {
  switch (type) {
    case 'browser':
      return {
        title: 'No browser sessions yet',
        description: 'Launch this profile to start tracking browsing sessions.',
      };
    case 'terminal':
      return {
        title: 'No terminal sessions yet',
        description: 'Launch this profile to start tracking terminal history.',
      };
    case 'desktop':
      return {
        title: 'No desktop sessions yet',
        description: 'Use apps with this profile to start tracking sessions.',
      };
  }
}

function getDescription(type: SessionType) {
  switch (type) {
    case 'browser':
      return 'Review recent browsing activity launched with this profile.';
    case 'terminal':
      return 'Inspect recent terminal sessions launched from this profile.';
    case 'desktop':
      return 'Review desktop app sessions associated with this profile.';
  }
}

export const SessionHistoryTab = memo(function SessionHistoryTab({
  sessionType,
  profileId,
  appIds,
  onProfileStateChange,
  isActive: profileIsActive,
  lastUsed,
  usageStats,
}: SessionHistoryTabProps) {
  const [sessions, setSessions] = useState<SessionHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const sessionsPerPage = 5;
  const [recordingDialog, setRecordingDialog] = useState<{
    sessionId: string;
    url: string;
    thumbnail?: string | null;
  } | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const totalSessionsCount = usageStats?.totalSessions ?? sessions.length;

  const SessionIcon = getSessionIcon(sessionType);
  const emptyState = getEmptyStateMessage(sessionType);

  const activeSessionCount = useMemo(() => {
    const derived = sessions.reduce((count, session) => {
      if (session.isActive === true) {
        return count + 1;
      }
      if (session.isActive === undefined && session.status === 'active') {
        return count + 1;
      }
      return count;
    }, 0);

    if (derived > 0 || sessions.length > 0) {
      return derived;
    }

    return usageStats?.activeSessions ?? 0;
  }, [usageStats, sessions]);

  const completedSessionsCount =
    usageStats?.completedSessions ?? Math.max(totalSessionsCount - activeSessionCount, 0);
  const activeThumbnailVersion = useMemo(() => Date.now(), [sessions]);

  const loadSessionHistory = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent === true;

      try {
        if (!silent) {
          setLoading(true);
        }

        let response: { sessions?: any[] } | null = null;

        // Fetch sessions using tools API based on session type
        try {
          switch (sessionType) {
            case 'browser': {
              if (!profileId) {
                setSessions([]);
                return;
              }
              const browserResult = await p1_profileTools.profile(
                {
                  profile: 'browser',
                  action: 'get_sessions' as const,
                  args: { profileId },
                },
                'UI: Get browser profile sessions for history tab'
              );
              if (browserResult.success && browserResult.data) {
                response = {
                  sessions: (browserResult.data as unknown as { sessions: any[] }).sessions,
                };
              }
              break;
            }
            case 'terminal': {
              if (!profileId) {
                setSessions([]);
                return;
              }
              const terminalResult = await p1_profileTools.profile(
                {
                  profile: 'terminal',
                  action: 'get_sessions' as const,
                  args: { profileId },
                },
                'UI: Get terminal profile sessions for history tab'
              );
              if (terminalResult.success && terminalResult.data) {
                response = {
                  sessions: (terminalResult.data as unknown as { sessions: any[] }).sessions,
                };
              }
              break;
            }
            case 'desktop':
              response = await typedApi.get('/desktop-sessions');
              break;
          }
        } catch (error) {
          console.error(`[SessionHistoryTab] API call failed for ${sessionType}:`, error);
        }

        if (response?.sessions) {
          let filteredSessions = response.sessions;

          // Filter by appIds for desktop sessions
          if (sessionType === 'desktop' && appIds && appIds.length > 0 && !appIds.includes('*')) {
            filteredSessions = filteredSessions.filter((session: any) => {
              const sessionAppId = session.appId || session.bundleId;
              return sessionAppId && appIds.some(id => sessionAppId.includes(id));
            });
          }

          const sessionEntries: SessionHistoryEntry[] = filteredSessions.map((session: any) => {
            const rawStatus =
              typeof session.status === 'string' ? session.status.toLowerCase() : undefined;

            let sessionIsActive: boolean;
            if (rawStatus === 'active') {
              sessionIsActive = true;
            } else if (rawStatus === 'completed' || rawStatus === 'ended') {
              sessionIsActive = false;
            } else {
              sessionIsActive = Boolean(session.isActive);
            }

            const status: 'active' | 'completed' = sessionIsActive ? 'active' : 'completed';
            const startTime: string =
              session.createdAt || session.startTime || new Date().toISOString();
            const endTime: string | undefined = session.endedAt || session.endTime;

            const rawThumbnailPath =
              typeof session.thumbnailPath === 'string' ? session.thumbnailPath : undefined;
            const rawStreamId = typeof session.streamId === 'string' ? session.streamId : undefined;
            const rawAgentId = typeof session.agentId === 'string' ? session.agentId : undefined;
            const rawSessionId =
              typeof session.sessionId === 'string' ? session.sessionId : session.id;
            const derivedThumbnailPath =
              deriveLatestFrameThumbnailPath(rawThumbnailPath) ??
              deriveLatestFrameThumbnailPath(
                typeof session.recordingPath === 'string' ? session.recordingPath : undefined
              );

            // For active sessions, generate thumbnail from streamId if no explicit thumbnail
            const thumbnailPath =
              derivedThumbnailPath ??
              rawThumbnailPath ??
              (sessionIsActive
                ? generateLiveStreamThumbnailPath(rawStreamId, rawAgentId, rawSessionId)
                : undefined);

            return {
              id: session.sessionId || session.id,
              status,
              isActive: sessionIsActive,
              startTime,
              endTime,
              url: session.currentUrl || session.url,
              command: session.lastCommand || session.command,
              appName: session.appName,
              appId: session.appId || session.bundleId,
              profileId: session.profileId || session.browserProfileId || profileId || '',
              folder: session.workingDirectory || session.folder || session.sessionPath,
              runtime: session.runtime,
              duration: formatDuration(startTime, endTime, sessionIsActive),
              recordingPath:
                typeof session.recordingPath === 'string' ? session.recordingPath : undefined,
              thumbnailPath,
              streamId: rawStreamId,
              closable: session.closable !== false,
              historyAvailable: session.historyAvailable !== false,
            };
          });

          // Sort by start time, newest first
          sessionEntries.sort(
            (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
          );

          setSessions(sessionEntries);
          return;
        }

        // Fallback: create session entries based on profile state
        const sessionEntries: SessionHistoryEntry[] = [];

        if (profileIsActive) {
          sessionEntries.push({
            id: `${profileId || 'profile'}-current`,
            status: 'active',
            isActive: true,
            startTime: lastUsed || new Date().toISOString(),
            url: sessionType === 'browser' ? 'https://google.com' : undefined,
            command: sessionType === 'terminal' ? 'Active session' : undefined,
            profileId: profileId || '',
            folder: sessionType === 'terminal' ? '~' : 'Sessions',
            duration: formatDuration(lastUsed || new Date().toISOString(), undefined, true),
          });
        }

        if (lastUsed && !profileIsActive) {
          sessionEntries.push({
            id: `${profileId || 'profile'}-last`,
            status: 'completed',
            isActive: false,
            startTime: lastUsed,
            url: sessionType === 'browser' ? 'Previously visited site' : undefined,
            command: sessionType === 'terminal' ? 'Previous session' : undefined,
            profileId: profileId || '',
            folder: sessionType === 'terminal' ? '~' : 'Sessions',
            duration: formatDuration(lastUsed, lastUsed, false),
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
    [sessionType, profileId, appIds, profileIsActive, lastUsed]
  );

  useEffect(() => {
    void loadSessionHistory();
  }, [loadSessionHistory]);

  useEffect(() => {
    if (!profileIsActive && activeSessionCount === 0) {
      return;
    }

    const intervalId = window.setInterval(() => {
      void loadSessionHistory({ silent: true });
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [profileId, profileIsActive, activeSessionCount, loadSessionHistory]);

  const handleCloseAllSessions = async () => {
    if (activeSessionCount === 0) return;

    try {
      setIsClosingAll(true);

      switch (sessionType) {
        case 'browser':
          if (profileId) {
            await p1_profileTools.profile(
              { profile: 'browser', action: 'close_resources', args: { profileId } },
              'UI: Close all browser profile resources'
            );
          }
          break;
        case 'terminal':
          if (profileId) {
            await p1_profileTools.profile(
              { profile: 'terminal', action: 'close_resources', args: { profileId } },
              'UI: Close all terminal profile resources'
            );
          }
          break;
        case 'desktop':
          // Desktop session closing not implemented - sessions are records, not running processes
          // Just refresh the list
          break;
      }

      await loadSessionHistory({ silent: true });
      if (onProfileStateChange) {
        await onProfileStateChange();
      }
    } catch (error) {
      console.error('Failed to close sessions:', error);
    } finally {
      setIsClosingAll(false);
    }
  };

  const handleViewRecording = useCallback((session: SessionHistoryEntry) => {
    const resolvedThumbnail = session.thumbnailPath
      ? (resolveSessionAssetSrc([session.thumbnailPath]) ?? session.thumbnailPath)
      : null;

    if (!session.recordingPath) {
      setRecordingDialog({
        sessionId: session.id,
        url: '',
        thumbnail: resolvedThumbnail,
      });
      setRecordingError('No recording is available for this session.');
      return;
    }

    const resolvedUrl = resolveSessionAssetSrc([session.recordingPath]) ?? session.recordingPath;

    if (!resolvedUrl) {
      setRecordingDialog({
        sessionId: session.id,
        url: '',
        thumbnail: resolvedThumbnail,
      });
      setRecordingError('Recording path could not be resolved.');
      return;
    }

    setRecordingError(null);
    setRecordingDialog({
      sessionId: session.id,
      url: resolvedUrl,
      thumbnail: resolvedThumbnail,
    });
  }, []);

  const indexOfLastSession = currentPage * sessionsPerPage;
  const indexOfFirstSession = indexOfLastSession - sessionsPerPage;
  const currentSessions = sessions.slice(indexOfFirstSession, indexOfLastSession);
  const totalPages = Math.ceil(Math.max(sessions.length, 1) / sessionsPerPage);

  const sessionsByFolder = useMemo(() => {
    return currentSessions.reduce(
      (acc, session) => {
        const folder = session.folder || 'Sessions';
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

  const getSessionLabel = (session: SessionHistoryEntry) => {
    if (session.url) return session.url;
    if (session.command) return session.command;
    if (session.appName) return session.appName;
    if (session.appId) return session.appId;
    return 'Session';
  };

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Session history"
        description={getDescription(sessionType)}
        headerRight={headerActions}
      >
        <div className="min-h-[450px]">
          {loading ? (
            <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
              Loading sessions…
            </div>
          ) : sessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-neutral-200/80 bg-neutral-50/80 px-6 py-10 text-center text-sm text-neutral-500 dark:border-slate-700/60 dark:bg-slate-900/30 dark:text-neutral-400">
              <Clock size={28} />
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
                    {folderSessions.map(session => {
                      const hasRecording = Boolean(session.recordingPath);
                      const resolvedThumbnailBase = session.thumbnailPath
                        ? (resolveSessionAssetSrc([session.thumbnailPath]) ?? session.thumbnailPath)
                        : null;
                      const resolvedThumbnail = appendThumbnailVersion(
                        resolvedThumbnailBase,
                        session.status === 'active'
                          ? activeThumbnailVersion
                          : (session.endTime ?? null)
                      );

                      return (
                        <article
                          key={session.id}
                          role={hasRecording ? 'button' : undefined}
                          tabIndex={hasRecording ? 0 : -1}
                          onClick={() => {
                            if (hasRecording) {
                              handleViewRecording(session);
                            }
                          }}
                          onKeyDown={event => {
                            if (!hasRecording) return;
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              handleViewRecording(session);
                            }
                          }}
                          className={`flex flex-col gap-4 rounded-xl border border-neutral-200/70 bg-white/80 p-4 shadow-sm transition-colors dark:border-slate-700/70 dark:bg-slate-900/70 sm:flex-row sm:items-center sm:justify-between ${hasRecording ? 'cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-400 hover:border-sky-300 hover:shadow-md dark:hover:border-sky-500/40' : ''}`}
                        >
                          <div className="flex flex-1 items-start gap-3">
                            {resolvedThumbnail ? (
                              <div className="relative h-16 w-24 flex-shrink-0 overflow-hidden rounded-lg border border-neutral-200/60 bg-neutral-100 dark:border-slate-700/60 dark:bg-slate-800">
                                <SecureImage
                                  src={resolvedThumbnail}
                                  assetId={resolvedThumbnail ?? undefined}
                                  alt="Session preview"
                                  className="h-full w-full object-cover"
                                />
                                {session.status === 'active' && (
                                  <div className="absolute bottom-1 right-1 flex items-center gap-1 rounded bg-emerald-500/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                                    Live
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div
                                className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                                  session.status === 'active'
                                    ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                                    : 'bg-neutral-100 text-neutral-600 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                              >
                                <SessionIcon className="h-5 w-5" />
                              </div>
                            )}

                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-neutral-800 dark:text-neutral-100">
                                {session.status === 'active'
                                  ? 'Active session'
                                  : 'Previous session'}
                                {session.appName && (
                                  <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-600 dark:bg-slate-800 dark:text-slate-300">
                                    {session.appName}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-neutral-500 dark:text-neutral-400">
                                Started {formatRelativeTime(session.startTime)}
                              </div>
                              <div className="font-mono text-sm text-sky-600 dark:text-sky-400">
                                {getSessionLabel(session)}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-col items-start gap-1 text-sm text-neutral-600 dark:text-neutral-300 sm:items-end">
                            <span className="font-medium text-neutral-800 dark:text-neutral-100">
                              {session.duration}
                            </span>
                            {session.runtime ? (
                              <span className="inline-flex items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                                <Timer size={12} /> runtime {session.runtime}
                              </span>
                            ) : null}
                            <div className="mt-3 flex flex-wrap gap-2">
                              {session.recordingPath ? (
                                <button
                                  onClick={event => {
                                    event.stopPropagation();
                                    handleViewRecording(session);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-300/60 px-2.5 py-1 text-xs font-medium text-sky-700 transition-colors hover:border-sky-400 hover:bg-sky-50 dark:border-sky-500/40 dark:text-sky-200 dark:hover:border-sky-400/60 dark:hover:bg-sky-900/20"
                                >
                                  <PlayCircle size={12} />
                                  View recording
                                </button>
                              ) : session.historyAvailable && sessionType === 'terminal' ? (
                                <button
                                  onClick={event => {
                                    event.stopPropagation();
                                    // TODO: Implement terminal history view
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-300/60 px-2.5 py-1 text-xs font-medium text-sky-700 transition-colors hover:border-sky-400 hover:bg-sky-50 dark:border-sky-500/40 dark:text-sky-200 dark:hover:border-sky-400/60 dark:hover:bg-sky-900/20"
                                >
                                  <HistoryIcon size={12} />
                                  View history
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))}

              {totalPages > 1 ? (
                <div className="flex items-center justify-between gap-3 text-sm text-neutral-500 dark:text-neutral-400">
                  <button
                    onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                    disabled={currentPage === 1}
                    className="inline-flex items-center gap-1 rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Previous
                  </button>
                  <span className="text-xs">
                    Page {currentPage} of {Math.max(totalPages, 1)}
                  </span>
                  <button
                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                    disabled={currentPage === totalPages}
                    className="inline-flex items-center gap-1 rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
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
        description="Quick stats to understand how frequently this profile runs."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Total sessions
            </div>
            <div className="mt-2 text-2xl font-semibold text-neutral-800 dark:text-neutral-100">
              {totalSessionsCount}
            </div>
          </div>
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Active sessions
            </div>
            <div className="mt-2 text-2xl font-semibold text-neutral-800 dark:text-neutral-100">
              {activeSessionCount}
            </div>
          </div>
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-4 text-sm shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Completed sessions
            </div>
            <div className="mt-2 text-2xl font-semibold text-neutral-800 dark:text-neutral-100">
              {completedSessionsCount}
            </div>
          </div>
        </div>
      </DetailSectionCard>

      <Dialog
        isOpen={Boolean(recordingDialog)}
        onClose={() => {
          setRecordingDialog(null);
          setRecordingError(null);
        }}
        title="Session Recording"
        maxWidth="xl"
      >
        <div className="space-y-5">
          {recordingDialog?.sessionId ? (
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Session ID:{' '}
              <span className="font-mono text-neutral-700 dark:text-neutral-200">
                {recordingDialog.sessionId}
              </span>
            </div>
          ) : null}

          {recordingError ? (
            <div className="rounded-xl border border-rose-300/60 bg-rose-50/60 p-4 text-sm text-rose-600 dark:border-rose-500/40 dark:bg-rose-900/20 dark:text-rose-200">
              {recordingError}
            </div>
          ) : null}

          {recordingDialog?.url ? (
            <div className="overflow-hidden rounded-2xl border border-neutral-200/70 bg-black/90 shadow-lg dark:border-neutral-700/70">
              <SecureVideo
                src={recordingDialog.url}
                poster={recordingDialog.thumbnail ?? undefined}
                controls
                className="h-full w-full"
              />
            </div>
          ) : !recordingError && recordingDialog ? (
            <div className="rounded-xl border border-dashed border-neutral-300/70 bg-neutral-50/80 p-6 text-center text-sm text-neutral-500 dark:border-slate-700/60 dark:bg-slate-900/30 dark:text-neutral-400">
              Recording preview unavailable for this session.
            </div>
          ) : null}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setRecordingDialog(null);
                setRecordingError(null);
              }}
              className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Close
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
});
