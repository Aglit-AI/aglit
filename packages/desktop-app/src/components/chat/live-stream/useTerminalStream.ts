import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getApiUrl, getRemoteSessionId } from '../../../config/api';
import api from '../../../hooks/api';
import {
  decryptPayloadForSession,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
} from '../../../utils/requestEncryption';

/** Internal status for SSE connection state */
type InternalStreamStatus = 'connecting' | 'live' | 'replay' | 'ended' | 'error';

/** External status for API compatibility */
type TerminalStreamStatus = 'running' | 'ended' | 'error';

interface UseTerminalStreamParams {
  sessionId: string;
  streamId: string;
  terminalSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  enabled?: boolean;
  agentId: string;
  hideUserActionsFromAgent?: boolean;
}

interface UseTerminalStreamResult {
  content: string;
  status: TerminalStreamStatus;
  lastChunk: string | null;
  lastChunkRevision: number;
  sendInput: (data: string) => void;
  resize: (dimensions: { cols: number; rows: number }) => void;
}

const USER_MESSAGE_FLUSH_DELAY = 1300;
const USER_MESSAGE_MAX_CHARS = 2000;

type PendingUserInputBuffer = {
  buffer: string;
  timerId: number | null;
};

const getGlobalAgentId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected = (window as any).__AGENT_ID__;
  if (typeof injected === 'string' && injected.trim().length > 0) {
    return injected.trim();
  }
  const metaElement =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLMetaElement>('meta[name="aglit-remote-agent-id"]')
      : null;
  const metaContent = metaElement?.getAttribute('content') ?? null;
  if (metaContent && metaContent.trim().length > 0) {
    return metaContent.trim();
  }
  return null;
};

export const resolveTerminalSessionIdentifier = ({
  sessionId,
  streamId,
  explicitTerminalSessionId,
  metadata,
}: {
  sessionId: string;
  streamId: string;
  explicitTerminalSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
}): string | null => {
  if (
    typeof explicitTerminalSessionId === 'string' &&
    explicitTerminalSessionId.trim().length > 0
  ) {
    return explicitTerminalSessionId.trim();
  }

  if (metadata) {
    const metadataTerminalId = metadata.terminalSessionId ?? metadata.windowId ?? metadata.windowId;

    if (typeof metadataTerminalId === 'string' && metadataTerminalId.trim().length > 0) {
      return metadataTerminalId.trim();
    }
  }

  if (typeof streamId === 'string' && streamId.includes(':')) {
    const segments = streamId.split(':');
    const suffix = segments[segments.length - 1];
    if (suffix && suffix.startsWith('terminal_')) {
      const derived = suffix.slice('terminal_'.length);
      if (derived.trim().length > 0) {
        return derived.trim();
      }
    }
  }

  return sessionId && sessionId.trim().length > 0 ? sessionId.trim() : null;
};

const extractAgentId = (metadata: Record<string, unknown> | null | undefined): string | null => {
  let candidate: string | undefined;

  if (metadata && typeof metadata === 'object') {
    const direct = metadata.agentId ?? metadata['agent_id'];
    if (typeof direct === 'string' && direct.trim().length > 0) {
      candidate = direct.trim();
    }
  }

  if (!candidate && typeof window !== 'undefined') {
    const injectedAgentId = (window as any).__AGENT_ID__;
    if (typeof injectedAgentId === 'string' && injectedAgentId.trim().length > 0) {
      candidate = injectedAgentId.trim();
    }
  }

  return candidate ?? null;
};

const buildUserInputMessage = (
  rawInput: string
): {
  content: string;
  truncated: boolean;
} => {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    return {
      content: '⌨️ User sent control input to the terminal.',
      truncated: false,
    };
  }

  const isTruncated = rawInput.length > USER_MESSAGE_MAX_CHARS;
  const slice = isTruncated ? rawInput.slice(-USER_MESSAGE_MAX_CHARS) : rawInput;
  const safeSlice = slice.replace(/```/g, '``\u200B`');

  const lines: string[] = ['```terminal', safeSlice, '```'];
  if (isTruncated) {
    lines.push('_(previous output truncated to last 2,000 characters)_');
  }

  const block = lines.join('\n');
  return {
    content: `⌨️ Typed in terminal:\n\n${block}`,
    truncated: isTruncated,
  };
};

/**
 * Simplified terminal stream hook that connects directly to PTY via SSE.
 *
 * Single source of truth:
 * - If PTY is alive: streams live output
 * - If PTY is dead: replays persisted history
 *
 * No store accumulation, no deduplication heuristics, no race conditions.
 */
