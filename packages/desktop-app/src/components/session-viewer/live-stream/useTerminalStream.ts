import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import api from '../../../hooks/api';
import { normalizeTerminalStreamId, useSessionStreamingStore } from '../../../stores/sessionStreamingStore';

type TerminalStreamStatus = 'running' | 'ended' | 'error';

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
  lastChunk: string | null;
  lastChunkRevision: number;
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
  transport: 'fetch-sse';
  connectionActive: boolean;
  createdAt: number;
  abortController: AbortController | null;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  reconnectTimer: number | null;
  subscribers: Set<
    (state: { content: string; status: TerminalStreamStatus; chunk?: string | null }) => void
  >;
  pendingUserInput: {
    buffer: string;
    timerId: number | null;
  };
  skipStoreUpdate: boolean;
  lastBroadcastTime: number;
  pendingBroadcast: number | null;
  privacyMode: 'standard' | 'private';
  pendingChunks: string[];
  chunkRevision: number;
}

const registry = new Map<string, RegistryEntry>();
const MAX_TERMINAL_BUFFER = 200000;
const USER_MESSAGE_FLUSH_DELAY = 1300;
const USER_MESSAGE_MAX_CHARS = 2000;
const BROADCAST_THROTTLE_MS = 50; // Throttle broadcasts to max 20 updates/second
const TERMINAL_TEXT_TRUNCATE = 200000;

const normalizeStreamChunk = (chunk: string): string => (chunk ? chunk.replace(/\u0000/g, '') : '');

const appendTerminalText = (previous: string, addition: string): string => {
  if (!addition) {
    return previous;
  }

  let output = previous;
  const normalizedAddition = addition.replace(/\u0000/g, '');

  const removeCurrentLine = () => {
    const lastNewline = output.lastIndexOf('\n');
    if (lastNewline === -1) {
      output = '';
    } else {
      output = output.slice(0, lastNewline + 1);
    }
  };

  for (let index = 0; index < normalizedAddition.length; index += 1) {
    const char = normalizedAddition[index];

    if (char === '\r') {
      const nextChar = normalizedAddition[index + 1];
      if (nextChar === '\n') {
        output += '\n';
        index += 1;
      } else {
        removeCurrentLine();
      }
      continue;
    }

    if (char === '\b') {
      if (output.length > 0) {
        output = output.slice(0, -1);
      }
      continue;
    }

    output += char;
  }

  if (output.length > TERMINAL_TEXT_TRUNCATE) {
    return output.slice(output.length - TERMINAL_TEXT_TRUNCATE);
  }
  return output;
};

type StreamPayload = {
  type: 'init' | 'data' | 'exit';
  chunk?: string;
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
  // If an explicit terminal session ID is provided, use it directly without normalization
  // This is critical for inline terminals that receive IDs from backend APIs
  if (typeof explicitTerminalSessionId === 'string' && explicitTerminalSessionId.trim().length > 0) {
    return explicitTerminalSessionId.trim();
  }

  // Try to extract terminal ID from metadata (for replayed sessions)
  if (metadata) {
    const metadataTerminalId =
      metadata.terminalSessionId ??
      metadata.terminalId ??
      metadata.terminal_id;

    if (typeof metadataTerminalId === 'string' && metadataTerminalId.trim().length > 0) {
      return metadataTerminalId.trim();
    }
  }

  // Attempt to derive terminal ID from the streamId (sessionId:terminal_<id>)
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

  // Fallback to sessionId (will be used for both terminal lookup and session context)
  return sessionId && sessionId.trim().length > 0 ? sessionId.trim() : null;
};
const getTerminalStreamPathPrefix = (): string => '/terminal-stream';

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

const broadcastImmediate = (entry: RegistryEntry) => {
  let chunkPayload: string | null = null;
  if (entry.pendingChunks.length > 0) {
    chunkPayload = entry.pendingChunks.join('');
    entry.pendingChunks = [];
    entry.chunkRevision += 1;
  }
  const snapshot = {
    content: entry.content,
    status: entry.status,
    chunk: chunkPayload,
    chunkRevision: entry.chunkRevision,
  };
  entry.subscribers.forEach(subscriber => {
    try {
      subscriber(snapshot);
    } catch (error) {
      console.warn('[TerminalStream] Subscriber update failed:', error);
    }
  });
};

