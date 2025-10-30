import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import api from '../../../hooks/api';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';

type TerminalStreamStatus = 'running' | 'ended' | 'completed' | 'error';

interface UseTerminalStreamParams {
  sessionId: string;
  streamId: string;
  title?: string | null;
  terminalSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  initialContent?: string;
  enabled?: boolean;
  skipStoreUpdate?: boolean;
  agentId?: string | null;
}

interface UseTerminalStreamResult {
  content: string;
  status: TerminalStreamStatus;
  sendInput: (data: string) => void;
  resize: (dimensions: { cols: number; rows: number }) => void;
}

interface RegistryEntry {
  key: string;
  sessionId: string;
  streamId: string;
  title: string;
  resolvedTerminalSessionId: string;
  agentId: string | null;
  metadata: Record<string, unknown> | null;
  content: string;
  status: TerminalStreamStatus;
  eventSource: EventSource | null;
  reconnectTimer: number | null;
  subscribers: Set<(state: { content: string; status: TerminalStreamStatus }) => void>;
  pendingUserInput: {
    buffer: string;
    timerId: number | null;
  };
  skipStoreUpdate: boolean;
}

const registry = new Map<string, RegistryEntry>();
const MAX_TERMINAL_BUFFER = 200000;
const USER_MESSAGE_FLUSH_DELAY = 1300;
const USER_MESSAGE_MAX_CHARS = 2000;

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

const normalizeTerminalIdentifier = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  let trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  // Strip query strings or fragments that can appear in persisted metadata
  const queryIndex = trimmed.indexOf('?');
  if (queryIndex !== -1) {
    trimmed = trimmed.slice(0, queryIndex);
  }
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex !== -1) {
    trimmed = trimmed.slice(0, hashIndex);
  }

  // If the identifier looks like a namespaced value (`foo:bar`), prefer the suffix
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').map(part => part.trim());
    const suffixCandidate = parts[parts.length - 1];
    if (suffixCandidate) {
      trimmed = suffixCandidate;
    }
  }

  const prefixPatterns = [
    /^terminal[_-]+/i,
    /^headless[_-]+/i,
    /^interactive[_-]+/i,
    /^pty[_-]+/i,
  ];

  for (const pattern of prefixPatterns) {
    if (pattern.test(trimmed)) {
      trimmed = trimmed.replace(pattern, '');
      break;
    }
  }

  trimmed = trimmed.replace(/^[\s_-]+/, '').trim();
  return trimmed || null;
};

