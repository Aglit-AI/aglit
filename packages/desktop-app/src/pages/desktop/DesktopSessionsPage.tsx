import { useCallback, useEffect, useState } from 'react';
import { Clock, Monitor, PlayCircle, X } from 'lucide-react';
import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import api from '../../hooks/api';
import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';

interface DesktopSession {
  sessionId: string;
  agentId: string;
  startTime: string;
  endTime?: string;
  duration?: number;
  appName?: string;
  bundleId?: string;
  recordingPath?: string;
  thumbnailPath?: string;
  status: 'active' | 'completed' | 'failed';
  display?: number;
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

function formatDuration(durationSeconds?: number): string {
  if (!durationSeconds) return 'Unknown';

  const hours = Math.floor(durationSeconds / 3600);
  const minutes = Math.floor((durationSeconds % 3600) / 60);
  const seconds = durationSeconds % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);

  return parts.join(' ');
}

export function DesktopSessionsPage() {
  const [sessions, setSessions] = useState<DesktopSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const sessionsPerPage = 10;
  const [videoDialog, setVideoDialog] = useState<{
    sessionId: string;
    videoPath: string;
    thumbnail?: string;
  } | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call<{ sessions: DesktopSession[] }>({
        method: 'GET',
        path: '/desktop-sessions',
      });

      if (response.sessions) {
        setSessions(response.sessions);
      }
    } catch (error) {
      console.error('Failed to load desktop sessions:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const paginatedSessions = sessions.slice(
    (currentPage - 1) * sessionsPerPage,
    currentPage * sessionsPerPage
  );

  const totalPages = Math.ceil(sessions.length / sessionsPerPage);

  const activeSessions = sessions.filter(s => s.status === 'active').length;
  const completedSessions = sessions.filter(s => s.status === 'completed').length;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-gray-900">
      <div className="flex-shrink-0 p-6 border-b border-gray-800">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-2xl font-bold text-white">Desktop Recording Sessions</h1>
            <p className="text-sm text-gray-400 mt-1">
              View and manage desktop screen recording sessions
            </p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-4 mt-4">
          <div className="bg-gray-800/50 rounded-lg p-4 border border-gray-700">
            <div className="text-sm text-gray-400">Total Sessions</div>
            <div className="text-2xl font-bold text-white mt-1">{sessions.length}</div>
          </div>
          <div className="bg-gray-800/50 rounded-lg p-4 border border-gray-700">
            <div className="text-sm text-gray-400">Active</div>
            <div className="text-2xl font-bold text-green-400 mt-1">{activeSessions}</div>
          </div>
          <div className="bg-gray-800/50 rounded-lg p-4 border border-gray-700">
            <div className="text-sm text-gray-400">Completed</div>
            <div className="text-2xl font-bold text-blue-400 mt-1">{completedSessions}</div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="text-gray-400">Loading sessions...</div>
          </div>
        ) : sessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-gray-400">
            <Monitor className="w-16 h-16 mb-4 opacity-50" />
            <p>No desktop recording sessions yet</p>
            <p className="text-sm mt-2">Start a recording to see it here</p>
          </div>
        ) : (
          <div className="space-y-4">
            {paginatedSessions.map(session => (
              <DetailSectionCard
                key={session.sessionId}
                title={`${session.appName || 'Desktop'} Recording${session.display ? ` (Display ${session.display})` : ''} - ${session.status}`}
              >
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <div className="text-gray-400">Started</div>
                      <div className="text-white flex items-center gap-2 mt-1">
                        <Clock className="w-4 h-4" />
                        {formatRelativeTime(session.startTime)}
                      </div>
                    </div>
                    <div>
                      <div className="text-gray-400">Duration</div>
                      <div className="text-white mt-1">{formatDuration(session.duration)}</div>
                    </div>
                  </div>

                  {session.recordingPath && session.thumbnailPath && (
                    <div className="flex items-center gap-4 pt-3 border-t border-gray-700">
                      <div className="flex-shrink-0">
                        <img
                          src={resolveSessionAssetSrc([session.thumbnailPath])}
                          alt="Recording thumbnail"
                          className="w-32 h-20 object-cover rounded border border-gray-700"
                        />
                      </div>
                      <div className="flex-1">
                        <button
                          onClick={() =>
                            setVideoDialog({
                              sessionId: session.sessionId,
                              videoPath: session.recordingPath!,
                              thumbnail: session.thumbnailPath,
                            })
                          }
                          className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                        >
                          <PlayCircle className="w-4 h-4" />
                          View Recording
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="text-xs text-gray-500 pt-2 border-t border-gray-800">
                    Session ID: {session.sessionId}
                  </div>
                </div>
              </DetailSectionCard>
            ))}

            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-2 mt-6">
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="px-4 py-2 bg-gray-800 text-white rounded disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-700 transition-colors"
                >
                  Previous
                </button>
                <span className="text-gray-400">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="px-4 py-2 bg-gray-800 text-white rounded disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-700 transition-colors"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Video Player Dialog */}
      <Dialog
        isOpen={!!videoDialog}
        onClose={() => setVideoDialog(null)}
        maxWidth="5xl"
        variant="default"
        showCloseButton={false}
        className="h-[90vh]"
      >
        <div className="flex flex-col h-full">
          <div className="flex items-center justify-between p-4 border-b border-gray-700">
            <h3 className="text-lg font-semibold text-white">Desktop Recording</h3>
            <button
              onClick={() => setVideoDialog(null)}
              className="p-2 hover:bg-gray-700 rounded transition-colors"
            >
              <X className="w-5 h-5 text-gray-400" />
            </button>
          </div>
          <div className="flex-1 flex items-center justify-center bg-black p-8">
            {videoDialog && (
              <video
                src={resolveSessionAssetSrc([videoDialog.videoPath])}
                controls
                autoPlay
                className="max-w-full max-h-full"
                poster={
                  videoDialog.thumbnail
                    ? resolveSessionAssetSrc([videoDialog.thumbnail])
                    : undefined
                }
              >
                Your browser does not support the video tag.
              </video>
            )}
          </div>
        </div>
      </Dialog>
    </div>
  );
}
