import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import api from '../../../hooks/api';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { buildSessionAssetUrl } from '../../../utils/sessionAssetUtils';
import { ensureRemoteAgentContext, getApiUrl } from '../../../config/api';

type TerminalStreamStatus = 'running' | 'ended' | 'error';

export interface UseTerminalStreamParams {
  sessionId: string;
  streamId: string;
  title?: string | null;
  terminalSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  initialContent?: string;
  enabled?: boolean;
  agentId?: string | null;
  skipStoreUpdate?: boolean;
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
const hasVisibleContent = (value?: string | null): value is string =>
  Boolean(value && value.replace(/\s+/g, '').length > 0);
const TERMINAL_DEBUG = (() => {
  if (typeof window !== 'undefined') {
    const explicit = (window as any).__AGLIT_DEBUG_TERMINAL;
    if (typeof explicit === 'boolean') {
      return explicit;
    }
    const localFlag = window.localStorage?.getItem('AGLIT_DEBUG_TERMINAL');
    if (localFlag != null) {
      return localFlag !== '0' && localFlag.toLowerCase() !== 'false';
    }
    return true;
  }
  if (typeof process !== 'undefined') {
    const envFlag = process.env.AGLIT_DEBUG_TERMINAL;
    if (envFlag != null) {
      return envFlag !== '0' && envFlag.toLowerCase() !== 'false';
    }
    return process.env.NODE_ENV !== 'production';
  }
  return false;
})();

type PendingUserInputBuffer = {
  buffer: string;
  timerId: number | null;
};

const historyDecoder: TextDecoder | null =
  typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;

const decodeBase64TerminalHistory = (value: string): string | null => {
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }
  try {
    if (typeof window !== 'undefined' && typeof window.atob === 'function' && historyDecoder) {
      const binary = window.atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return historyDecoder.decode(bytes);
    }
    const globalBuffer = typeof globalThis !== 'undefined' ? (globalThis as any).Buffer : undefined;
    if (globalBuffer && typeof globalBuffer.from === 'function') {
      return globalBuffer.from(value, 'base64').toString('utf8');
    }
  } catch (error) {
    console.warn('[TerminalStream] Failed to decode base64 terminal history chunk:', error);
  }
  return null;
};

export const __decodeBase64TerminalHistoryForTests = decodeBase64TerminalHistory;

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
    const metadataTerminalId =
      metadata.terminalSessionId ?? metadata.terminalId ?? metadata.terminal_id;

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

