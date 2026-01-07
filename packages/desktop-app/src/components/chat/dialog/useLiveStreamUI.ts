/**
 * useLiveStreamUI - Live Stream UI State Management
 *
 * Manages the UI state for live streams in the chat dialog:
 * - Active/expanded stream selection
 * - Event listeners for tool-triggered expand/collapse
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';

interface UseLiveStreamUIOptions {
  /** Initial active stream ID (e.g., from URL params) */
  initialActiveStreamId?: string | null;
  /** Session ID for event listener scoping */
  sessionId: string | null;
  /** Agent ID for layout persistence key */
  agentId: string | null;
  /** Whether the parent dialog is open */
  isOpen: boolean;
  /** Available live streams */
  liveStreams: LiveStream[];
}

interface UseLiveStreamUIResult {
  /** Currently expanded/active stream ID */
  activeStreamId: string | null;
  /** Start frame timestamp for expanded stream (for timeline navigation) */
  expandedStreamStartFrame: number | null;
  /** Ref for pending expanded stream (when waiting for stream to become available) */
  pendingExpandedStreamRef: React.MutableRefObject<string | null>;
  /** Open/expand a stream */
  handleOpenLiveStream: (sessionId: string, streamId: string) => void;
  /** Close the active stream view */
  handleCloseLiveStream: () => void;
  /** Set active stream ID directly */
  setActiveStreamId: React.Dispatch<React.SetStateAction<string | null>>;
  /** Set expanded stream start frame */
  setExpandedStreamStartFrame: React.Dispatch<React.SetStateAction<number | null>>;
}

export function useLiveStreamUI({
  initialActiveStreamId = null,
  sessionId,
  agentId,
  isOpen,
  liveStreams,
}: UseLiveStreamUIOptions): UseLiveStreamUIResult {
  const [activeStreamId, setActiveStreamId] = useState<string | null>(initialActiveStreamId);
  const [expandedStreamStartFrame, setExpandedStreamStartFrame] = useState<number | null>(null);

  const pendingExpandedStreamRef = useRef<string | null>(null);

  // Set active stream ID from prop when opening from overlay stream click
  useEffect(() => {
    if (initialActiveStreamId && isOpen) {
      setActiveStreamId(initialActiveStreamId);
    }
  }, [initialActiveStreamId, isOpen]);

  // Reset layout state when session changes
  useEffect(() => {
    if (!sessionId || !agentId) {
      pendingExpandedStreamRef.current = null;
      return;
    }

    pendingExpandedStreamRef.current = null;
  }, [sessionId, agentId]);

  // Clear activeStreamId if the stream is no longer available
  useEffect(() => {
    if (!activeStreamId) {
      return;
    }
    const streamExists = liveStreams.some(stream => stream.streamId === activeStreamId);
    if (!streamExists && liveStreams.length > 0) {
      // Stream was removed, clear selection
      setActiveStreamId(null);
    }
  }, [activeStreamId, liveStreams]);

  // Listen for live stream expand/collapse events from tools
  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const handleEvent = (e: CustomEvent<{ type: string; streamId?: string | null }>) => {
      if (e.detail?.type === 'live_stream_expand' && e.detail.streamId) {
        setActiveStreamId(e.detail.streamId);
      } else if (e.detail?.type === 'live_stream_collapse') {
        setActiveStreamId(null);
        setExpandedStreamStartFrame(null);
      }
    };

    const eventName = `aglit-session-event-${sessionId}`;
    window.addEventListener(eventName as any, handleEvent as any);

    return () => {
      window.removeEventListener(eventName as any, handleEvent as any);
    };
  }, [sessionId]);

  const handleOpenLiveStream = useCallback((_sessionIdArg: string, streamId: string) => {
    setActiveStreamId(streamId);
  }, []);

  const handleCloseLiveStream = useCallback(() => {
    setActiveStreamId(null);
    setExpandedStreamStartFrame(null);
  }, []);

  return {
    activeStreamId,
    expandedStreamStartFrame,
    pendingExpandedStreamRef,
    handleOpenLiveStream,
    handleCloseLiveStream,
    setActiveStreamId,
    setExpandedStreamStartFrame,
  };
}
