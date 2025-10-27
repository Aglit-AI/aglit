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
}

const registry = new Map<string, RegistryEntry>();
const MAX_TERMINAL_BUFFER = 200000;
const isRemoteChatMode =
  typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__ === true;
const TERMINAL_STREAM_BASE_PATH = isRemoteChatMode ? '/streams' : '/terminal-stream';

const extractAgentId = (metadata: Record<string, unknown> | null | undefined): string | null => {
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }
  const direct = metadata.agentId ?? metadata['agent_id'];
  if (typeof direct === 'string' && direct.trim().length > 0) {
    return direct.trim();
  }
  return null;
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
  const { updateLiveStream } = useSessionStreamingStore.getState();
  updateLiveStream(entry.sessionId, {
    streamId: entry.streamId,
    title: entry.title,
    streamType: 'terminal',
    status: entry.status,
    updatedAt: Date.now(),
    toolName: entry.title,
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

const startConnection = (entry: RegistryEntry) => {
  if (entry.eventSource) {
    return;
  }

  const connect = () => {
    const agentParam =
      entry.agentId && entry.agentId.length > 0
        ? `&agentId=${encodeURIComponent(entry.agentId)}`
        : '';
    const streamUrl = api.resolveUrl(
      `${TERMINAL_STREAM_BASE_PATH}/${encodeURIComponent(entry.resolvedTerminalSessionId)}/stream?stream=${encodeURIComponent(entry.streamId)}${agentParam}`
    );

    try {
      const source = new EventSource(streamUrl, { withCredentials: true });
      entry.eventSource = source;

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
            entry.status = 'ended';
            broadcast(entry);
            updateStoreSnapshot(entry);
          }
        } catch (error) {
          console.warn('[TerminalStream] Failed to parse terminal payload:', error);
        }
      };

      source.onerror = () => {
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
}: UseTerminalStreamParams): RegistryEntry => {
  const key = `${sessionId}:${streamId}`;
  const existing = registry.get(key);
  const resolvedTerminalSessionId =
    terminalSessionId && terminalSessionId.trim().length > 0 ? terminalSessionId.trim() : sessionId;

  if (existing) {
    if (!existing.pendingUserInput) {
      existing.pendingUserInput = { buffer: '', timerId: null };
    }
    existing.sessionId = sessionId;
    existing.title = title ?? existing.title;
    existing.resolvedTerminalSessionId = resolvedTerminalSessionId;
    if (metadata && typeof metadata === 'object') {
      existing.metadata = metadata;
      const agentCandidate = extractAgentId(metadata);
      if (agentCandidate) {
        existing.agentId = agentCandidate;
      }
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
    resolvedTerminalSessionId,
    agentId: extractAgentId(metadata),
    metadata: metadata ?? null,
    content: initialContent ?? '',
    status: 'running',
    eventSource: null,
    reconnectTimer: null,
    subscribers: new Set(),
    pendingUserInput: {
      buffer: '',
      timerId: null,
    },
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
}: UseTerminalStreamParams): UseTerminalStreamResult {
  const noopResult = {
    content: initialContent ?? '',
    status: 'running' as TerminalStreamStatus,
    sendInput: () => {},
    resize: () => {},
  };

  if (!enabled || !sessionId || !streamId) {
    return noopResult;
  }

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

  useEffect(() => {
    const entry = ensureEntry({
      sessionId,
      streamId,
      title,
      terminalSessionId,
      metadata,
      initialContent,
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
  }, [sessionId, streamId, title, terminalSessionId, metadata, initialContent]);

  const sendInput = useCallback((data: string) => {
    const entry = entryRef.current;
    if (!entry) {
      return;
    }
    void api
      .call({
        method: 'POST',
        path: `${TERMINAL_STREAM_BASE_PATH}/:sessionId/input`,
        params: { sessionId: entry.resolvedTerminalSessionId },
        body: { data },
      })
      .catch(error => {
        console.warn('[TerminalStream] Failed to send terminal input:', error);
      });
  }, []);

  const resize = useCallback((dimensions: { cols: number; rows: number }) => {
    const entry = entryRef.current;
    if (!entry) {
      return;
    }
    void api
      .call({
        method: 'POST',
        path: `${TERMINAL_STREAM_BASE_PATH}/:sessionId/resize`,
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

  return {
    content,
    status,
    sendInput,
    resize,
  };
}
