/**
 * useTextChatTimelineController
 *
 * Controller hook for TextChatTimeline that reads from Zustand stores and manages
 * local UI state. This reduces prop drilling from ChatDialog by consolidating
 * store-based values and UI state management.
 *
 * Props moved into this hook:
 * - liveStreams, resolveStreamById (from useLiveStreamStore)
 * - isAgentModeEnabled (from useProviderSettingsStore)
 * - isStreaming (from useSessionStreamingStore)
 * - collapsedMessages, expandedTools, expandedArgs (local UI state)
 * - pendingToolApproval, approvingToolId (from useVoiceSessionStore or session state)
 *
 * Props that remain on TextChatTimeline:
 * - items, session (data specific to this instance)
 * - latestAssistantMessage (computed from timeline)
 * - formatTimestamp (utility function)
 * - Agent metadata: agentName, agentShortDescription
 * - Example phrases: examplePhrases, onExamplePhraseSelect, showExampleChipsInEmptyState, exampleCarouselVariant
 * - Callbacks: onToolDialogToggle, onOpenApprovalDialog, onAssistantDialogOpen, onApproveTool, onRejectTool
 * - Session state: isSessionActive, wasSessionManuallyStopped, onLiveStreamPreviewOpen
 * - Other: isDialogOpen, userMessageSentCounter, showHiddenMessages, onOpenTodoDialog, streamingText, onToggleAgentMode
 */

import { useCallback, useMemo, useState } from 'react';

import type { LiveStream, SessionPausedAction } from '@aglit-ai/types';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';

// ============================================================================
// Types
// ============================================================================

export interface TextChatTimelineControllerState {
  // From stores
  liveStreams: LiveStream[];
  resolveStreamById: (streamId: string) => LiveStream | null;
  isAgentModeEnabled: boolean;
  isStreaming: boolean;
  pendingToolApproval: SessionPausedAction | null;
  approvingToolId: string | null;

  // Local UI state
  collapsedMessages: Record<string, boolean>;
  expandedTools: Set<number>;
  expandedArgs: Set<number>;

  // Toggle handlers
  onToggleMessageCollapsed: (key: string) => void;
  onToggleToolExpanded: (index: number) => void;
  onToggleArgsExpanded: (index: number) => void;

  // Reset handlers (for session changes)
  resetUIState: () => void;
}

export interface UseTextChatTimelineControllerOptions {
  /** Session ID for store lookups */
  sessionId: string | null;

  /**
   * Optional override for live streams.
   * If provided, will be used instead of reading from the store.
   */
  liveStreamsOverride?: LiveStream[];

  /**
   * Optional override for stream resolver.
   * If provided, will be used instead of reading from the store.
   */
  resolveStreamByIdOverride?: (streamId: string) => LiveStream | null;

  /**
   * Optional override for pending tool approval.
   * If provided, will be used instead of reading from the store.
   */
  pendingToolApprovalOverride?: SessionPausedAction | null;

  /**
   * Optional override for approving tool ID.
   * If provided, will be used instead of reading from the store.
   */
  approvingToolIdOverride?: string | null;

  /**
   * Optional override for streaming state.
   * If provided, will be used instead of reading from the store.
   */
  isStreamingOverride?: boolean;

  /**
   * Optional override for agent mode enabled.
   * If provided, will be used instead of reading from the store.
   */
  isAgentModeEnabledOverride?: boolean;
}

// ============================================================================
// Hook Implementation
// ============================================================================

/**
 * Controller hook for TextChatTimeline.
 *
 * Reads from Zustand stores and manages local UI state, reducing the number
 * of props that need to be passed from ChatDialog.
 *
 * @param options - Configuration options including sessionId and optional overrides
 * @returns Controller state with store values, local state, and handlers
 */
