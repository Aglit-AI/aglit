/**
 * useTextChatTimelineController
 *
 * Store-backed state for TextChatTimeline with minimal local UI state.
 */

import { useCallback, useMemo, useState } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';

import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';

export interface TextChatTimelineControllerState {
  isStreaming: boolean;
  pendingToolApproval: SessionPausedAction | null;
  approvingToolId: string | null;
  collapsedMessages: Record<string, boolean>;
  onToggleMessageCollapsed: (key: string) => void;
}

export interface UseTextChatTimelineControllerOptions {
  sessionId: string | null;
  pendingToolApprovalOverride?: SessionPausedAction | null;
  approvingToolIdOverride?: string | null;
  isStreamingOverride?: boolean;
}

export function useTextChatTimelineController(
  options: UseTextChatTimelineControllerOptions
): TextChatTimelineControllerState {
  const { sessionId, pendingToolApprovalOverride, approvingToolIdOverride, isStreamingOverride } =
    options;

  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const getSessionState = useVoiceSessionStore(state => state.getSessionState);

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

  const pendingToolApproval = useMemo((): SessionPausedAction | null => {
    if (pendingToolApprovalOverride !== undefined) {
      return pendingToolApprovalOverride;
    }
    if (!sessionId) {
      return null;
    }
    const voiceState = getSessionState(sessionId);
    if (voiceState.pendingApproval) {
      return voiceState.pendingApproval;
    }
    const session = activeSessions[sessionId];
    return session?.pausedAction ?? null;
  }, [activeSessions, getSessionState, pendingToolApprovalOverride, sessionId]);

  const approvingToolId = useMemo(() => {
    if (approvingToolIdOverride !== undefined) {
      return approvingToolIdOverride;
    }
    if (!sessionId) {
      return null;
    }
    const voiceState = getSessionState(sessionId);
    if (voiceState.isApproving && voiceState.pendingApproval) {
      return voiceState.pendingApproval.id;
    }
    return null;
  }, [approvingToolIdOverride, getSessionState, sessionId]);

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});

  const onToggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  return {
    isStreaming,
    pendingToolApproval,
    approvingToolId,
    collapsedMessages,
    onToggleMessageCollapsed,
  };
}
