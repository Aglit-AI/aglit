/**
 * useRuntimeAPI - React hook for the unified RuntimeAPI
 *
 * Provides a memoized RuntimeAPI instance that automatically detects the
 * current context (desktop, user-remote, public-remote) and handles
 * agent ID resolution.
 *
 * Usage:
 * ```tsx
 * const runtimeAPI = useRuntimeAPI({ agentId: 'my-agent' });
 *
 * // Initialize session
 * const { sessionId } = await runtimeAPI.initSession({ agentId: 'my-agent' });
 *
 * // Get chat history
 * const { messages } = await runtimeAPI.getChat(sessionId);
 *
 * // Stop session
 * await runtimeAPI.stopChat(sessionId);
 * ```
 */

import { useCallback, useMemo, useRef } from 'react';

import {
  RuntimeAPI,
  RuntimeAPIConfig,
  ChatContext,
  createRuntimeAPI,
  detectContext,
  getExplicitAgentIdFromLocation,
  InitSessionParams,
} from '../api/runtime-api';

type UseRuntimeInitSessionParams =
  | (Omit<Extract<InitSessionParams, { agentId: string }>, 'agentId'> & { agentId?: string })
  | Extract<InitSessionParams, { workspaceId: string }>
  | Extract<InitSessionParams, { useDefaultAgent: true }>;

export interface UseRuntimeAPIOptions {
  /** Explicit agent ID (overrides auto-detection) */
  agentId?: string | null;
  /** Explicit session ID */
  sessionId?: string | null;
  /** Force a specific context */
  context?: ChatContext;
}

export interface UseRuntimeAPIResult {
  /** The RuntimeAPI instance */
  api: RuntimeAPI;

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
  initSession: (params: UseRuntimeInitSessionParams) => Promise<{ sessionId: string; success: boolean }>;

  /** Set the current session ID */
  setSessionId: (sessionId: string | null) => void;

  /** Get URL for active sessions SSE stream */
  getActiveSessionsStreamUrl: () => string;
}

/**
 * React hook for using the RuntimeAPI.
 *
 * The hook creates a memoized RuntimeAPI instance based on the provided options.
 * It automatically detects the context if not explicitly provided.
 */
export const useRuntimeAPI = (options: UseRuntimeAPIOptions = {}): UseRuntimeAPIResult => {
  const { agentId: optionAgentId, sessionId: optionSessionId, context: optionContext } = options;

  // Detect context once
  const detectedContext = useMemo(() => optionContext ?? detectContext(), [optionContext]);

  // Resolve agent ID
  const resolvedAgentId = useMemo(() => {
    if (optionAgentId !== undefined) {
      return optionAgentId;
    }
    return getExplicitAgentIdFromLocation() ?? null;
  }, [optionAgentId]);

  // Create memoized config
  const config = useMemo<RuntimeAPIConfig>(
    () => ({
      context: detectedContext,
      agentId: resolvedAgentId,
      sessionId: optionSessionId ?? null,
    }),
    [detectedContext, resolvedAgentId, optionSessionId]
  );

  // Create API instance (stable reference via ref for callbacks)
  const api = useMemo(() => createRuntimeAPI(config), [config]);
  const apiRef = useRef(api);
  apiRef.current = api;

  // Init session wrapper
  const initSession = useCallback(
    async (params: UseRuntimeInitSessionParams) => {
      const targetAgentId = params.agentId ?? resolvedAgentId;
      const normalizedWorkspaceId =
        typeof params.workspaceId === 'string' && params.workspaceId.trim().length > 0
          ? params.workspaceId.trim()
          : null;

      if (!targetAgentId && !normalizedWorkspaceId && !('useDefaultAgent' in params && params.useDefaultAgent)) {
        throw new Error('Agent ID is required for session initialization');
      }

      const {
        agentId: _agentId,
        userInitiated,
        workspaceId: _workspaceId,
        useDefaultAgent: _useDefaultAgent,
        ...rest
      } = params;
      const effectiveUserInitiated = userInitiated ?? (rest.remotelyInitiated === true ? false : true);

      const normalizedParams: InitSessionParams =
        'useDefaultAgent' in params && params.useDefaultAgent
          ? {
              ...rest,
              useDefaultAgent: true,
              ...(normalizedWorkspaceId ? { workspaceId: normalizedWorkspaceId } : {}),
              userInitiated: effectiveUserInitiated,
            }
          : targetAgentId
            ? {
                ...rest,
                agentId: targetAgentId,
                ...(normalizedWorkspaceId ? { workspaceId: normalizedWorkspaceId } : {}),
                userInitiated: effectiveUserInitiated,
              }
            : {
                ...rest,
                workspaceId: normalizedWorkspaceId as string,
                userInitiated: effectiveUserInitiated,
              };

      const result = await apiRef.current.initSession(normalizedParams);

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

export default useRuntimeAPI;
