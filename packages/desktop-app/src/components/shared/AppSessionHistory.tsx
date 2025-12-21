import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Clock, PlayCircle, Timer, X } from 'lucide-react';

import api from '../../hooks/api';
import { desktopTools } from '../../generated/tool-client';
import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import { DetailSectionCard } from '../DetailSectionCard';
import { Dialog } from '../Dialog';
import { LiveStreamWindow } from '../chat/live-stream/LiveStreamWindow';
import { SecureImage, SecureVideo } from './SecureMedia';

// Cache for live stream snapshots by session ID
type StreamSnapshotsCache = Map<string, Record<string, LiveStream>>;

/** Represents an app session entry */
export interface AppSessionEntry {
  id: string;
  windowId?: string;
  windowName?: string;
  status: 'active' | 'completed';
  startTime: string;
  endTime?: string;
  duration: string;
  isActive?: boolean;
  thumbnailPath?: string;
  recordingPath?: string;
  streamId?: string;
  appId: string;
  url?: string;
  metadata?: Record<string, unknown>;
}

export interface AppSessionHistoryProps {
  /** The app ID to filter streams by (e.g., 'browser', 'terminal', 'desktop', 'app') */
  appId: string;
  /** Display name for the app type */
  appDisplayName: string;
  /** Agent ID (default: 'root-agent') */
  agentId?: string;
  /** Current session ID for fetching live streams */
  sessionId?: string;
  /** Whether the item/profile is currently active */
  isActive?: boolean;
  /** Callback when session state changes (e.g., after closing) */
  onSessionStateChange?: () => void | Promise<void>;
  /** Custom function to load sessions (if not using default API) */
  loadSessions?: () => Promise<AppSessionEntry[]>;
  /** Custom function to close a session */
  closeSession?: (session: AppSessionEntry) => Promise<void>;
  /** Custom function to close all sessions */
  closeAllSessions?: () => Promise<void>;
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

export function AppSessionHistory({
  appId,
  appDisplayName,
  agentId = 'root-agent',
  sessionId,
  isActive,
  onSessionStateChange,
  loadSessions,
  closeSession,
  closeAllSessions,
}: AppSessionHistoryProps) {
  const [sessions, setSessions] = useState<AppSessionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const sessionsPerPage = 3;
  const [recordingDialog, setRecordingDialog] = useState<{
    sessionId: string;
    url: string;
    thumbnail?: string | null;
  } | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);

  // Cache for live stream snapshots - maps sessionId to stream snapshots
  const streamSnapshotsCacheRef = useRef<StreamSnapshotsCache>(new Map());
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [_snapshotVersion, setSnapshotVersion] = useState(0);

  const activeSessionCount = useMemo(() => {
    return sessions.filter(s => s.isActive === true || s.status === 'active').length;
  }, [sessions]);

  const completedSessionsCount = useMemo(() => {
    return sessions.filter(s => s.isActive === false || s.status === 'completed').length;
  }, [sessions]);

  const loadSessionHistory = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent === true;

      try {
        if (!silent) {
          setLoading(true);
        }

        if (loadSessions) {
          // Use custom session loader
          const customSessions = await loadSessions();
          setSessions(customSessions);
        } else if (sessionId) {
          // Fetch sessions from the live stream API by app ID
          try {
            const response = await api.call<{
              success: boolean;
              snapshots?: Record<string, LiveStream>;
              events?: LiveStream[];
            }>({
              method: 'GET',
              path: `/session-live-streams/${agentId}/${sessionId}/apps/${appId}`,
            });

            if (response.success && response.snapshots) {
              const sessionEntries: AppSessionEntry[] = Object.entries(response.snapshots).map(
                ([streamId, stream]) => {
                  const startTime =
                    typeof stream.createdAt === 'number'
                      ? new Date(stream.createdAt).toISOString()
                      : new Date().toISOString();
                  const streamStatus = stream.status as string | undefined;
                  const endTime =
                    streamStatus === 'ended' && typeof stream.updatedAt === 'number'
                      ? new Date(stream.updatedAt).toISOString()
                      : undefined;
                  const isStreamActive = streamStatus === 'running' || streamStatus === 'active';

                  // Get thumbnail from frames
                  let thumbnailPath: string | undefined;
                  if (Array.isArray(stream.frames) && stream.frames.length > 0) {
                    const visualFrame = stream.frames.find(
                      (f): f is VisualFrame => f.type === 'visual' && typeof f.path === 'string'
                    );
                    if (visualFrame?.path) {
                      thumbnailPath =
                        deriveLatestFrameThumbnailPath(visualFrame.path) ?? visualFrame.path;
                    }
                  }

                  return {
                    id: streamId,
                    windowId: stream.windowId,
                    windowName: stream.windowName || stream.appName || appDisplayName,
                    status: isStreamActive ? 'active' : 'completed',
                    isActive: isStreamActive,
                    startTime,
                    endTime,
                    duration: formatDuration(startTime, endTime, isStreamActive),
                    thumbnailPath,
                    streamId,
                    appId,
                    url: (stream as any).url as string | undefined,
                    metadata: (stream as any).metadata as Record<string, unknown> | undefined,
                  };
                }
              );

              setSessions(sessionEntries);
            }
          } catch (error) {
            console.log(`${appDisplayName} session endpoint not available:`, error);
            setSessions([]);
          }
        } else {
          setSessions([]);
        }
      } catch (error) {
        console.error('Failed to load session history:', error);
        setSessions([]);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [agentId, sessionId, appId, appDisplayName, loadSessions]
  );