const broadcast = (entry: RegistryEntry, immediate = false) => {
  const now = Date.now();

  // Always broadcast immediately for status changes or if immediate flag is set
  if (immediate || entry.status !== 'running') {
    if (entry.pendingBroadcast) {
      clearTimeout(entry.pendingBroadcast);
      entry.pendingBroadcast = null;
    }
    entry.lastBroadcastTime = now;
    broadcastImmediate(entry);
    return;
  }

  // Throttle broadcasts for running terminal output
  const timeSinceLastBroadcast = now - entry.lastBroadcastTime;

  if (timeSinceLastBroadcast >= BROADCAST_THROTTLE_MS) {
    // Enough time has passed, broadcast immediately
    if (entry.pendingBroadcast) {
      clearTimeout(entry.pendingBroadcast);
      entry.pendingBroadcast = null;
    }
    entry.lastBroadcastTime = now;
    broadcastImmediate(entry);
  } else if (!entry.pendingBroadcast) {
    // Schedule a broadcast for later
    const delay = BROADCAST_THROTTLE_MS - timeSinceLastBroadcast;
    entry.pendingBroadcast = window.setTimeout(() => {
      entry.pendingBroadcast = null;
      entry.lastBroadcastTime = Date.now();
      broadcastImmediate(entry);
    }, delay);
  }
  // else: There's already a pending broadcast, let it handle this update
};