export function useTerminalStream({
  sessionId,
  streamId,
  title: _title,
  terminalSessionId,
  metadata,
  initialContent,
  enabled = true,
  agentId,
  skipStoreUpdate = false,
}: UseTerminalStreamParams): UseTerminalStreamResult {
  const apiClient = api;

  const combinedInitialContent = useMemo(() => {
    if (hasVisibleContent(initialContent)) {
      TERMINAL_DEBUG &&
        console.debug('[TerminalStream] Seeding from initialContent', {
          streamId,
          length: initialContent?.length ?? 0,
        });
      return initialContent!;
    }
    if (typeof metadata?.terminalSnapshot === 'string' && hasVisibleContent(metadata.terminalSnapshot)) {
      TERMINAL_DEBUG &&
        console.debug('[TerminalStream] Seeding from metadata terminalSnapshot', {
          streamId,
          length: metadata.terminalSnapshot.length,
        });
      return metadata.terminalSnapshot;
    }
    TERMINAL_DEBUG && console.debug('[TerminalStream] No initial seed available', { streamId });
    return '';
  }, [initialContent, metadata?.terminalSnapshot, streamId]);

  const liveStreamEntry = useSessionStreamingStore(
    useCallback(
      state => {
        if (!sessionId) {
          return null;
        }
        const sessionStreams = state.liveStreams?.[sessionId];
        if (!sessionStreams) {
          return null;
        }
        // Try direct streamId lookup first
        const directMatch = sessionStreams[streamId];
        if (directMatch) {
          return directMatch;
        }
        // Fall back to searching by terminalSessionId in metadata
        // This handles cases where the stream is stored under a different key
        const terminalIdToMatch = terminalSessionId?.trim() || null;
        if (terminalIdToMatch) {
          for (const entry of Object.values(sessionStreams)) {
            if (entry?.streamType !== 'terminal') continue;
            const entryMetadata =
              entry.media?.kind === 'text' && entry.media.metadata
                ? (entry.media.metadata as Record<string, unknown>)
                : null;
            if (
              entryMetadata &&
              typeof entryMetadata.terminalSessionId === 'string' &&
              entryMetadata.terminalSessionId.trim() === terminalIdToMatch
            ) {
              return entry;
            }
          }
        }
        return null;
      },
      [sessionId, streamId, terminalSessionId]
    )
  );

  const chunkSnapshot = useSessionStreamingStore(
    useCallback(
      state => {
        if (!sessionId) {
          return null;
        }
        const sessionChunks = state.terminalChunks[sessionId];
        if (!sessionChunks) {
          return null;
        }
        return sessionChunks[streamId] ?? null;
      },
      [sessionId, streamId]
    )
  );

  const metadataRecord = useMemo(() => {
    if (metadata && typeof metadata === 'object') {
      return metadata;
    }
    const media = liveStreamEntry?.media;
    if (media && typeof media === 'object' && 'metadata' in media && media.metadata) {
      return media.metadata as Record<string, unknown>;
    }
    return null;
  }, [metadata, liveStreamEntry]);

  const activeSessionAgentId = useSessionStreamingStore(
    useCallback(
      state => {
        if (!sessionId) {
          return null;
        }
        const activeSession = state.activeSessions?.[sessionId];
        const agentIdValue = activeSession?.agentId;
        if (typeof agentIdValue === 'string' && agentIdValue.trim().length > 0) {
          return agentIdValue.trim();
        }
        return null;
      },
      [sessionId]
    )
  );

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
    () =>
      extractAgentId(metadataRecord) ?? agentId ?? activeSessionAgentId ?? globalAgentId ?? null,
    [metadataRecord, agentId, activeSessionAgentId, globalAgentId]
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

  const commandHistorySequenceRef = useRef<number | undefined>(undefined);

  const backlogAssetPath = useMemo(() => {
    if (metadataRecord && typeof metadataRecord === 'object') {
      const direct = (metadataRecord as Record<string, unknown>).terminalBacklogPath;
      if (typeof direct === 'string' && direct.trim().length > 0) {
        return direct.trim();
      }
    }
    if (liveStreamEntry?.media && typeof liveStreamEntry.media === 'object') {
      const mediaMetadata = (liveStreamEntry.media as { metadata?: Record<string, unknown> })
        .metadata;
      if (mediaMetadata && typeof mediaMetadata.terminalBacklogPath === 'string') {
        const pathValue = mediaMetadata.terminalBacklogPath.trim();
        if (pathValue.length > 0) {
          return pathValue;
        }
      }
    }
    return null;
  }, [metadataRecord, liveStreamEntry]);

  const shouldPrefetchBacklogAsset = Boolean(backlogAssetPath);

  const backlogSequenceHint = useMemo(() => {
    const candidates: Array<number | undefined> = [];
    if (metadataRecord && typeof metadataRecord.terminalSequence === 'number') {
      candidates.push(metadataRecord.terminalSequence as number);
    }
    if (liveStreamEntry?.media && typeof liveStreamEntry.media === 'object') {
      const mediaMetadata = (liveStreamEntry.media as { metadata?: Record<string, unknown> })
        .metadata;
      if (mediaMetadata && typeof mediaMetadata.terminalSequence === 'number') {
        candidates.push(mediaMetadata.terminalSequence as number);
      }
    }
    const fallbackSequence = commandHistorySequenceRef.current;
    if (typeof fallbackSequence === 'number') {
      candidates.push(fallbackSequence);
    }
    const numericCandidates = candidates.filter(
      value => typeof value === 'number' && Number.isFinite(value)
    ) as number[];
    return numericCandidates.length > 0 ? Math.max(...numericCandidates) : undefined;
  }, [metadataRecord, liveStreamEntry]);

  // On mount, prefer store content over initialContent if available
  // This ensures fullscreen mode and page switches show existing terminal content immediately
  const storeContent = useMemo(() => {
    if (liveStreamEntry?.media?.kind === 'text' && typeof liveStreamEntry.media.text === 'string') {
      const textValue = liveStreamEntry.media.text;
      if (hasVisibleContent(textValue)) {
        TERMINAL_DEBUG &&
          console.debug('[TerminalStream] Store content from live media text', {
            streamId,
            length: textValue.length,
          });
        return textValue;
      }
      const metadataSnapshot =
        typeof liveStreamEntry.media.metadata === 'object'
          ? (liveStreamEntry.media.metadata as Record<string, unknown>)
          : null;
      const fallbackSnapshot =
        metadataSnapshot && typeof metadataSnapshot.terminalSnapshot === 'string'
          ? metadataSnapshot.terminalSnapshot
          : undefined;
      if (fallbackSnapshot && hasVisibleContent(fallbackSnapshot)) {
        TERMINAL_DEBUG &&
          console.debug('[TerminalStream] Store content from live metadata snapshot', {
            streamId,
            length: fallbackSnapshot.length,
          });
        return fallbackSnapshot;
      }
    }
    return null;
  }, [liveStreamEntry, streamId]);

  const initialSeed = storeContent ?? combinedInitialContent ?? '';
  // Determine if we have content at mount time (from store or prop)
  const hasInitialContent = initialSeed.length > 0;

  const [content, setContent] = useState<string>(() => initialSeed);
  const contentRef = useRef(content);
  useEffect(() => {
    contentRef.current = content;
  }, [content]);
  const [status, setStatus] = useState<TerminalStreamStatus>('running');
  const [lastChunk, setLastChunk] = useState<string | null>(null);
  const [lastChunkRevision, setLastChunkRevision] = useState(0);
  const lastSequenceRef = useRef<number>(0);
  // If we have content at mount, mark as hydrated to prevent overwriting
  const historyHydratedRef = useRef(hasInitialContent);
  const hasRealtimeUpdatesRef = useRef(hasInitialContent && Boolean(storeContent));
  const latestInitialContentRef = useRef(initialSeed);
  const lastAppliedContentRef = useRef(initialSeed);

  const applyContentUpdate = useCallback((nextValue: string, options?: { force?: boolean }) => {
    if (!options?.force && contentRef.current === nextValue) {
      return;
    }
    lastAppliedContentRef.current = nextValue;
    latestInitialContentRef.current = nextValue;
    setContent(nextValue);
  }, []);

  useEffect(() => {
    const nextSeed = combinedInitialContent ?? '';
    latestInitialContentRef.current = nextSeed;
    if (hasRealtimeUpdatesRef.current || historyHydratedRef.current) {
      return;
    }
    if (lastAppliedContentRef.current === nextSeed) {
      return;
    }
    lastAppliedContentRef.current = nextSeed;
    applyContentUpdate(nextSeed, { force: true });
  }, [combinedInitialContent, applyContentUpdate]);

  const resetStreamState = useCallback(() => {
    const seedContent = latestInitialContentRef.current;
    hasRealtimeUpdatesRef.current = false;
    historyHydratedRef.current = false;
    lastSequenceRef.current = 0;
    applyContentUpdate(seedContent, { force: true });
    setStatus('running');
    setLastChunk(null);
    setLastChunkRevision(0);
  }, [applyContentUpdate]);

  // Only reset when sessionId or streamId actually changes to a different value
  // Use refs to track previous values and avoid resetting on remount with same IDs
  const prevSessionIdRef = useRef<string | null>(null);
  const prevStreamIdRef = useRef<string | null>(null);

  useEffect(() => {
    const sessionChanged =
      prevSessionIdRef.current !== null && prevSessionIdRef.current !== sessionId;
    const streamChanged = prevStreamIdRef.current !== null && prevStreamIdRef.current !== streamId;

    // Only reset if we're switching to a DIFFERENT session/stream, not on initial mount
    // or remount with the same IDs (e.g., fullscreen mode, page switch)
    if (sessionChanged || streamChanged) {
      resetStreamState();
    }

    prevSessionIdRef.current = sessionId;
    prevStreamIdRef.current = streamId;
  }, [sessionId, streamId, resetStreamState]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (historyHydratedRef.current || hasRealtimeUpdatesRef.current) {
      return;
    }

    if (!backlogAssetPath) {
      return;
    }

    let cancelled = false;
    const fetchBacklogFromAsset = async () => {
      try {
        const candidate = buildSessionAssetUrl(backlogAssetPath) ?? backlogAssetPath;
        const normalized = candidate ? ensureRemoteAgentContext(candidate) : candidate;
        // If path already has API routing prefix or is a session-assets path, use it directly
        // buildSessionAssetUrl returns paths like /session-assets/, /api/session-assets/,
        // or /remote-access/user/api/session-assets/ which should not have getApiUrl() applied
        const isCompletePath =
          normalized.startsWith('/session-assets/') ||
          normalized.startsWith('/api/') ||
          normalized.startsWith('/remote-access/');
        const assetUrl = /^https?:\/\//i.test(normalized)
          ? normalized
          : isCompletePath
            ? normalized
            : getApiUrl(normalized.startsWith('/') ? normalized : `/${normalized}`);
        if (TERMINAL_DEBUG) {
          console.debug('[TerminalStream] Fetching backlog asset', {
            streamId,
            sessionId,
            backlogAssetPath,
            requestUrl: candidate,
            normalized,
            assetUrl,
          });
        }
        const response = await fetch(assetUrl, {
          credentials: 'include',
        });
        if (!response.ok) {
          throw new Error(`Asset request failed: ${response.status}`);
        }
        const buffer = await response.arrayBuffer();
        const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
        const text = decoder.decode(buffer);
        if (cancelled) {
          return;
        }
        historyHydratedRef.current = true;
        hasRealtimeUpdatesRef.current = false;
        applyContentUpdate(text, { force: true });
        if (TERMINAL_DEBUG) {
          console.debug('[TerminalStream] Loaded backlog content', {
            streamId,
            sessionId,
            length: text.length,
            backlogSequenceHint,
          });
        }
        if (typeof backlogSequenceHint === 'number' && Number.isFinite(backlogSequenceHint)) {
          lastSequenceRef.current = backlogSequenceHint;
        }
      } catch (error) {
        if (!cancelled) {
          console.warn('[TerminalStream] Failed to load backlog asset:', error);
        }
      }
    };

    void fetchBacklogFromAsset();

    return () => {
      cancelled = true;
    };
  }, [enabled, backlogAssetPath, backlogSequenceHint, sessionId, streamId]);

  useEffect(() => {
    if (!enabled || !sessionId || !streamId) {
      return;
    }

    if (liveStreamEntry) {
      const nextStatus: TerminalStreamStatus =
        liveStreamEntry.status === 'error'
          ? 'error'
          : liveStreamEntry.status === 'ended'
            ? 'ended'
            : 'running';
      setStatus(prev => (prev === nextStatus ? prev : nextStatus));

      // For live sessions, read accumulated text from the store
      if (
        liveStreamEntry.media?.kind === 'text' &&
        typeof liveStreamEntry.media.text === 'string'
      ) {
        const accumulatedText = liveStreamEntry.media.text;
        // Update if the text has changed OR if we haven't hydrated yet and there's content
        // This ensures terminal state shows immediately when loading a session from mobile
        if (
          accumulatedText &&
          (accumulatedText !== lastAppliedContentRef.current ||
            (!hasRealtimeUpdatesRef.current &&
              !historyHydratedRef.current &&
              accumulatedText.length > 0))
        ) {
          applyContentUpdate(accumulatedText, { force: true });
          hasRealtimeUpdatesRef.current = true;
          historyHydratedRef.current = true;
        }
      } else {
        // liveStreamEntry exists but media.text is empty/undefined - fall back to initialContent
        // This happens during active sessions when the stream entry exists but content is not yet populated
        const fallbackContent = latestInitialContentRef.current;
        if (
          fallbackContent &&
          fallbackContent.length > 0 &&
          !hasRealtimeUpdatesRef.current &&
          !historyHydratedRef.current &&
          fallbackContent !== lastAppliedContentRef.current
        ) {
          applyContentUpdate(fallbackContent, { force: true });
        }
      }
    } else {
      // No live stream entry in store - use initialContent if available and not already applied
      const fallbackContent = latestInitialContentRef.current;
      if (
        fallbackContent &&
        fallbackContent.length > 0 &&
        !hasRealtimeUpdatesRef.current &&
        !historyHydratedRef.current
      ) {
        applyContentUpdate(fallbackContent, { force: true });
      }
    }
  }, [enabled, liveStreamEntry, sessionId, streamId, applyContentUpdate]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const nextChunk = chunkSnapshot?.chunk ?? null;
    if (!nextChunk || nextChunk.length === 0) {
      return;
    }
    const nextSequence = chunkSnapshot?.sequence;
    if (typeof nextSequence === 'number' && nextSequence <= lastSequenceRef.current) {
      return;
    }
    if (typeof nextSequence === 'number') {
      lastSequenceRef.current = nextSequence;
    } else {
      lastSequenceRef.current += 1;
    }

    hasRealtimeUpdatesRef.current = true;
    historyHydratedRef.current = true;
    setLastChunk(nextChunk);
    setLastChunkRevision(chunkSnapshot?.revision ?? Date.now());

    if (!skipStoreUpdate) {
      const clearChunks = useSessionStreamingStore.getState().clearTerminalChunks;
      clearChunks(sessionId, streamId);
    }
  }, [
    chunkSnapshot?.chunk,
    chunkSnapshot?.revision,
    chunkSnapshot?.sequence,
    enabled,
    sessionId,
    streamId,
  ]);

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
        content: messageContent,
        metadata: {
          source: 'user',
          action: 'terminal_type',
          toolName: 'p1_terminal_terminal_type',
          streamType: 'terminal',
          streamId,
          terminalSessionId: resolvedTerminalSessionId,
          rawInput,
          truncated,
        },
      };

      if (resolvedAgentId) {
        body.agentId = resolvedAgentId;
      }

      void apiClient
        .call({
          method: 'POST',
          path: '/sessions/:sessionId/user-message',
          params: { sessionId },
          body,
        })
        .catch(error => {
          console.warn('[TerminalStream] Failed to log terminal user message:', error);
        });
    },
    [apiClient, sessionId, streamId, resolvedTerminalSessionId, resolvedAgentId]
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

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (!sessionId || !resolvedTerminalSessionId || !resolvedAgentId) {
      return;
    }

    // Skip history fetch if we already have content from the live stream store
    // This prevents overwriting the store content with potentially stale history
    if (hasRealtimeUpdatesRef.current || historyHydratedRef.current) {
      return;
    }

    let cancelled = false;

    void apiClient
      .call({
        method: 'GET',
        path: '/session-live-streams/:agentId/:sessionId/terminals/:terminalId/history',
        params: {
          agentId: resolvedAgentId,
          sessionId,
          terminalId: resolvedTerminalSessionId,
        },
      })
      .then(response => {
        if (cancelled) {
          return;
        }
        const record = (
          response as {
            data?: {
              content?: string;
              sequence?: number;
              rawContent?: string;
              rawContentEncoding?: string;
            };
          }
        )?.data;
        if (
          record &&
          (typeof record.content === 'string' ||
            (record.rawContentEncoding === 'base64' && typeof record.rawContent === 'string'))
        ) {
          historyHydratedRef.current = true;
          let hydratedContent = typeof record.content === 'string' ? record.content : '';
          if (record.rawContentEncoding === 'base64' && typeof record.rawContent === 'string') {
            hydratedContent = decodeBase64TerminalHistory(record.rawContent) ?? hydratedContent;
          }
          applyContentUpdate(hydratedContent, { force: true });
          if (typeof record.sequence === 'number' && Number.isFinite(record.sequence)) {
            lastSequenceRef.current = record.sequence;
            commandHistorySequenceRef.current = record.sequence;
          }
        } else {
          historyHydratedRef.current = true;
        }
      })
      .catch(error => {
        if (!cancelled) {
          console.warn('[TerminalStream] Failed to hydrate terminal history:', error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    apiClient,
    enabled,
    resolvedAgentId,
    resolvedTerminalSessionId,
    sessionId,
    applyContentUpdate,
  ]);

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
              name: 'p1_terminal_terminal_type',
              arguments: {
                text_to_be_typed: data,
                terminal_id: resolvedTerminalSessionId,
                __userInitiated: true,
              },
            },
            _meta: {
              sessionId: conversationSessionId,
              conversationSessionId,
              stream: false,
              source: 'user',
              toolSource: 'user',
              terminalSessionId: resolvedTerminalSessionId,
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
    ]
  );

  const resize = useCallback(
    (dimensions: { cols: number; rows: number }) => {
      if (!resolvedTerminalSessionId) {
        return;
      }
      // Terminal resizing now handled automatically via consolidated stream service.
    },
    [resolvedTerminalSessionId]
  );

  return {
    content,
    status,
    lastChunk,
    lastChunkRevision,
    sendInput,
    resize,
  };
}