  useEffect(() => {
    void loadSessionHistory();
  }, [loadSessionHistory]);

  useEffect(() => {
    if (!isActive) {
      return;
    }

    const intervalId = window.setInterval(() => {
      void loadSessionHistory({ silent: true });
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isActive, loadSessionHistory]);

  // Fetch live stream snapshots for active sessions
  const fetchLiveStreamSnapshots = useCallback(async () => {
    const activeSessions = sessions.filter(s => s.isActive);
    if (activeSessions.length === 0 || !sessionId) return;

    try {
      const response = await api.call<{
        success: boolean;
        snapshots?: Record<string, LiveStream>;
      }>({
        method: 'GET',
        path: `/session-live-streams/${agentId}/${sessionId}/apps/${appId}`,
      });

      if (response.success && response.snapshots) {
        streamSnapshotsCacheRef.current.set(sessionId, response.snapshots);
        setSnapshotVersion(v => v + 1);
      }
    } catch {
      // Silently ignore - session may have ended
    }
  }, [sessions, agentId, sessionId, appId]);

  // Poll for live stream updates when there are active sessions
  useEffect(() => {
    if (!isActive) {
      return;
    }

    void fetchLiveStreamSnapshots();

    const intervalId = window.setInterval(() => {
      void fetchLiveStreamSnapshots();
    }, 3000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isActive, fetchLiveStreamSnapshots]);

  // Helper function to get the latest stream snapshot for a session
  const getStreamSnapshotForSession = useCallback(
    (streamId: string): LiveStream | null => {
      if (!sessionId) return null;
      const snapshots = streamSnapshotsCacheRef.current.get(sessionId);
      if (!snapshots) return null;

      // Try exact match first
      if (snapshots[streamId]) return snapshots[streamId];

      // Look for matching app stream in snapshots
      for (const [id, snapshot] of Object.entries(snapshots)) {
        if (id.includes(appId) || snapshot.appId === appId) {
          return snapshot;
        }
      }
      return null;
    },
    [sessionId, appId]
  );

  const handleCloseSession = async (session: AppSessionEntry) => {
    if (closeSession) {
      await closeSession(session);
    } else {
      // Default: use desktop close tool with windowId
      const numericWindowId =
        typeof session.windowId === 'number'
          ? session.windowId
          : typeof session.windowId === 'string' && session.windowId.trim().length > 0
            ? Number.parseInt(session.windowId, 10)
            : undefined;
      await desktopTools.window(
        {
          action: 'close',
          appId: session.appId,
          windowId: Number.isFinite(numericWindowId) ? numericWindowId : undefined,
        },
        `User closed ${session.windowName || 'app'} session from UI`
      );
    }
    await loadSessionHistory();
    onSessionStateChange?.();
  };

  const handleCloseAllSessions = async () => {
    setIsClosingAll(true);
    try {
      if (closeAllSessions) {
        await closeAllSessions();
      } else {
        // Default: close each session individually
        for (const session of sessions.filter(s => s.isActive)) {
          await handleCloseSession(session);
        }
      }
      await loadSessionHistory();
      onSessionStateChange?.();
    } finally {
      setIsClosingAll(false);
    }
  };

  // Pagination
  const totalPages = Math.ceil(sessions.length / sessionsPerPage);
  const paginatedSessions = sessions.slice(
    (currentPage - 1) * sessionsPerPage,
    currentPage * sessionsPerPage
  );

  if (loading) {
    return (
      <div className="py-8">
        <DetailSectionCard
          title="Session History"
          description={`Loading ${appDisplayName.toLowerCase()} sessions...`}
        >
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
          </div>
        </DetailSectionCard>
      </div>
    );
  }

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Session History"
        description={`View and manage ${appDisplayName.toLowerCase()} sessions started with this profile.`}
      >
        {/* Summary Stats */}
        <div className="flex items-center gap-4 text-sm">
          <div className="flex items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-green-500" />
            <span className="text-slate-300">{activeSessionCount} active</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-slate-500" />
            <span className="text-slate-400">{completedSessionsCount} completed</span>
          </div>
          {activeSessionCount > 0 && (
            <button
              type="button"
              onClick={handleCloseAllSessions}
              disabled={isClosingAll}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isClosingAll ? (
                <div className="h-3 w-3 animate-spin rounded-full border-2 border-red-400 border-t-transparent" />
              ) : (
                <X size={12} />
              )}
              Close All
            </button>
          )}
        </div>

        {/* Session List */}
        {sessions.length === 0 ? (
          <div className="py-6 text-center">
            <p className="text-sm text-slate-400">No sessions found for this profile.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {paginatedSessions.map(session => {
              const snapshot = session.streamId
                ? getStreamSnapshotForSession(session.streamId)
                : null;
              const streamEvent = snapshot
                ? {
                    type: appId as any,
                    streamId: session.streamId,
                    appId,
                    windowId: session.windowId,
                    windowName: session.windowName,
                    status: session.isActive ? 'running' : 'ended',
                    frames: snapshot.frames,
                    timestamp: Date.now(),
                    updatedAt: Date.now(),
                  }
                : null;

              return (
                <div
                  key={session.id}
                  className="group rounded-xl border border-slate-700/50 bg-slate-800/30 p-4 hover:border-slate-600/50 transition-colors"
                >
                  <div className="flex items-start gap-4">
                    {/* Thumbnail */}
                    <div className="h-16 w-24 shrink-0 overflow-hidden rounded-lg bg-slate-900/50 border border-slate-700/30">
                      {streamEvent &&
                      streamEvent.frames &&
                      streamEvent.frames.length > 0 &&
                      streamEvent.frames.some(f => f.type === 'visual' && (f as any).path) ? (
                        <LiveStreamWindow
                          event={streamEvent as any}
                          variant="preview"
                          showControls={false}
                        />
                      ) : session.thumbnailPath ? (
                        <SecureImage
                          src={resolveSessionAssetSrc([session.thumbnailPath])}
                          alt={`${session.windowName || appDisplayName} thumbnail`}
                          className="h-full w-full object-cover"
                          onError={e => {
                            (e.target as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <PlayCircle size={20} className="text-slate-600" />
                        </div>
                      )}
                    </div>

                    {/* Details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-medium text-slate-200 truncate">
                          {session.windowName || session.url || appDisplayName}
                        </h4>
                        {session.isActive && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-green-500/20 px-2 py-0.5 text-xs text-green-400">
                            <div className="h-1.5 w-1.5 rounded-full bg-green-400 animate-pulse" />
                            Active
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-3 text-xs text-slate-400">
                        <span className="flex items-center gap-1">
                          <Clock size={12} />
                          {formatRelativeTime(session.startTime)}
                        </span>
                        <span className="flex items-center gap-1">
                          <Timer size={12} />
                          {session.duration}
                        </span>
                      </div>
                      {session.windowId && (
                        <p className="mt-1 text-xs text-slate-500">Window ID: {session.windowId}</p>
                      )}
                    </div>

                    {/* Actions */}
                    {session.isActive && (
                      <button
                        type="button"
                        onClick={() => handleCloseSession(session)}
                        className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-all"
                        title="Close session"
                      >
                        <X size={16} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-2 pt-4">
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="px-3 py-1 text-sm text-slate-400 hover:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Previous
            </button>
            <span className="text-sm text-slate-400">
              Page {currentPage} of {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="px-3 py-1 text-sm text-slate-400 hover:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        )}
      </DetailSectionCard>

      {/* Recording Dialog */}
      <Dialog
        isOpen={!!recordingDialog}
        onClose={() => {
          setRecordingDialog(null);
          setRecordingError(null);
        }}
        title="Session Recording"
        maxWidth="lg"
      >
        {recordingDialog && (
          <div className="space-y-4">
            {recordingError ? (
              <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-4">
                <p className="text-sm text-red-400">{recordingError}</p>
              </div>
            ) : (
              <div className="aspect-video rounded-xl overflow-hidden bg-slate-900">
                <SecureVideo
                  src={recordingDialog.url}
                  controls
                  className="h-full w-full"
                  poster={recordingDialog.thumbnail || undefined}
                  onError={() => setRecordingError('Failed to load video recording')}
                />
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