const collectTerminalIdentifierCandidates = (
  metadata: Record<string, unknown> | null | undefined
): string[] => {
  if (!metadata) {
    return [];
  }

  const results: string[] = [];
  const seen = new Set<unknown>();

  const enqueue = (candidate: unknown) => {
    const normalized = normalizeTerminalIdentifier(candidate);
    if (normalized && !results.includes(normalized)) {
      results.push(normalized);
    }
  };

  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') {
      enqueue(value);
      return;
    }

    if (seen.has(value)) {
      return;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      value.forEach(item => visit(item));
      return;
    }

    const record = value as Record<string, unknown>;
    const directKeys = [
      'terminalSessionId',
      'terminalId',
      'terminal_id',
      'terminalStreamId',
      'terminal_stream_id',
      'terminal',
      'sessionId',
      'session_id',
      'id',
      'streamId',
      'stream_id',
    ];

    for (const key of directKeys) {
      if (!(key in record)) {
        continue;
      }
      const candidate = record[key];
      if (typeof candidate === 'string') {
        enqueue(candidate);
      } else if (candidate && typeof candidate === 'object') {
        visit(candidate);
      }
    }

    const nestedKeys = ['metadata', '_meta', 'result', 'data', 'info'];
    for (const nestedKey of nestedKeys) {
      if (record[nestedKey] && typeof record[nestedKey] === 'object') {
        visit(record[nestedKey] as Record<string, unknown>);
      }
    }

    if (Array.isArray(record.outputs)) {
      record.outputs.forEach(item => visit(item));
    }
  };

  visit(metadata);
  return results;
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
  const candidates: string[] = [];
  const enqueue = (candidate: unknown) => {
    const normalized = normalizeTerminalIdentifier(candidate);
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  enqueue(explicitTerminalSessionId);

  collectTerminalIdentifierCandidates(metadata).forEach(value => enqueue(value));

  if (typeof streamId === 'string' && streamId.trim()) {
    const trimmed = streamId.trim();
    enqueue(trimmed);
    if (trimmed.includes(':')) {
      const parts = trimmed.split(':').map(part => part.trim());
      const suffixCandidate = parts[parts.length - 1];
      enqueue(suffixCandidate);
    }
  }

  if (typeof sessionId === 'string' && sessionId.trim()) {
    enqueue(sessionId);
  }

  return candidates.length > 0 ? candidates[0] : null;
};
const getTerminalStreamPathPrefix = (): string => {
  if (typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__ === true) {
    return '/streams';
  }
  return '/terminal-stream';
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

const broadcast = (entry: RegistryEntry) => {
  const snapshot = {
    content: entry.content,
    status: entry.status,
  };
  entry.subscribers.forEach(subscriber => {
    try {
      subscriber(snapshot);
    } catch (error) {
      console.warn('[TerminalStream] Subscriber update failed:', error);
    }
  });
};

const updateStoreSnapshot = (entry: RegistryEntry) => {
  if (entry.skipStoreUpdate) {
    return;
  }
  const { updateLiveStream } = useSessionStreamingStore.getState();
  updateLiveStream(entry.sessionId, {
    streamId: entry.streamId,
    title: entry.title,
    streamType: 'terminal',
    status: entry.status,
    updatedAt: Date.now(),
    toolName: entry.title,
    agentId: entry.agentId ?? undefined,
    media: {
      kind: 'text',
      text: entry.content,
      label: entry.title,
      format: 'ansi',
      metadata: entry.metadata ?? null,
    },
    interaction: {
      actions: ['type'],
      target: 'terminal',
      requiresFocus: true,
    },
  });
};

const stripAnsiSequences = (value: string): string => value.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

const normalizeTerminalInputForDisplay = (value: string): string => {
  const withoutAnsi = stripAnsiSequences(value);
  return withoutAnsi.replace(/\r/g, '\n');
};

const EXIT_STATUS_PATTERN = /\[process exited with code (-?\d+)\]/;

const buildUserInputMessage = (rawInput: string): { content: string; truncated: boolean } => {
  const normalized = normalizeTerminalInputForDisplay(rawInput);
  const trimmed = normalized.trimEnd();

  if (!trimmed) {
    return {
      content: '⌨️ User sent control input to the terminal.',
      truncated: false,
    };
  }

  const isTruncated = trimmed.length > USER_MESSAGE_MAX_CHARS;
  const slice = isTruncated ? trimmed.slice(-USER_MESSAGE_MAX_CHARS) : trimmed;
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

const startConnection = (entry: RegistryEntry) => {
  if (entry.eventSource) {
    return;
  }

  const connect = () => {
    const agentParam =
      entry.agentId && entry.agentId.length > 0
        ? `&agentId=${encodeURIComponent(entry.agentId)}`
        : '';
    const basePath = getTerminalStreamPathPrefix();
    const streamUrl = api.resolveUrl(
      `${basePath}/${encodeURIComponent(entry.resolvedTerminalSessionId)}/stream?stream=${encodeURIComponent(entry.streamId)}${agentParam}`
    );

    console.info('[TerminalStream] Opening stream connection', {
      streamId: entry.streamId,
      sessionId: entry.resolvedTerminalSessionId,
      agentId: entry.agentId,
      url: streamUrl,
      hasAgentId: Boolean(entry.agentId),
    });

    try {
      const source = new EventSource(streamUrl, { withCredentials: true });
      entry.eventSource = source;

      source.onopen = () => {
        console.info('[TerminalStream] Stream connection established', {
          streamId: entry.streamId,
          sessionId: entry.resolvedTerminalSessionId,
        });
      };

      source.onmessage = event => {
        if (!event?.data) {
          return;
        }

        try {
          const payload = JSON.parse(event.data) as {
            type: 'init' | 'data' | 'exit';
            chunk?: string;
          };

          if (payload.type === 'init') {
            const next = (payload.chunk ?? '').slice(-MAX_TERMINAL_BUFFER);
            entry.content = next;
            entry.status = 'running';
            broadcast(entry);
            updateStoreSnapshot(entry);
          } else if (payload.type === 'data') {
            const chunk = payload.chunk ?? '';
            if (chunk.length > 0) {
              entry.content = (entry.content + chunk).slice(-MAX_TERMINAL_BUFFER);
              entry.status = 'running';
              broadcast(entry);
              updateStoreSnapshot(entry);
            }
          } else if (payload.type === 'exit') {
            const chunk = payload.chunk ?? '\r\n[process exited]\r\n';
            entry.content = (entry.content + chunk).slice(-MAX_TERMINAL_BUFFER);
            const exitMatch = EXIT_STATUS_PATTERN.exec(entry.content);
            if (exitMatch) {
              const code = Number.parseInt(exitMatch[1] ?? '', 10);
              entry.status = Number.isFinite(code) && code === 0 ? 'completed' : 'error';
            } else {
              entry.status = 'ended';
            }
            broadcast(entry);
            updateStoreSnapshot(entry);
          }
        } catch (error) {
          console.warn('[TerminalStream] Failed to parse terminal payload:', error);
        }
      };

      source.onerror = () => {
        console.warn('[TerminalStream] SSE connection error, scheduling reconnect...', {
          streamId: entry.streamId,
          sessionId: entry.resolvedTerminalSessionId,
        });
        source.close();
        entry.eventSource = null;
        if (entry.reconnectTimer !== null) {
          window.clearTimeout(entry.reconnectTimer);
          entry.reconnectTimer = null;
        }
        entry.reconnectTimer = window.setTimeout(connect, 2000);
      };
    } catch (error) {
      console.error('[TerminalStream] Failed to open EventSource:', error);
      entry.reconnectTimer = window.setTimeout(connect, 3000);
    }
  };

  connect();
};

const disposeEntry = (entry: RegistryEntry) => {
  if (entry.eventSource) {
    entry.eventSource.close();
    entry.eventSource = null;
  }
  if (entry.reconnectTimer !== null) {
    window.clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = null;
  }
  if (entry.pendingUserInput.timerId !== null) {
    window.clearTimeout(entry.pendingUserInput.timerId);
    entry.pendingUserInput.timerId = null;
  }
  entry.pendingUserInput.buffer = '';
  registry.delete(entry.key);
};

const ensureEntry = ({
  sessionId,
  streamId,
  title,
  terminalSessionId,
  metadata,
  initialContent,
  skipStoreUpdate = false,
  agentId,
}: UseTerminalStreamParams): RegistryEntry => {
  const key = `${sessionId}:${streamId}`;
  const existing = registry.get(key);
  const explicitTerminalId =
    typeof terminalSessionId === 'string' && terminalSessionId.trim().length > 0
      ? terminalSessionId.trim()
      : null;
  const metadataRecord =
    metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : null;
  const explicitAgentIdParam =
    typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
  const derivedTerminalSessionId =
    resolveTerminalSessionIdentifier({
      sessionId,
      streamId,
      explicitTerminalSessionId: explicitTerminalId,
      metadata: metadataRecord,
    }) ?? sessionId;
  const globalAgentId = getGlobalAgentId();
  const resolvedAgentId =
    extractAgentId(metadataRecord) ?? explicitAgentIdParam ?? globalAgentId ?? null;

  if (existing) {
    existing.skipStoreUpdate = skipStoreUpdate;
    if (!existing.pendingUserInput) {
      existing.pendingUserInput = { buffer: '', timerId: null };
    }
    existing.sessionId = sessionId;
    existing.title = title ?? existing.title;
    existing.resolvedTerminalSessionId = derivedTerminalSessionId;
    if (metadataRecord) {
      existing.metadata = metadataRecord;
      const agentCandidate = extractAgentId(metadataRecord);
      if (agentCandidate) {
        existing.agentId = agentCandidate;
      }
    }
    if (!existing.agentId && explicitAgentIdParam) {
      existing.agentId = explicitAgentIdParam;
    }
    if (!existing.agentId && globalAgentId) {
      existing.agentId = globalAgentId;
    }
    if (typeof initialContent === 'string' && initialContent.length > existing.content.length) {
      existing.content = initialContent;
      broadcast(existing);
      updateStoreSnapshot(existing);
    }
    startConnection(existing);
    return existing;
  }

  const entry: RegistryEntry = {
    key,
    sessionId,
    streamId,
    title: title ?? 'Terminal',
    resolvedTerminalSessionId: derivedTerminalSessionId,
    agentId: resolvedAgentId,
    metadata: metadataRecord ?? null,
    content: initialContent ?? '',
    status: 'running',
    eventSource: null,
    reconnectTimer: null,
    subscribers: new Set(),
    pendingUserInput: {
      buffer: '',
      timerId: null,
    },
    skipStoreUpdate,
  };

  registry.set(key, entry);
  startConnection(entry);
  return entry;
};

export function useTerminalStream({
  sessionId,
  streamId,
  title,
  terminalSessionId,
  metadata,
  initialContent,
  enabled = true,
  skipStoreUpdate = false,
  agentId,
}: UseTerminalStreamParams): UseTerminalStreamResult {
  const metadataRef = useRef(metadata);
  useEffect(() => {
    metadataRef.current = metadata;
  }, [metadata]);

  const stateRef = useRef<{ content: string; status: TerminalStreamStatus }>({
    content: initialContent ?? '',
    status: 'running',
  });
  const [, forceRender] = useState(0);

  const entryRef = useRef<RegistryEntry | null>(null);
  const disabled = !enabled || !sessionId || !streamId;

  const postUserInputMessage = useCallback((entry: RegistryEntry, rawInput: string) => {
    if (!entry.sessionId) {
      return;
    }

    const { content, truncated } = buildUserInputMessage(rawInput);
    const body: Record<string, unknown> = {
      content,
      metadata: {
        source: 'user',
        action: 'terminal_type',
        toolName: '1p_terminal_terminal_type',
        streamType: 'terminal',
        streamId: entry.streamId,
        terminalSessionId: entry.resolvedTerminalSessionId,
        rawInput,
        truncated,
      },
    };

    if (entry.agentId) {
      body.agentId = entry.agentId;
    }

    void api
      .call({
        method: 'POST',
        path: '/sessions/:sessionId/user-message',
        params: { sessionId: entry.sessionId },
        body,
      })
      .catch(error => {
        console.warn('[TerminalStream] Failed to log terminal user message:', error);
      });
  }, []);

  const queueUserInputMessage = useCallback(
    (entry: RegistryEntry, chunk: string) => {
      if (!entry.sessionId) {
        return;
      }

      const pending = entry.pendingUserInput ?? {
        buffer: '',
        timerId: null,
      };
      entry.pendingUserInput = pending;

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
        postUserInputMessage(entry, buffered);
      };

      if (/\r|\n/.test(chunk)) {
        flushBuffer();
      } else {
        if (pending.timerId !== null) {
          window.clearTimeout(pending.timerId);
        }
        pending.timerId = window.setTimeout(() => {
          flushBuffer();
        }, USER_MESSAGE_FLUSH_DELAY);
      }
    },
    [postUserInputMessage]
  );

  useEffect(() => {
    if (disabled) {
      entryRef.current = null;
      stateRef.current = {
        content: initialContent ?? '',
        status: 'running',
      };
      return;
    }

    const entry = ensureEntry({
      sessionId,
      streamId,
      title,
      terminalSessionId,
      metadata,
      initialContent,
      skipStoreUpdate,
      agentId,
    });
    entryRef.current = entry;

    const subscriber = (next: { content: string; status: TerminalStreamStatus }) => {
      stateRef.current = next;
      forceRender(value => value + 1);
    };

    entry.subscribers.add(subscriber);
    subscriber({ content: entry.content, status: entry.status });

    return () => {
      entry.subscribers.delete(subscriber);
      if (entry.subscribers.size === 0) {
        disposeEntry(entry);
      }
      entryRef.current = null;
    };
  }, [sessionId, streamId, title, terminalSessionId, metadata, initialContent, disabled, agentId, skipStoreUpdate]);

  const sendInput = useCallback(
    (data: string) => {
      if (disabled) {
        return;
      }
      const preview = data.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
      console.debug('[TerminalStream] sendInput()', {
        sessionKey: `${sessionId}:${streamId}`,
        length: data.length,
        preview: preview.length > 64 ? `${preview.slice(0, 61)}…` : preview,
      });
      const entry = entryRef.current;
      if (!entry) {
        return;
      }

      const trimmedAgentId = entry.agentId ? entry.agentId.trim() : '';
      const conversationSessionId = entry.sessionId?.trim();

      const queueUserLog = () => {
        if (conversationSessionId) {
          queueUserInputMessage(entry, data);
        }
      };

      const fallbackToStreamInput = () => {
        const basePath = getTerminalStreamPathPrefix();
        console.debug('[TerminalStream] POST input to terminal stream', {
          terminalSessionId: entry.resolvedTerminalSessionId,
          dataLength: data.length,
        });
        void api
          .call({
            method: 'POST',
            path: `${basePath}/:sessionId/input`,
            params: { sessionId: entry.resolvedTerminalSessionId },
            body: { data },
          })
          .catch(error => {
            console.warn('[TerminalStream] Failed to send terminal input:', error);
          });
      };

      if (trimmedAgentId && conversationSessionId) {
        queueUserLog();
        void api
          .call({
            method: 'POST',
            path: '/agents/:agentId/tools/execute',
            params: { agentId: trimmedAgentId },
            body: {
              jsonrpc: '2.0',
              id: `terminal_type-${Date.now()}`,
              params: {
                name: '1p_terminal_terminal_type',
                arguments: {
                  text_to_be_typed: data,
                  terminal_id: entry.resolvedTerminalSessionId,
                  __userInitiated: true,
                },
              },
              _meta: {
                sessionId: conversationSessionId,
                conversationSessionId,
                stream: false,
                source: 'user',
                toolSource: 'user',
                terminalSessionId: entry.resolvedTerminalSessionId,
              },
            },
          })
          .catch(error => {
            console.warn('[TerminalStream] Falling back to direct terminal input:', error);
            fallbackToStreamInput();
          });
      } else {
        console.debug('[TerminalStream] fallbackToStreamInput() via terminal-stream API');
        fallbackToStreamInput();
      }
    },
    [queueUserInputMessage]
  );

  const resize = useCallback((dimensions: { cols: number; rows: number }) => {
    if (disabled) {
      return;
    }
    const entry = entryRef.current;
    if (!entry) {
      return;
    }
    const basePath = getTerminalStreamPathPrefix();
    void api
      .call({
        method: 'POST',
        path: `${basePath}/:sessionId/resize`,
        params: { sessionId: entry.resolvedTerminalSessionId },
        body: dimensions,
      })
      .catch(error => {
        console.warn('[TerminalStream] Failed to update terminal size:', error);
      });
  }, []);

  const snapshot = stateRef.current;

  const content = useMemo(() => snapshot.content, [snapshot.content, stateRef.current]);
  const status = useMemo(() => snapshot.status, [snapshot.status, stateRef.current]);

  if (disabled) {
    return {
      content: initialContent ?? '',
      status: 'running' as TerminalStreamStatus,
      sendInput: () => {},
      resize: () => {},
    };
  }

  return {
    content,
    status,
    sendInput,
    resize,
  };
}
