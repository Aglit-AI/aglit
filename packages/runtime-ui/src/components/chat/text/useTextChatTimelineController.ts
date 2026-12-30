/**
 * useTextChatTimelineController
 *
 * Store-backed state for TextChatTimeline with minimal local UI state.
 */

import { useCallback, useState } from 'react';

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

  const isStreaming = useSessionStreamingStore(state =>
    isStreamingOverride ?? (sessionId ? state.activeSessions[sessionId]?.isStreaming ?? false : false)
  );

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