export function useTerminalStream({
  sessionId,
  streamId,
  terminalSessionId,
  metadata,
  enabled = true,
  agentId,
  hideUserActionsFromAgent = false,
}: UseTerminalStreamParams): UseTerminalStreamResult {
  const apiClient = api;

  // Resolve terminal ID from various sources
  const metadataRecord = useMemo(() => {
    if (metadata && typeof metadata === 'object') {
      return metadata;
    }
    return null;
  }, [metadata]);

  const resolvedTerminalSessionId = useMemo(
    () =>
      resolveTerminalSessionIdentifier({
        sessionId,
        streamId,
        explicitTerminalSessionId: terminalSessionId,
        metadata: metadataRecord,
      }),
    [sessionId, streamId, terminalSessionId, metadataRecord]
  );

  const globalAgentId = useMemo(() => getGlobalAgentId(), []);
  const resolvedAgentId = useMemo(
    () => extractAgentId(metadataRecord) ?? agentId ?? globalAgentId ?? null,
    [metadataRecord, agentId, globalAgentId]
  );

  const privacyMode: 'standard' | 'private' = useMemo(() => {
    if (metadataRecord && typeof metadataRecord === 'object') {
      const candidate =
        (metadataRecord['privacyMode'] as string | undefined) ??
        (metadataRecord['privacy'] as string | undefined);
      if (candidate === 'private') {
        return 'private';
      }
    }
    return 'standard';
  }, [metadataRecord]);

  // State - initialized empty, SSE stream is the only source of truth
  const [content, setContent] = useState<string>('');
  const [status, setStatus] = useState<InternalStreamStatus>('connecting');
  const [lastChunk, setLastChunk] = useState<string | null>(null);
  const [lastChunkRevision, setLastChunkRevision] = useState(0);

  // Refs for SSE connection management
  const eventSourceRef = useRef<EventSource | null>(null);
  const contentRef = useRef<string>('');
  const isFirstMessageRef = useRef<boolean>(true);

  // Connect to terminal SSE stream
  useEffect(() => {
    if (!enabled || !resolvedTerminalSessionId) {
      return;
    }

    // Reset state for new connection
    isFirstMessageRef.current = true;
    setStatus('connecting');

    // Build SSE URL
    const baseUrl = getApiUrl(
      `/terminal/sessions/${encodeURIComponent(resolvedTerminalSessionId)}/stream`
    );
    // Use & if URL already has query params, otherwise use ?
    const separator = baseUrl.includes('?') ? '&' : '?';
    const url = sessionId
      ? `${baseUrl}${separator}sessionId=${encodeURIComponent(sessionId)}`
      : baseUrl;

    console.log('[useTerminalStream] Connecting to SSE:', url);

    const eventSource = new EventSource(url, { withCredentials: true });
    eventSourceRef.current = eventSource;

    eventSource.onmessage = event => {
      const sessionEncryptionId = getRemoteSessionId();
      void (async () => {
        try {
          let parsed: any = JSON.parse(event.data);
          if (sessionEncryptionId && isEncryptedEnvelope(parsed)) {
            parsed = await decryptPayloadForSession(
              sessionEncryptionId,
              parsed as EncryptedPayloadEnvelope
            );
          }

          if (!parsed || typeof parsed !== 'object') {
            console.warn('[useTerminalStream] Ignoring non-object SSE payload');
            return;
          }

          if (parsed.type === 'status') {
            setStatus(parsed.status === 'live' ? 'live' : 'replay');
            console.log('[useTerminalStream] Status:', parsed.status);
          } else if (parsed.type === 'output') {
            const chunk = parsed.content ?? '';
            if (chunk.length > 0) {
              if (isFirstMessageRef.current) {
                contentRef.current = chunk;
                setContent(chunk);
                isFirstMessageRef.current = false;
              } else {
                contentRef.current += chunk;
                setContent(contentRef.current);
              }
              setLastChunk(chunk);
              setLastChunkRevision(prev => prev + 1);
            }
          } else if (parsed.type === 'ended') {
            setStatus('ended');
            console.log('[useTerminalStream] Stream ended:', parsed.reason);
          }
        } catch (error) {
          console.warn('[useTerminalStream] Failed to parse SSE message:', error);
        }
      })();
    };

    eventSource.onerror = error => {
      console.warn('[useTerminalStream] SSE error:', error);
      setStatus('error');
      eventSource.close();
    };

    return () => {
      console.log('[useTerminalStream] Closing SSE connection');
      eventSource.close();
      eventSourceRef.current = null;
    };
  }, [enabled, resolvedTerminalSessionId, sessionId]);

  // Update content ref when content changes
  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  // User input handling
  const pendingUserInputRef = useRef<PendingUserInputBuffer>({ buffer: '', timerId: null });

  useEffect(
    () => () => {
      const pending = pendingUserInputRef.current;
      if (pending.timerId !== null) {
        window.clearTimeout(pending.timerId);
        pending.timerId = null;
      }
      pending.buffer = '';
    },
    []
  );

  const postUserInputMessage = useCallback(
    (rawInput: string) => {
      if (!sessionId || !resolvedTerminalSessionId) {
        return;
      }
      const { content: messageContent, truncated } = buildUserInputMessage(rawInput);

      const body: Record<string, unknown> = {
        sessionId,
        agentId: resolvedAgentId,
        content: messageContent,
        metadata: {
          source: 'user',
          action: 'terminal_type',
          toolName: 'p1_terminal_type',
          streamId,
          terminalSessionId: resolvedTerminalSessionId,
          rawInput,
          truncated,
          hiddenFromConversation: hideUserActionsFromAgent,
        },
      };

      void apiClient
        .call({
          method: 'POST',
          path: '/chats/:sessionId/user-message',
          params: { sessionId },
          body,
        })
        .catch(error => {
          console.warn('[TerminalStream] Failed to log terminal user message:', error);
        });
    },
    [
      apiClient,
      sessionId,
      streamId,
      resolvedTerminalSessionId,
      resolvedAgentId,
      hideUserActionsFromAgent,
    ]
  );

  const queueUserInputMessage = useCallback(
    (chunk: string) => {
      if (!chunk || privacyMode === 'private') {
        return;
      }
      const pending = pendingUserInputRef.current;
      pending.buffer += chunk;

      const flushBuffer = () => {
        if (pending.timerId !== null) {
          window.clearTimeout(pending.timerId);
          pending.timerId = null;
        }
        const buffered = pending.buffer;
        pending.buffer = '';
        if (!buffered) {
          return;
        }
        postUserInputMessage(buffered);
      };

      if (/\r|\n/.test(chunk)) {
        flushBuffer();
      } else {
        if (pending.timerId !== null) {
          window.clearTimeout(pending.timerId);
        }
        pending.timerId = window.setTimeout(flushBuffer, USER_MESSAGE_FLUSH_DELAY);
      }
    },
    [postUserInputMessage, privacyMode]
  );

  const sendInput = useCallback(
    (data: string) => {
      if (!data || !resolvedTerminalSessionId) {
        return;
      }

      const trimmedAgentId = resolvedAgentId?.trim() ?? '';
      const conversationSessionId = sessionId?.trim();
      const isPrivateTerminal = privacyMode === 'private';

      if (!trimmedAgentId || !conversationSessionId) {
        console.warn('[TerminalStream] Missing agent/session context for terminal input');
        return;
      }

      if (!isPrivateTerminal) {
        queueUserInputMessage(data);
      }

      void apiClient
        .call({
          method: 'POST',
          path: '/agents/:agentId/tools/execute',
          params: { agentId: trimmedAgentId },
          body: {
            jsonrpc: '2.0',
            id: `terminal_type-${Date.now()}`,
            params: {
              name: 'p1_terminal_type',
              arguments: {
                text: data,
                submit_command: false,
                windowId: resolvedTerminalSessionId,
                x_aglit_ai_tool_reason: 'User typed in terminal',
                __userInitiated: true,
              },
            },
            _meta: {
              sessionId: conversationSessionId,
              source: 'user',
              terminalSessionId: resolvedTerminalSessionId,
              hiddenFromConversation: hideUserActionsFromAgent === true,
            },
          },
        })
        .catch(error => {
          console.warn('[TerminalStream] Failed to send terminal input:', error);
        });
    },
    [
      apiClient,
      resolvedAgentId,
      resolvedTerminalSessionId,
      sessionId,
      queueUserInputMessage,
      privacyMode,
      hideUserActionsFromAgent,
    ]
  );

  const resize = useCallback((_dimensions: { cols: number; rows: number }) => {
    // Terminal resizing handled automatically via consolidated stream service
  }, []);

  // Map new status to old status type for compatibility
  const compatStatus: 'running' | 'ended' | 'error' = useMemo(() => {
    switch (status) {
      case 'connecting':
      case 'live':
        return 'running';
      case 'replay':
      case 'ended':
        return 'ended';
      case 'error':
        return 'error';
      default:
        return 'running';
    }
  }, [status]);

  return {
    content,
    status: compatStatus,
    lastChunk,
    lastChunkRevision,
    sendInput,
    resize,
  };
}
