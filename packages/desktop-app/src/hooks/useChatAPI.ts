/**
 * useChatAPI - React hook for the unified ChatAPI
 *
 * Provides a memoized ChatAPI instance that automatically detects the
 * current context (desktop, user-remote, public-remote) and handles
 * agent ID resolution.
 *
 * Usage:
 * ```tsx
 * const chatAPI = useChatAPI({ agentId: 'my-agent' });
 *
 * // Initialize session
 * const { sessionId } = await chatAPI.initSession({ agentId: 'my-agent' });
 *
 * // Get chat history
 * const { messages } = await chatAPI.getChat(sessionId);
 *
 * // Stop session
 * await chatAPI.stopChat(sessionId);
 * ```
 */

import { useCallback, useMemo, useRef } from 'react';

import {
  ChatAPI,
  ChatAPIConfig,
  ChatContext,
  createChatAPI,
  detectContext,
  getAgentIdFromWindow,
  InitSessionParams,
} from '../api/chat-api';

export interface UseChatAPIOptions {
  /** Explicit agent ID (overrides auto-detection) */
  agentId?: string | null;
  /** Explicit session ID */
  sessionId?: string | null;
  /** Force a specific context */
  context?: ChatContext;
}

export interface UseChatAPIResult {
  /** The ChatAPI instance */
  api: ChatAPI;

  /** Current context (desktop, user-remote, public-remote) */
  context: ChatContext;

  /** Resolved agent ID */
  agentId: string | null;

  /** Current session ID */
  sessionId: string | null;

  /** Whether we're in a remote context */
  isRemote: boolean;

  // Convenience methods that track state
  /** Initialize a session and update internal state */
  initSession: (
    params: Omit<InitSessionParams, 'agentId'> & { agentId?: string }
  ) => Promise<{ sessionId: string; success: boolean }>;

  /** Set the current session ID */
  setSessionId: (sessionId: string | null) => void;

  /** Get URL for active sessions SSE stream */
  getActiveSessionsStreamUrl: () => string;
}

/**
 * React hook for using the ChatAPI.
 *
 * The hook creates a memoized ChatAPI instance based on the provided options.
 * It automatically detects the context if not explicitly provided.
 */
export const useChatAPI = (options: UseChatAPIOptions = {}): UseChatAPIResult => {
  const { agentId: optionAgentId, sessionId: optionSessionId, context: optionContext } = options;

  // Detect context once
  const detectedContext = useMemo(() => optionContext ?? detectContext(), [optionContext]);

  // Resolve agent ID
  const resolvedAgentId = useMemo(() => {
    if (optionAgentId !== undefined) {
      return optionAgentId;
    }
    return getAgentIdFromWindow();
  }, [optionAgentId]);

  // Create memoized config
  const config = useMemo<ChatAPIConfig>(
    () => ({
      context: detectedContext,
      agentId: resolvedAgentId,
      sessionId: optionSessionId ?? null,
    }),
    [detectedContext, resolvedAgentId, optionSessionId]
  );

  // Create API instance (stable reference via ref for callbacks)
  const api = useMemo(() => createChatAPI(config), [config]);
  const apiRef = useRef(api);
  apiRef.current = api;

  // Init session wrapper
  const initSession = useCallback(
    async (params: Omit<InitSessionParams, 'agentId'> & { agentId?: string }) => {
      const targetAgentId = params.agentId ?? resolvedAgentId;
      if (!targetAgentId) {
        throw new Error('Agent ID is required for session initialization');
      }

      const result = await apiRef.current.initSession({
        ...params,
        userInitiated: params.userInitiated ?? true,
        agentId: targetAgentId,
      });

      return {
        sessionId: result.sessionId,
        success: result.success,
      };
    },
    [resolvedAgentId]
  );

  // Set session ID
  const setSessionId = useCallback((sessionId: string | null) => {
    apiRef.current.setSessionId(sessionId);
  }, []);

  // Get active sessions stream URL
  const getActiveSessionsStreamUrl = useCallback(() => {
    return apiRef.current.getActiveSessionsStreamUrl();
  }, []);

  return {
    api,
    context: detectedContext,
    agentId: resolvedAgentId,
    sessionId: optionSessionId ?? null,
    isRemote: detectedContext !== 'desktop',
    initSession,
    setSessionId,
    getActiveSessionsStreamUrl,
  };
};

export default useChatAPI;
