/**
 * useTextChatTimelineController
 *
 * Store-backed state for TextChatTimeline with minimal local UI state.
 */

import { useCallback, useMemo, useState } from 'react';

import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';

export interface TextChatTimelineControllerState {
  isStreaming: boolean;
  collapsedMessages: Record<string, boolean>;
  onToggleMessageCollapsed: (key: string) => void;
}

export interface UseTextChatTimelineControllerOptions {
  sessionId: string | null;
  isStreamingOverride?: boolean;
}

export function useTextChatTimelineController(
  options: UseTextChatTimelineControllerOptions
): TextChatTimelineControllerState {
  const { sessionId, isStreamingOverride } = options;

  const activeSessions = useSessionStreamingStore(state => state.activeSessions);

  const isStreaming = useMemo(() => {
    if (isStreamingOverride !== undefined) {
      return isStreamingOverride;
    }
    if (!sessionId) {
      return false;
    }
    const session = activeSessions[sessionId];
    return session?.isStreaming ?? false;
  }, [activeSessions, isStreamingOverride, sessionId]);

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});

  const onToggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  return {
    isStreaming,
    collapsedMessages,
    onToggleMessageCollapsed,
  };
}