const updateStoreSnapshot = (entry: RegistryEntry) => {
  if (entry.skipStoreUpdate) {
    return;
  }
  const { updateLiveStream } = useSessionStreamingStore.getState();

  const normalizedContent = normalizeStreamChunk(entry.content);

  updateLiveStream(entry.sessionId, {
    streamId: entry.streamId,
    title: entry.title,
    streamType: 'terminal',
    status: entry.status,
    createdAt: entry.createdAt,
    updatedAt: Date.now(),
    media: {
      kind: 'text',
      text: normalizedContent,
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

const handleStreamPayload = (entry: RegistryEntry, payload: StreamPayload) => {
  console.log('[useTerminalStream] handleStreamPayload:', {
    streamId: entry.streamId,
    payloadType: payload.type,
    chunkLength: payload.chunk?.length ?? 0,
    currentContentLength: entry.content.length,
    chunkPreview: payload.chunk ? payload.chunk.substring(0, 100) : '',
  });

  if (payload.type === 'init') {
    const rawInitChunk = payload.chunk ?? '';
    const nextChunk = normalizeStreamChunk(rawInitChunk);
    const next = appendTerminalText('', nextChunk).slice(-MAX_TERMINAL_BUFFER);
    console.log('[useTerminalStream] Init payload processed:', {
      streamId: entry.streamId,
      chunkLength: nextChunk.length,
      finalContentLength: next.length,
      wasTruncated: next.length < nextChunk.length,
    });
    entry.content = next;
    entry.status = 'running';
    entry.connectionActive = true;
    broadcast(entry);
    updateStoreSnapshot(entry);
    return;
  }

  if (payload.type === 'data') {
    const rawChunk = payload.chunk ?? '';
    if (rawChunk.length === 0) {
      return;
    }
    entry.pendingChunks.push(rawChunk);
    const chunk = normalizeStreamChunk(rawChunk);
    const previousLength = entry.content.length;
    entry.content = appendTerminalText(entry.content, chunk).slice(-MAX_TERMINAL_BUFFER);
    console.log('[useTerminalStream] Data payload processed:', {
      streamId: entry.streamId,
      chunkLength: chunk.length,
      previousContentLength: previousLength,
      newContentLength: entry.content.length,
      wasTruncated: entry.content.length < (previousLength + chunk.length),
    });
    entry.status = 'running';
    entry.connectionActive = true;
    broadcast(entry);
    updateStoreSnapshot(entry);
    return;
  }

  if (payload.type === 'exit') {
    const rawChunk = payload.chunk ?? '';
    if (rawChunk) {
      entry.pendingChunks.push(rawChunk);
    }
    const chunk = normalizeStreamChunk(rawChunk);
    const previousLength = entry.content.length;
    entry.content = appendTerminalText(entry.content, chunk).slice(-MAX_TERMINAL_BUFFER);
    console.log('[useTerminalStream] Exit payload processed:', {
      streamId: entry.streamId,
      chunkLength: chunk.length,
      previousContentLength: previousLength,
      finalContentLength: entry.content.length,
    });
    const exitMatch = EXIT_STATUS_PATTERN.exec(entry.content);
    if (exitMatch) {
      const code = Number.parseInt(exitMatch[1] ?? '', 10);
      entry.status = Number.isFinite(code) && code === 0 ? 'ended' : 'error';
    } else {
      entry.status = 'ended';
    }
    entry.connectionActive = false;
    broadcast(entry, true);
    updateStoreSnapshot(entry);
  }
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
  if (entry.connectionActive || entry.reconnectTimer !== null) {
    return;
  }

  const connect = () => {
    const basePath = getTerminalStreamPathPrefix();
    const query = new URLSearchParams();
    query.set('stream', entry.streamId);
    if (entry.sessionId && entry.sessionId.length > 0) {
      query.set('sessionId', entry.sessionId);
    }
    if (entry.agentId && entry.agentId.length > 0) {
      query.set('agentId', entry.agentId);
    }
    const streamPath = `${basePath}/${encodeURIComponent(entry.resolvedTerminalSessionId)}/stream?${query.toString()}`;
    const streamUrl = api.resolveUrl(streamPath);

    console.info('[TerminalStream] Opening stream connection', {
      streamId: entry.streamId,
      sessionId: entry.resolvedTerminalSessionId,
      agentId: entry.agentId,
      url: streamUrl,
      hasAgentId: Boolean(entry.agentId),
      transport: 'auto',
    });

    if (typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__ === true) {
      console.info('[TerminalStream] Skipping live connection in public chat mode');
      entry.transport = 'fetch-sse';
      entry.connectionActive = false;
      entry.abortController = null;
      entry.reader = null;
      return;
    }

    entry.transport = 'fetch-sse';
    entry.connectionActive = true;
    entry.abortController = null;
    entry.reader = null;

    const controller = new AbortController();
    entry.abortController = controller;

    (async () => {
      try {
        const response = await api.call<Response>({
          method: 'GET',
          path: streamPath,
          rawResponse: true,
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
            Pragma: 'no-cache',
          },
        });

        if (!response.body) {
          throw new Error('Terminal stream response has no body');
        }

        const reader = response.body.getReader();
        entry.reader = reader;
        const decoder = new TextDecoder();
        let buffer = '';

        const processBuffer = (final = false) => {
          let delimiterIndex = buffer.indexOf('\n\n');
          while (delimiterIndex !== -1) {
            const rawEvent = buffer.slice(0, delimiterIndex);
            buffer = buffer.slice(delimiterIndex + 2);
            handleRawEvent(rawEvent);
            delimiterIndex = buffer.indexOf('\n\n');
          }
          if (final && buffer.trim().length > 0) {
            handleRawEvent(buffer);
            buffer = '';
          }
        };

        const handleRawEvent = (rawEvent: string) => {
          const lines = rawEvent.split('\n');
          const dataLines = lines
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart());
          if (dataLines.length === 0) {
            return;
          }
          const data = dataLines.join('\n');
          if (!data) {
            return;
          }
          try {
            const payload = JSON.parse(data) as StreamPayload;
            handleStreamPayload(entry, payload);
          } catch (error) {
            console.warn('[TerminalStream] Failed to parse streamed payload:', {
              error,
              data,
            });
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              break;
            }
            if (!value) {
              continue;
            }
            buffer += decoder.decode(value, { stream: true });
            processBuffer(false);
          }
          buffer += decoder.decode();
          processBuffer(true);
        } finally {
          entry.reader = null;
          entry.abortController = null;
        }

        entry.connectionActive = false;

        if (controller.signal.aborted) {
          return;
        }

        if (entry.status !== 'ended' && entry.status !== 'error') {
          handleStreamPayload(entry, { type: 'exit', chunk: '' });
        }
      } catch (error) {
        entry.reader = null;
        entry.abortController = null;
        if (controller.signal.aborted) {
          entry.connectionActive = false;
          return;
        }

        entry.connectionActive = false;
        console.warn('[TerminalStream] Fetch-based terminal stream failed, scheduling retry', {
          streamId: entry.streamId,
          sessionId: entry.resolvedTerminalSessionId,
          error,
        });
        if (entry.reconnectTimer !== null) {
          window.clearTimeout(entry.reconnectTimer);
          entry.reconnectTimer = null;
        }
        entry.reconnectTimer = window.setTimeout(connect, 2000);
      }
    })();
  };

  connect();
};

const disposeEntry = (entry: RegistryEntry) => {
  console.log('[useTerminalStream] Disposing terminal stream entry:', {
    streamId: entry.streamId,
    sessionId: entry.sessionId,
    status: entry.status,
    connectionActive: entry.connectionActive,
    contentLength: entry.content.length,
    subscribersCount: entry.subscribers.size,
    reason: 'All subscribers removed',
  });

  if (entry.abortController) {
    console.log('[useTerminalStream] Aborting active connection during dispose');
    entry.abortController.abort();
    entry.abortController = null;
  }

  if (entry.reconnectTimer !== null) {
    window.clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = null;
  }
  if (entry.pendingUserInput.timerId !== null) {
    window.clearTimeout(entry.pendingUserInput.timerId);
    entry.pendingUserInput.timerId = null;
  }
  if (entry.pendingBroadcast !== null) {
    window.clearTimeout(entry.pendingBroadcast);
    entry.pendingBroadcast = null;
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
  const normalizedStreamId = normalizeTerminalStreamId(streamId);
  const key = `${sessionId}:${normalizedStreamId}`;
  const existing = registry.get(key);
  const explicitTerminalId =
    typeof terminalSessionId === 'string' && terminalSessionId.trim().length > 0
      ? terminalSessionId.trim()
      : null;
  const metadataRecord =
    metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : null;
  const explicitAgentIdParam =
    typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
  const metadataPrivacyMode =
    metadataRecord && typeof (metadataRecord as any).privacyMode === 'string'
      ? ((metadataRecord as any).privacyMode as string)
      : undefined;
  const metadataPrivacyFallback =
    metadataRecord && typeof (metadataRecord as any).privacy === 'string'
      ? ((metadataRecord as any).privacy as string)
      : undefined;
  const metadataPrivacy = metadataPrivacyMode ?? metadataPrivacyFallback;
  const explicitPrivacy: 'standard' | 'private' =
    metadataPrivacy === 'private' ? 'private' : 'standard';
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
    if (!Array.isArray(existing.pendingChunks)) {
      existing.pendingChunks = [];
    }
    existing.skipStoreUpdate = skipStoreUpdate;
    if (!existing.pendingUserInput) {
      existing.pendingUserInput = { buffer: '', timerId: null };
    }
    if (existing.lastBroadcastTime === undefined) {
      existing.lastBroadcastTime = 0;
    }
    if (existing.pendingBroadcast === undefined) {
      existing.pendingBroadcast = null;
    }
    existing.sessionId = sessionId;
    existing.streamId = normalizedStreamId;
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
    existing.privacyMode = explicitPrivacy;
    if (typeof initialContent === 'string' && initialContent.length > existing.content.length) {
      existing.content = initialContent;
      broadcast(existing);
      updateStoreSnapshot(existing);
    }

    // Don't start a new connection if terminal has ended
    if (
      existing.status === 'ended' ||
      existing.status === 'error'
    ) {
      return existing;
    }

    // Don't start connection if already connected or reconnecting
    if (existing.connectionActive || existing.abortController || existing.reconnectTimer !== null) {
      return existing;
    }

    startConnection(existing);
    return existing;
  }

  // Check the store for existing terminal status to prevent reconnecting to dead terminals
  // This handles the case where an entry was disposed (all subscribers left) but the
  // terminal has already ended. Without this check, we'd create a new entry with
  // status='running' and try to reconnect to a dead terminal.
  const storeState = useSessionStreamingStore.getState();
  const storeEntry = storeState.liveStreams[sessionId]?.[streamId];
  const storeStatus = storeEntry?.status;

  // Use store status if it's 'ended' or 'error', otherwise default to 'running'
  const initialStatus: TerminalStreamStatus =
    (storeStatus === 'ended' || storeStatus === 'error') ? storeStatus : 'running';

  const entry: RegistryEntry = {
    key,
    sessionId,
    streamId: normalizedStreamId,
    title: title ?? 'Terminal',
    resolvedTerminalSessionId: derivedTerminalSessionId,
    agentId: resolvedAgentId,
    metadata: metadataRecord ?? null,
    content: normalizeStreamChunk(initialContent ?? ''),
    status: initialStatus,
    transport: 'fetch-sse',
    connectionActive: false,
    createdAt: Date.now(),
    reconnectTimer: null,
    abortController: null,
    reader: null,
    subscribers: new Set(),
    pendingUserInput: {
      buffer: '',
      timerId: null,
    },
    skipStoreUpdate,
    lastBroadcastTime: 0,
    pendingBroadcast: null,
    privacyMode: explicitPrivacy,
    pendingChunks: [],
    chunkRevision: 0,
  };

  registry.set(key, entry);

  // Only start connection if terminal hasn't ended
  if (initialStatus !== 'ended' && initialStatus !== 'error') {
    startConnection(entry);
  } else {
    console.log('[TerminalStream] Skipping connection for already-ended terminal', {
      streamId: entry.streamId,
      sessionId: entry.sessionId,
      status: initialStatus,
    });
  }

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

const stateRef = useRef<{
  content: string;
  status: TerminalStreamStatus;
  chunk: string | null;
  chunkRevision: number;
}>({
  content: initialContent ?? '',
  status: 'running',
  chunk: null,
  chunkRevision: 0,
});
  const [, forceRender] = useState(0);

  const entryRef = useRef<RegistryEntry | null>(null);
  const disabled = !enabled || !sessionId || !streamId;

  const postUserInputMessage = useCallback((entry: RegistryEntry, rawInput: string) => {
    // DISABLED: User input messages are redundant when we have terminal backlog
    // The terminal backlog (stored in terminal.json) contains the complete PTY output
    // including all user input (echoed by the shell). Logging separate user input
    // messages creates duplicates in the conversation history.
    //
    // Keeping this function for potential future use, but returning early to prevent
    // duplicate content in session viewer.
    return;

    // eslint-disable-next-line no-unreachable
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
        chunk: null,
        chunkRevision: 0,
      };
      return;
    }

    const entry = ensureEntry({
      sessionId,
      streamId,
      title,
      terminalSessionId,
      metadata: metadataRef.current,
      initialContent,
      skipStoreUpdate,
      agentId,
    });
    entryRef.current = entry;

    const subscriber = (next: {
      content: string;
      status: TerminalStreamStatus;
      chunk?: string | null;
      chunkRevision?: number;
    }) => {
      stateRef.current = {
        content: next.content,
        status: next.status,
        chunk: next.chunk ?? null,
        chunkRevision:
          typeof next.chunkRevision === 'number' ? next.chunkRevision : stateRef.current.chunkRevision,
      };
      forceRender(value => value + 1);
    };

    entry.subscribers.add(subscriber);
    console.log('[useTerminalStream] Subscriber added:', {
      streamId: entry.streamId,
      totalSubscribers: entry.subscribers.size,
    });
    subscriber({
      content: entry.content,
      status: entry.status,
      chunk: null,
      chunkRevision: entry.chunkRevision,
    });

    return () => {
      entry.subscribers.delete(subscriber);
      console.log('[useTerminalStream] Subscriber removed:', {
        streamId: entry.streamId,
        remainingSubscribers: entry.subscribers.size,
        willDispose: entry.subscribers.size === 0,
      });
      if (entry.subscribers.size === 0) {
        disposeEntry(entry);
      }
      entryRef.current = null;
    };
  }, [sessionId, streamId, title, terminalSessionId, initialContent, disabled, agentId, skipStoreUpdate]);

  const sendInput = useCallback(
    (data: string) => {
      const entry = entryRef.current;
      if (!entry) {
        return;
      }

      const trimmedAgentId = entry.agentId ? entry.agentId.trim() : '';
      const conversationSessionId = entry.sessionId?.trim();
      const isPrivate = entry.privacyMode === 'private';

      const queueUserLog = () => {
        if (conversationSessionId) {
          queueUserInputMessage(entry, data);
        }
      };

      const fallbackToStreamInput = () => {
        const basePath = getTerminalStreamPathPrefix();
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

      if (!isPrivate && trimmedAgentId && conversationSessionId) {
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
            fallbackToStreamInput();
          });
      } else {
        fallbackToStreamInput();
      }
    },
    [queueUserInputMessage]
  );

  const resize = useCallback((dimensions: { cols: number; rows: number }) => {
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

  return {
    content: stateRef.current.content,
    status: stateRef.current.status,
    lastChunk: stateRef.current.chunk ?? null,
    lastChunkRevision: stateRef.current.chunkRevision,
    sendInput,
    resize,
  };
}
