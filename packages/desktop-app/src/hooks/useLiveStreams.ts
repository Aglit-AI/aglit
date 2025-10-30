import { useCallback, useState } from 'react';

/**
 * LiveStreamEntry represents a live stream (browser/app/terminal)
 * that is currently active for a session.
 */
export interface LiveStreamEntry {
  streamId: string;
  title: string;
  media: {
    type: 'image' | 'video';
    url: string;
  };
  streamType: 'browser' | 'app' | 'desktop' | 'terminal';
  updatedAt?: number;
  toolName?: string | null;
  format?: string;
  status?: 'running' | 'ended' | 'completed' | 'error';
  interaction?: any | null;
  recordingPath?: string;
  agentId?: string | null;
}

/**
 * Hook to manage live streams (browser/app/terminal) for a session.
 *
 * Unlike useActiveSessions (which gets data from backend SSE),
 * this hook manages UI-only state for live streams within a component.
 *
 * @param sessionId - The session ID to manage live streams for
 *
 * @example
 * ```tsx
 * function SessionDialog({ sessionId }) {
 *   const { streams, updateStream, clearStreams } = useLiveStreams(sessionId);
 *
 *   // When a stream event arrives
 *   updateStream('stream-123', {
 *     streamId: 'stream-123',
 *     title: 'Browser',
 *     media: { type: 'image', url: '/path/to/screenshot.jpg' },
 *     streamType: 'browser',
 *   });
 *
 *   return <LiveStreamDock streams={Object.values(streams)} />;
 * }
 * ```
 */
export function useLiveStreams(sessionId: string) {
  const [streams, setStreams] = useState<Record<string, LiveStreamEntry>>({});

  /**
   * Update a specific live stream.
   * If entry is null, removes the stream.
   */
  const updateStream = useCallback((streamId: string, entry: LiveStreamEntry | null) => {
    setStreams(prev => {
      if (entry === null) {
        const next = { ...prev };
        delete next[streamId];
        return next;
      }

      return {
        ...prev,
        [streamId]: entry,
      };
    });
  }, []);

  /**
   * Clear all live streams for this session
   */
  const clearStreams = useCallback(() => {
    setStreams({});
  }, []);

  /**
   * Get a specific stream by streamId
   */
  const getStream = useCallback(
    (streamId: string): LiveStreamEntry | undefined => {
      return streams[streamId];
    },
    [streams]
  );

  return {
    /**
     * All live streams for this session (streamId -> LiveStreamEntry)
     */
    streams,

    /**
     * Update or remove a live stream
     */
    updateStream,

    /**
     * Clear all live streams
     */
    clearStreams,

    /**
     * Get a specific stream by streamId
     */
    getStream,
  };
}