export function useTextChatTimelineController(
  options: UseTextChatTimelineControllerOptions
): TextChatTimelineControllerState {
  const {
    sessionId,
    liveStreamsOverride,
    resolveStreamByIdOverride,
    pendingToolApprovalOverride,
    approvingToolIdOverride,
    isStreamingOverride,
    isAgentModeEnabledOverride,
  } = options;

  // ============================================================================
  // Store Selectors
  // ============================================================================

  // Live stream store
  const getSessionStreams = useLiveStreamStore(state => state.getSessionStreams);
  const getStream = useLiveStreamStore(state => state.getStream);

  // Provider settings store
  const agentModeEnabledFromStore = useProviderSettingsStore(state => state.agentModeEnabled);

  // Session streaming store
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);

  // Voice session store (for pending approval)
  const getSessionState = useVoiceSessionStore(state => state.getSessionState);

  // ============================================================================
  // Derived Store Values
  // ============================================================================

  // Live streams
  const liveStreams = useMemo(() => {
    if (liveStreamsOverride !== undefined) {
      return liveStreamsOverride;
    }
    if (!sessionId) {
      return [];
    }
    return getSessionStreams(sessionId);
  }, [sessionId, getSessionStreams, liveStreamsOverride]);

  // Stream resolver
  const resolveStreamById = useMemo(() => {
    if (resolveStreamByIdOverride !== undefined) {
      return resolveStreamByIdOverride;
    }
    if (!sessionId) {
      return () => null;
    }
    return (streamId: string) => getStream(sessionId, streamId);
  }, [sessionId, getStream, resolveStreamByIdOverride]);

  // Agent mode enabled
  const isAgentModeEnabled = useMemo(() => {
    if (isAgentModeEnabledOverride !== undefined) {
      return isAgentModeEnabledOverride;
    }
    return agentModeEnabledFromStore;
  }, [agentModeEnabledFromStore, isAgentModeEnabledOverride]);

  // Streaming state
  const isStreaming = useMemo(() => {
    if (isStreamingOverride !== undefined) {
      return isStreamingOverride;
    }
    if (!sessionId) {
      return false;
    }
    const session = activeSessions[sessionId];
    return session?.isStreaming ?? false;
  }, [sessionId, activeSessions, isStreamingOverride]);

  // Pending tool approval
  const pendingToolApproval = useMemo((): SessionPausedAction | null => {
    if (pendingToolApprovalOverride !== undefined) {
      return pendingToolApprovalOverride;
    }
    if (!sessionId) {
      return null;
    }
    // First check voice session store (already has SessionPausedAction type)
    const voiceState = getSessionState(sessionId);
    if (voiceState.pendingApproval) {
      return voiceState.pendingApproval;
    }
    // Fall back to session streaming store
    // Note: pausedAction from streaming store uses string for createdAt,
    // but SessionPausedAction uses Date. We need to convert.
    const session = activeSessions[sessionId];
    const pausedAction = session?.pausedAction;
    if (!pausedAction) {
      return null;
    }
    // Convert ActivePausedAction to SessionPausedAction
    return {
      ...pausedAction,
      createdAt: new Date(pausedAction.createdAt),
      updatedAt: pausedAction.updatedAt ? new Date(pausedAction.updatedAt) : undefined,
    } as SessionPausedAction;
  }, [sessionId, getSessionState, activeSessions, pendingToolApprovalOverride]);

  // Approving tool ID
  const approvingToolId = useMemo(() => {
    if (approvingToolIdOverride !== undefined) {
      return approvingToolIdOverride;
    }
    if (!sessionId) {
      return null;
    }
    // Check voice session store for approval loading state
    const voiceState = getSessionState(sessionId);
    if (voiceState.isApproving && voiceState.pendingApproval) {
      return voiceState.pendingApproval.id;
    }
    return null;
  }, [sessionId, getSessionState, approvingToolIdOverride]);

  // ============================================================================
  // Local UI State
  // ============================================================================

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());

  // ============================================================================
  // Toggle Handlers
  // ============================================================================

  const onToggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  const onToggleToolExpanded = useCallback((index: number) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const onToggleArgsExpanded = useCallback((index: number) => {
    setExpandedArgs(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  // ============================================================================
  // Reset Handler
  // ============================================================================

  const resetUIState = useCallback(() => {
    setCollapsedMessages({});
    setExpandedTools(new Set());
    setExpandedArgs(new Set());
  }, []);

  // ============================================================================
  // Return State
  // ============================================================================

  return {
    // Store values
    liveStreams,
    resolveStreamById,
    isAgentModeEnabled,
    isStreaming,
    pendingToolApproval,
    approvingToolId,

    // Local UI state
    collapsedMessages,
    expandedTools,
    expandedArgs,

    // Toggle handlers
    onToggleMessageCollapsed,
    onToggleToolExpanded,
    onToggleArgsExpanded,

    // Reset handler
    resetUIState,
  };
}
