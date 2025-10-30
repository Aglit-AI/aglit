import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import type { SessionScreenCard } from '../components/ToolActivityPanel';
import {
  LiveStreamDock,
  type LiveStreamDockPlacement,
} from '../components/session-viewer/live-stream/LiveStreamDock';
import { SessionViewerLiveStreamWindow } from '../components/session-viewer/live-stream/SessionViewerLiveStreamWindow';
import { SessionDialog } from '../components/session-viewer/session-dialog/SessionDialog';
import { mapLiveStreamEntryToScreenCard } from '../components/session-viewer/session-dialog/streamUtils';
import { getRemoteUserAuthHeaders } from '../config/api';
import api from '../hooks/api';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { type LiveStreamEntry, useSessionStreamingStore } from '../stores/sessionStreamingStore';
import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';

interface PersistedStreamSnapshot {
  kind: 'image' | 'video' | 'text';
  src?: string | null;
  mimeType?: string | null;
  text?: string | null;
  format?: 'plain' | 'ansi' | 'markdown';
  label?: string | null;
  updatedAt?: number | null;
  streamId?: string | null;
  sessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  interaction?: StreamInteractionDefinition | null;
}

type PersistedSnapshotCollection =
  | PersistedStreamSnapshot[]
  | Record<string, PersistedStreamSnapshot | null | undefined>
  | null
  | undefined;

interface RemoteChatConfigPayload {
  preferences?: {
    showBrowserStream?: boolean;
    showDesktopStream?: boolean;
    showTerminalStream?: boolean;
    hideToolUse?: boolean;
  };
  initialMessage?: string | null;
  customThemeCss?: string | null;
  browserSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  terminalSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  requireApiKey?: boolean;
  activeSessionId?: string | null;
}

const normalizeExamplePhrases = (input: unknown): AgentConfig['examplePhrases'] => {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .map(entry => {
      if (!entry) return null;
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        return trimmed ? { phrase: trimmed } : null;
      }
      if (
        typeof entry === 'object' &&
        typeof (entry as { phrase?: unknown }).phrase === 'string' &&
        (entry as { phrase: string }).phrase.trim()
      ) {
        return { phrase: (entry as { phrase: string }).phrase.trim() };
      }
      return null;
    })
    .filter((item): item is { phrase: string } => Boolean(item?.phrase));
};

const normalizeAgentForRemoteChat = (agent: AgentConfig | null | undefined): AgentConfig | null => {
  if (!agent) {
    return null;
  }
  const raw = agent as AgentConfig & { example_phrases?: unknown };
  const exampleSource = Array.isArray(raw.examplePhrases)
    ? raw.examplePhrases
    : Array.isArray(raw.example_phrases)
      ? raw.example_phrases
      : [];
  return {
    ...agent,
    examplePhrases: normalizeExamplePhrases(exampleSource),
  };
};

/**
 * RemoteChatPage - A full-screen, mobile-friendly chat interface for remote agents
 * This reuses the SessionDialog component but renders it in a standalone page context
 */
export function RemoteChatPage() {
  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [streamPreferencesOverride, setStreamPreferencesOverride] = useState<{
    browser?: boolean;
    app?: boolean;
    desktop?: boolean;
    terminal?: boolean;
    hideToolUse?: boolean;
  } | null>(null);
  const [persistedSnapshotConfig, setPersistedSnapshotConfig] =
    useState<RemoteChatConfigPayload | null>(null);
  const liveStreamsBySession = useSessionStreamingStore(state => state.liveStreams);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const sessionStatusRef = useRef<Record<string, string | undefined>>({});
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);
  const [forkSessionId, setForkSessionId] = useState<string | null>(null);
  const [sessionIdParam, setSessionIdParam] = useState<string | null>(null);
  const allowLocalBypass = useMemo(
    () => typeof window !== 'undefined' && (window as any).__ALLOW_LOCAL_REMOTE_CHAT__ === true,
    []
  );

  const remoteChatBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/remote-access/public';
    }
    const injected = (window as any).__REMOTE_CHAT_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return '/remote-access/public';
  }, []);

  const remoteChatApiBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/remote-access/public/api';
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return `${remoteChatBasePath}/api`;
  }, [remoteChatBasePath]);

  const remoteChatAuthPath = useMemo(
    () => `${remoteChatApiBasePath}/sessions/auth`,
    [remoteChatApiBasePath]
  );

  useActiveSessionsStream(true);

  // Check for injected config first (always available, even without auth)
  useEffect(() => {
    const injectedAgentId = (window as any).__AGENT_ID__;
    const injectedAgentConfig = (window as any).__AGENT_CONFIG__;

    if (injectedAgentId && injectedAgentConfig) {
      console.log('Using injected agent config for remote chat:', injectedAgentId);
      setAgentId(injectedAgentId);
      setAgent(normalizeAgentForRemoteChat(injectedAgentConfig as AgentConfig));
    }
  }, []);

  useEffect(() => {
    const injectedConfig = (window as any).__PUBLIC_CHAT_CONFIG__ as
      | RemoteChatConfigPayload
      | undefined;
    if (injectedConfig) {
      setPersistedSnapshotConfig(injectedConfig);
    }
  }, []);

  useEffect(() => {
    const preferences = persistedSnapshotConfig?.preferences;
    if (!preferences) {
      setStreamPreferencesOverride(null);
      return;
    }

    const showBrowser =
      typeof preferences.showBrowserStream === 'boolean'
        ? preferences.showBrowserStream
        : preferences.showDesktopStream !== false;
    const showTerminal = preferences.showTerminalStream !== false;
    const hideToolUse = preferences.hideToolUse === true;

    setStreamPreferencesOverride({
      browser: showBrowser,
      terminal: showTerminal,
      hideToolUse,
    });
  }, [persistedSnapshotConfig?.preferences]);

  useEffect(() => {
    if (!agentId) {
      return;
    }

    if (!allowLocalBypass && !isAuthenticated) {
      return;
    }

    let cancelled = false;

    const fetchLatestConfig = async () => {
      try {
        const payload = await api.call<{ config?: RemoteChatConfigPayload } | null>({
          method: 'GET',
          path: '/agents/:agentId/chat-config',
          params: { agentId },
        });

        if (!cancelled && payload?.config) {
          setPersistedSnapshotConfig(payload.config as RemoteChatConfigPayload);
        }
      } catch (pollError) {
        const message = pollError instanceof Error ? pollError.message : String(pollError);
        if (message.toLowerCase().includes('404')) {
          console.warn(
            '[RemoteChat] Chat config endpoint unavailable for remote chat environment.'
          );
          cancelled = true;
          return;
        }
        console.warn('[RemoteChat] Failed to refresh chat config:', pollError);
      }
    };

    void fetchLatestConfig();
    const intervalId = window.setInterval(() => {
      if (!cancelled) {
        void fetchLatestConfig();
      }
    }, 4000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [agentId, isAuthenticated, allowLocalBypass]);

  useEffect(() => {
    const styleId = 'public-chat-custom-theme';
    const existing = document.getElementById(styleId);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }

    const css = persistedSnapshotConfig?.customThemeCss;
    if (!css || typeof css !== 'string' || css.trim().length === 0) {
      return;
    }

    const styleElement = document.createElement('style');
    styleElement.id = styleId;
    styleElement.textContent = css;
    document.head.appendChild(styleElement);

    return () => {
      if (styleElement.parentNode) {
        styleElement.parentNode.removeChild(styleElement);
      }
    };
  }, [persistedSnapshotConfig?.customThemeCss]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const forkParam = params.get('forkSession');
    setForkSessionId(forkParam && forkParam.trim().length > 0 ? forkParam.trim() : null);
    const sessionParam = params.get('sessionId');
    setSessionIdParam(sessionParam && sessionParam.trim().length > 0 ? sessionParam.trim() : null);
  }, []);

  useEffect(() => {
    const activeSessionId = persistedSnapshotConfig?.activeSessionId;
    if (!activeSessionId || activeSessionId.trim().length === 0) {
      return;
    }

    const trimmed = activeSessionId.trim();
    setForkSessionId(prev => (prev && prev.trim().length > 0 ? prev : trimmed));
    setSessionIdParam(prev => (prev && prev.trim().length > 0 ? prev : trimmed));
  }, [persistedSnapshotConfig?.activeSessionId]);

  useEffect(() => {
    const bridge = (window as any).ReactNativeWebView;
    if (!bridge || !activeSessions) {
      return;
    }

    const previousStatuses = sessionStatusRef.current;
    const nextStatuses: Record<string, string | undefined> = {};

    Object.entries(activeSessions).forEach(([sessionId, session]) => {
      const currentStatus = session?.status;
      const previousStatus = previousStatuses[sessionId];
      nextStatuses[sessionId] = currentStatus;

      if (currentStatus !== 'completed' || previousStatus === 'completed') {
        return;
      }

      const message = {
        type: 'publicChatSessionStatus',
        payload: {
          sessionId,
          status: currentStatus,
          agentId: session?.agentId ?? null,
          agentName: session?.agentName ?? null,
          title: session?.title ?? null,
          completedAt: new Date().toISOString(),
        },
      };

      try {
        bridge.postMessage(JSON.stringify(message));
      } catch (error) {
        console.error('Failed to post session status message to ReactNative WebView bridge', error);
      }
    });

    sessionStatusRef.current = nextStatuses;
  }, [activeSessions]);

  // Check for existing authenticated session on mount
  useEffect(() => {
    const isPublicChatMode = (window as any).__PUBLIC_CHAT_MODE__;

    if (!isPublicChatMode || allowLocalBypass) {
      setIsAuthenticated(true);
      setShowLoginDialog(false);
      setIsInitializing(false);
      return;
    }

    const validateSession = async () => {
      try {
        const response = await fetch(remoteChatAuthPath, {
          method: 'GET',
          credentials: 'include',
          headers: getRemoteUserAuthHeaders(),
        });

        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        if (response.ok && payload?.authenticated) {
          setIsAuthenticated(true);
          setShowLoginDialog(false);
        } else if (payload?.requiresApiKey === false) {
          setIsAuthenticated(true);
          setShowLoginDialog(false);
        } else {
          setIsAuthenticated(false);
          setShowLoginDialog(true);
        }
      } catch (validationError) {
        console.error('Failed to validate remote chat session:', validationError);
        setIsAuthenticated(false);
        setShowLoginDialog(true);
      } finally {
        setIsInitializing(false);
      }
    };

    void validateSession();
  }, [allowLocalBypass, remoteChatAuthPath]);

  // Load agent info from API if not injected (fallback)
  useEffect(() => {
    if (!isAuthenticated) return;
    if (agent) return; // Already have agent from injection

    const loadAgent = async () => {
      try {
        setIsInitializing(true);

        const injectedId =
          typeof window !== 'undefined' && typeof (window as any).__AGENT_ID__ === 'string'
            ? ((window as any).__AGENT_ID__ as string).trim()
            : null;
        const queryId = new URLSearchParams(window.location.search).get('agent');
        const pathIdMatch = window.location.pathname.match(/\/agents\/([^/]+)\/chats/i);
        const derivedPathId = pathIdMatch && pathIdMatch[1] ? pathIdMatch[1].trim() : null;
        const fallbackId =
          typeof queryId === 'string' && queryId.trim().length > 0 ? queryId.trim() : null;
        const effectiveId = (injectedId || derivedPathId || fallbackId || '').trim();

        if (!effectiveId) {
          console.warn(
            '[RemoteChat] Unable to resolve agent ID from injected config, path, or query params.'
          );
          setIsInitializing(false);
          setError('Missing agent identifier in remote chat URL.');
          return;
        }

        setAgentId(effectiveId);

        const response = await api.call<{ success?: boolean; agent?: AgentConfig }>({
          method: 'GET',
          path: '/agents/:agentId',
          params: { agentId: effectiveId },
        });

        const resolvedAgent =
          (response && 'agent' in response ? (response.agent as AgentConfig | undefined) : null) ??
          (response as unknown as AgentConfig | null);

        if (resolvedAgent) {
          setAgent(normalizeAgentForRemoteChat(resolvedAgent));
        }
        setIsInitializing(false);
      } catch (error) {
        console.error('Failed to load agent:', error);
        setError('Failed to load chat interface. Please check the URL and try again.');
        setIsInitializing(false);
      }
    };

    loadAgent();
  }, [isAuthenticated, agent]);

  // When remote chat loads, start fresh (no persisted live streams)
  useEffect(() => {
    const storeState = useSessionStreamingStore.getState();
    storeState.clearAll();
  }, []);

  const flattenedLiveStreams = useMemo(() => {
    const entries: LiveStreamEntry[] = [];
    const seen = new Set<string>();

    const normalizeTerminalText = (value: string | null | undefined): string => {
      if (!value) {
        return '';
      }
      return value.replace(/^\n+/, '');
    };

    const isAutoGeneratedTerminal = (metadata: Record<string, unknown> | null | undefined) => {
      if (!metadata || typeof metadata !== 'object') {
        return false;
      }
      const terminalOpened = (metadata as Record<string, unknown>).terminalOpened;
      if (terminalOpened === false) {
        return true;
      }
      const possibleIds = [
        (metadata as Record<string, unknown>).terminalSessionId,
        (metadata as Record<string, unknown>).terminalId,
        (metadata as Record<string, unknown>).terminalStreamId,
      ];
      const terminalInfo = (metadata as Record<string, unknown>).terminal;
      if (terminalInfo && typeof terminalInfo === 'object') {
        possibleIds.push(
          (terminalInfo as Record<string, unknown>).terminalSessionId,
          (terminalInfo as Record<string, unknown>).sessionId
        );
      }
      return possibleIds.some(
        value =>
          typeof value === 'string' && /^(terminal|headless)-/i.test(value.trim())
      );
    };

    const cloneMedia = (media: LiveStreamEntry['media']) => {
      if (media.kind === 'text') {
        return { ...media, text: normalizeTerminalText(media.text ?? '') };
      }
      if (media.kind === 'image') {
        return { ...media };
      }
      if (media.kind === 'video') {
        return { ...media };
      }
      return media;
    };

    Object.values(liveStreamsBySession).forEach(streamMap => {
      if (!streamMap) {
        return;
      }
      Object.values(streamMap).forEach(entry => {
        if (!entry || !entry.streamId || seen.has(entry.streamId)) {
          return;
        }
        seen.add(entry.streamId);
        const clonedEntry: LiveStreamEntry = {
          ...entry,
          media: cloneMedia(entry.media),
        };

        if (
          clonedEntry.streamType === 'terminal' &&
          clonedEntry.media.kind === 'text' &&
          isAutoGeneratedTerminal(clonedEntry.media.metadata ?? null)
        ) {
          return;
        }

        entries.push(clonedEntry);
      });
    });

    const snapshotToMedia = (snapshot: PersistedStreamSnapshot | null | undefined) => {
      if (!snapshot) {
        return null;
      }
      if (snapshot.kind === 'video') {
        const src = snapshot.src?.trim();
        if (!src) {
          return null;
        }
        return {
          kind: 'video' as const,
          src,
          mimeType: snapshot.mimeType ?? 'video/webm',
          label: snapshot.label ?? undefined,
          metadata: snapshot.metadata ?? null,
        };
      }
      if (snapshot.kind === 'image') {
        const src = snapshot.src?.trim();
        if (!src) {
          return null;
        }
        return {
          kind: 'image' as const,
          src,
          mimeType: snapshot.mimeType ?? 'image/png',
          label: snapshot.label ?? undefined,
          metadata: snapshot.metadata ?? null,
        };
      }
    if (snapshot.kind === 'text') {
      const text = snapshot.text ?? '';
      const normalizedText = text.startsWith('\n') ? text.replace(/^\n+/, '') : text;
      if (normalizedText.trim().length === 0) {
        return null;
      }
      return {
        kind: 'text' as const,
        text: normalizedText,
        label: snapshot.label ?? undefined,
        metadata: snapshot.metadata ?? null,
        format: snapshot.format ?? undefined,
      };
    }
      return null;
    };

    const isPersistedSnapshot = (value: unknown): value is PersistedStreamSnapshot => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
      }
      return typeof (value as { kind?: unknown }).kind === 'string';
    };

    const isSnapshotRecord = (
      value: unknown
    ): value is Record<
      string,
      PersistedSnapshotCollection | PersistedStreamSnapshot | null | undefined
    > => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
      }
      return !isPersistedSnapshot(value);
    };

    const collectSnapshots = (
      collection: PersistedSnapshotCollection,
      allowedSessionIds?: Set<string>,
      fallbackSessionId?: string | null
    ): PersistedStreamSnapshot[] => {
      const aggregated = new Map<string, PersistedStreamSnapshot>();
      const register = (rawSnapshot?: PersistedStreamSnapshot | null) => {
        if (!rawSnapshot) {
          return;
        }

        const normalizedSessionId =
          typeof rawSnapshot.sessionId === 'string' && rawSnapshot.sessionId.trim().length > 0
            ? rawSnapshot.sessionId.trim()
            : typeof fallbackSessionId === 'string' && fallbackSessionId.trim().length > 0
              ? fallbackSessionId.trim()
              : null;

        if (allowedSessionIds && allowedSessionIds.size > 0) {
          if (!normalizedSessionId || !allowedSessionIds.has(normalizedSessionId)) {
            return;
          }
        }

        const snapshot =
          normalizedSessionId && rawSnapshot.sessionId !== normalizedSessionId
            ? { ...rawSnapshot, sessionId: normalizedSessionId }
            : rawSnapshot;

        const normalizedId =
          typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
            ? snapshot.streamId.trim()
            : undefined;
        const sessionKey =
          typeof snapshot.sessionId === 'string' && snapshot.sessionId.trim().length > 0
            ? `${snapshot.sessionId}:${snapshot.kind}`
            : undefined;
        const fallbackKey = `snapshot:${aggregated.size + 1}`;
        const key = normalizedId ?? sessionKey ?? fallbackKey;
        const existing = aggregated.get(key);
        const existingTime =
          existing && typeof existing.updatedAt === 'number' ? existing.updatedAt : 0;
        const incomingTime =
          typeof snapshot.updatedAt === 'number' ? snapshot.updatedAt : existingTime;
        if (!existing || incomingTime >= existingTime) {
          aggregated.set(key, snapshot);
        }
      };

      const registerAny = (
        input: PersistedSnapshotCollection | PersistedStreamSnapshot | null | undefined
      ): void => {
        if (!input) {
          return;
        }

        if (Array.isArray(input)) {
          input.forEach(entry => registerAny(entry ?? null));
          return;
        }

        if (isPersistedSnapshot(input)) {
          register(input);
          return;
        }

        if (isSnapshotRecord(input)) {
          Object.values(input).forEach(value => registerAny(value));
          return;
        }
      };

      registerAny(collection);

      return Array.from(aggregated.values()).sort((a, b) => {
        const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
        const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
        return bTime - aTime;
      });
    };

    const isPlaceholderBrowserText = (value?: string | null): boolean => {
      if (!value) {
        return true;
      }
      const normalized = value.trim().toLowerCase();
      if (!normalized) {
        return true;
      }
      const placeholders = [
        'connecting to browser stream',
        'waiting for browser stream',
        'browser stream inactive',
        'browser stream ended',
        'connecting to browser session',
      ];
      return placeholders.some(placeholder => normalized.includes(placeholder));
    };

    const isPlaceholderTerminalText = (value?: string | null): boolean => {
      if (!value) {
        return true;
      }
      const normalized = value.trim().toLowerCase();
      if (!normalized) {
        return true;
      }
      const placeholders = [
        'connecting to terminal stream',
        'terminal session inactive',
        'terminal session ended',
        'could not be recovered',
        'terminal session inactive and could not be recovered',
      ];
      return placeholders.some(placeholder => normalized.includes(placeholder));
    };

    const allowedSessionIds = new Set<string>();
    if (sessionIdParam) {
      allowedSessionIds.add(sessionIdParam);
    }
    if (forkSessionId) {
      allowedSessionIds.add(forkSessionId);
    }
    if (persistedSnapshotConfig?.activeSessionId) {
      allowedSessionIds.add(persistedSnapshotConfig.activeSessionId);
    }

    const allowPersistedSnapshots = allowedSessionIds.size > 0;
    const browserSnapshotMap = new Map<string, PersistedStreamSnapshot>();
    const terminalSnapshotMap = new Map<string, PersistedStreamSnapshot>();

    const mergeSnapshots = (
      target: Map<string, PersistedStreamSnapshot>,
      snapshots: PersistedStreamSnapshot[]
    ) => {
      snapshots.forEach(snapshot => {
        const key =
          typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
            ? snapshot.streamId.trim()
            : `${snapshot.sessionId ?? 'snapshot'}:${target.size + 1}`;
        const existing = target.get(key);
        const existingTime =
          existing && typeof existing.updatedAt === 'number' ? existing.updatedAt : 0;
        const incomingTime =
          typeof snapshot.updatedAt === 'number' ? snapshot.updatedAt : Date.now();
        if (!existing || incomingTime >= existingTime) {
          target.set(key, snapshot);
        }
      });
    };

    if (allowPersistedSnapshots) {
      allowedSessionIds.forEach(sessionId => {
        if (!sessionId) {
          return;
        }
        const browserCollection = persistedSnapshotConfig?.browserSnapshotsBySession?.[sessionId];
        if (browserCollection) {
          mergeSnapshots(
            browserSnapshotMap,
            collectSnapshots(browserCollection, allowedSessionIds, sessionId)
          );
        }
        const terminalCollection = persistedSnapshotConfig?.terminalSnapshotsBySession?.[sessionId];
        if (terminalCollection) {
          mergeSnapshots(
            terminalSnapshotMap,
            collectSnapshots(terminalCollection, allowedSessionIds, sessionId)
          );
        }
      });
    }

    const browserSnapshots = Array.from(browserSnapshotMap.values()).sort((a, b) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return bTime - aTime;
    });
    const terminalSnapshots = Array.from(terminalSnapshotMap.values()).sort((a, b) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return bTime - aTime;
    });

    const entryByStreamId = new Map<string, LiveStreamEntry>();
    entries.forEach(entry => {
      if (entry.streamId) {
        entryByStreamId.set(entry.streamId, entry);
      }
    });

    browserSnapshots.forEach(snapshot => {
      const browserMedia = snapshotToMedia(snapshot);
      if (!browserMedia) {
        return;
      }

      const normalizedId =
        typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
          ? snapshot.streamId.trim()
          : undefined;
      const existingEntry =
        (normalizedId && entryByStreamId.get(normalizedId)) ||
        entries.find(entry => entry.streamType === 'browser' || entry.streamType === 'app' || entry.streamType === 'desktop');

      if (existingEntry) {
        const existingText =
          existingEntry.media?.kind === 'text' ? (existingEntry.media.text ?? '') : '';
        const shouldOverwrite =
          browserMedia.kind !== 'text' || isPlaceholderBrowserText(existingText);
        if (!shouldOverwrite) {
          return;
        }
        existingEntry.media = browserMedia;
        existingEntry.status = 'completed';
        existingEntry.updatedAt =
          typeof snapshot.updatedAt === 'number'
            ? snapshot.updatedAt
            : (existingEntry.updatedAt ?? Date.now());
        existingEntry.recordingPath =
          browserMedia.kind === 'video'
            ? (snapshot.src ?? existingEntry.recordingPath ?? undefined)
            : existingEntry.recordingPath;
        existingEntry.interaction = (snapshot.interaction ??
          null) as StreamInteractionDefinition | null;
        if (!existingEntry.agentId && agentId) {
          existingEntry.agentId = agentId;
        }
        if (normalizedId && !entryByStreamId.has(normalizedId)) {
          entryByStreamId.set(normalizedId, existingEntry);
        }
        return;
      }

      const fallbackIdCandidate = normalizedId ?? undefined;
      const fallbackId =
        fallbackIdCandidate ??
        (typeof snapshot.sessionId === 'string' && snapshot.sessionId.trim().length > 0
          ? `${snapshot.sessionId}:browser`
          : `persisted:browser:${entries.length + 1}`);
      if (seen.has(fallbackId)) {
        return;
      }

      const newEntry: LiveStreamEntry = {
        streamId: fallbackId,
        title: snapshot.label ?? 'Browser',
        media: browserMedia,
        streamType: 'browser',
        updatedAt: typeof snapshot.updatedAt === 'number' ? snapshot.updatedAt : Date.now(),
        status: 'completed',
        toolName: null,
        interaction: (snapshot.interaction ?? null) as StreamInteractionDefinition | null,
        recordingPath: browserMedia.kind === 'video' ? (snapshot.src ?? undefined) : undefined,
        agentId: agentId ?? null,
      };

      entries.push(newEntry);
      seen.add(fallbackId);
      entryByStreamId.set(fallbackId, newEntry);
    });

    terminalSnapshots.forEach(snapshot => {
      const terminalMedia = snapshotToMedia(snapshot);
      if (!terminalMedia || terminalMedia.kind !== 'text') {
        return;
      }

      const terminalMetadata = snapshot.metadata;
      if (
        terminalMetadata &&
        typeof terminalMetadata === 'object' &&
        (terminalMetadata as Record<string, unknown>).terminalOpened === false
      ) {
        return;
      }
      if (
        terminalMetadata &&
        typeof terminalMetadata === 'object' &&
        typeof (terminalMetadata as Record<string, unknown>).terminalSessionId === 'string'
      ) {
        const sessionIdValue = (
          terminalMetadata as Record<string, unknown>
        ).terminalSessionId as string;
        if (/^(terminal|headless)-/i.test(sessionIdValue.trim())) {
          return;
        }
      }
      if (isAutoGeneratedTerminal(terminalMetadata ?? null)) {
        return;
      }

      const normalizedId =
        typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
          ? snapshot.streamId.trim()
          : undefined;
      const existingEntry =
        (normalizedId && entryByStreamId.get(normalizedId)) ||
        entries.find(entry => entry.streamType === 'terminal');

      const incomingUpdatedAt =
        typeof snapshot.updatedAt === 'number' ? snapshot.updatedAt : Date.now();

      if (existingEntry) {
        const existingText =
          existingEntry.media?.kind === 'text' ? (existingEntry.media.text ?? '') : '';
        const existingUpdatedAt =
          typeof existingEntry.updatedAt === 'number' ? existingEntry.updatedAt : 0;
        const shouldOverwrite =
          isPlaceholderTerminalText(existingText) || incomingUpdatedAt >= existingUpdatedAt;
        if (!shouldOverwrite) {
          return;
        }
        existingEntry.media = terminalMedia;
        existingEntry.status = 'completed';
        existingEntry.updatedAt = incomingUpdatedAt;
        existingEntry.interaction = (snapshot.interaction ??
          null) as StreamInteractionDefinition | null;
        if (!existingEntry.agentId && agentId) {
          existingEntry.agentId = agentId;
        }
        if (normalizedId && !entryByStreamId.has(normalizedId)) {
          entryByStreamId.set(normalizedId, existingEntry);
        }
        return;
      }

      const fallbackIdCandidate = normalizedId ?? undefined;
      const fallbackId =
        fallbackIdCandidate ??
        (typeof snapshot.sessionId === 'string' && snapshot.sessionId.trim().length > 0
          ? `${snapshot.sessionId}:terminal`
          : `persisted:terminal:${entries.length + 1}`);

      if (seen.has(fallbackId)) {
        return;
      }

      const newEntry: LiveStreamEntry = {
        streamId: fallbackId,
        title: snapshot.label ?? 'Terminal',
        media: terminalMedia,
        streamType: 'terminal',
        updatedAt: incomingUpdatedAt,
        status: 'completed',
        toolName: null,
        interaction: (snapshot.interaction ?? null) as StreamInteractionDefinition | null,
        recordingPath: undefined,
        agentId: agentId ?? null,
      };

      entries.push(newEntry);
      seen.add(fallbackId);
      entryByStreamId.set(fallbackId, newEntry);
    });

    return entries.sort((a, b) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return bTime - aTime;
    });
  }, [liveStreamsBySession, persistedSnapshotConfig, sessionIdParam, forkSessionId]);

  const streamCards = useMemo(
    () =>
      flattenedLiveStreams
        .slice(0, 4)
        .map(mapLiveStreamEntryToScreenCard)
        .filter((card): card is SessionScreenCard => Boolean(card)),
    [flattenedLiveStreams]
  );
  const expandedStreamId = useMemo(() => {
    if (!activeStreamCard) {
      return null;
    }
    return activeStreamCard.streamId ?? activeStreamCard.id;
  }, [activeStreamCard]);
  const visibleStreamCards = useMemo(
    () =>
      streamCards.filter(card => {
        const streamId = card.streamId || card.id;
        return !expandedStreamId || streamId !== expandedStreamId;
      }),
    [expandedStreamId, streamCards]
  );
  const hasLiveStreams = streamCards.length > 0;

  const [isCompactViewport, setIsCompactViewport] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return window.innerWidth <= 1024;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const handleResize = () => {
      setIsCompactViewport(window.innerWidth <= 1024);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleOpenStream = useCallback((card: SessionScreenCard) => {
    setActiveStreamCard(card);
  }, []);

  const handleCloseStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  const handleReturnToMiniStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevStreamId = prev.streamId ?? prev.id;
      return prevStreamId === streamId ? null : prev;
    });
  }, []);

  const formatRelativeStreamTime = useCallback((value: number | Date) => {
    const date = typeof value === 'number' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 45_000) {
      return 'just now';
    }
    if (diffMs < 3_600_000) {
      const minutes = Math.round(diffMs / 60_000);
      return `${minutes}m ago`;
    }
    if (diffMs < 86_400_000) {
      const hours = Math.round(diffMs / 3_600_000);
      return `${hours}h ago`;
    }
    const days = Math.round(diffMs / 86_400_000);
    return `${days}d ago`;
  }, []);

  useEffect(() => {
    if (!activeStreamCard) {
      return;
    }
    const updated = streamCards.find(card => card.streamId === activeStreamCard.streamId);
    if (!updated) {
      setActiveStreamCard(null);
      return;
    }
    if (activeStreamCard.lastUpdatedAt !== updated.lastUpdatedAt) {
      setActiveStreamCard(updated);
    }
  }, [activeStreamCard, streamCards]);

  const handleLoginSuccess = () => {
    setShowLoginDialog(false);
    setIsAuthenticated(true);
  };

  const containerClass = hasLiveStreams
    ? 'flex h-full w-full flex-col gap-3 p-4 sm:p-6 pb-4'
    : 'mx-auto flex h-full w-full max-w-6xl flex-col gap-2.5 p-4 sm:p-6 pb-5';

  // Show loading only if we're initializing AND not showing login dialog
  if (isInitializing && !showLoginDialog) {
    return (
      <div className="safe-area-container w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 mx-auto border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-neutral-600 dark:text-neutral-400">Loading chat interface...</p>
        </div>
      </div>
    );
  }

  // Show error only if we have an error OR (no agent/agentId AND not showing login dialog AND not initializing)
  if (error || ((!agent || !agentId) && !showLoginDialog && !isInitializing)) {
    return (
      <div className="safe-area-container w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4 max-w-md mx-auto px-4">
          <div className="w-12 h-12 mx-auto bg-red-100 dark:bg-red-900/20 rounded-full flex items-center justify-center">
            <span className="text-2xl">⚠️</span>
          </div>
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">
            Failed to Load
          </h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {error || 'Agent not found'}
          </p>
        </div>
      </div>
    );
  }

  // Render the session dialog in always-open mode, full screen
  return (
    <div className="safe-area-container w-full overflow-x-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950">
      <ApiKeyLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />

      {isAuthenticated && agent && agentId ? (
        <div className={containerClass}>
          {!hasLiveStreams && <div className="h-2" aria-hidden />}

          <div className="flex min-h-0 flex-1 min-w-0 items-stretch justify-center px-1 pt-0 sm:px-1">
            <div className="flex w-full max-w-[clamp(360px,96vw,1200px)] flex-col gap-4">
              {hasLiveStreams ? (
                <div className="px-1 pt-1 sm:px-2">
                  <LiveStreamDock
                    streams={visibleStreamCards}
                    placement="top"
                    compactVariant="short"
                    onOpenStream={handleOpenStream}
                    onMinimizeStream={streamId => handleReturnToMiniStream(streamId)}
                    onCloseStream={streamId => handleReturnToMiniStream(streamId)}
                    className="w-full"
                    showInteractButton={false}
                  />
                </div>
              ) : null}
              <div
                className={`relative flex min-w-0 overflow-hidden rounded-[26px] bg-slate-950/85 ring-1 ring-cyan-200/25 backdrop-blur-2xl transition-all duration-500 text-[0.85rem] sm:text-[0.95rem] ${hasLiveStreams ? 'min-h-[60vh]' : 'flex-1'} flex-1`}
              >
                <span
                  aria-hidden
                  className="pointer-events-none absolute -inset-[10px] rounded-[36px] bg-gradient-to-r from-blue-600/20 via-cyan-500/20 to-sky-500/20 blur-3xl opacity-80"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 rounded-[26px] shadow-[0_0_90px_rgba(56,189,248,0.45)]"
                />
                <div className="relative z-10 flex-1 min-w-0">
                  <SessionDialog
                    isOpen={true}
                    onClose={() => {
                      // In public mode, closing just reloads or navigates elsewhere
                    }}
                    agentId={agentId}
                    provider="claude"
                    initialMessage=""
                    autoLaunch={false}
                    onAutoLaunchComplete={() => {}}
                    initialSession={null}
                    forkSessionId={forkSessionId}
                    allowSessionActions={false}
                    streamPreferencesOverride={streamPreferencesOverride ?? undefined}
                    hideToolEvents={streamPreferencesOverride?.hideToolUse === true}
                    agentConfigOverride={agent}
                    useOverlayChrome
                    layout="public"
                    showInlineLiveStreamDock={false}
                    allowAgentNavigation={false}
                    headerVariant="publicChat"
                    sessionApiConfig={{
                      buildInitSessionPath: () => '/sessions/init',
                      buildGetSessionPath: (sessionIdParam, targetAgentId) => {
                        const normalizedSessionId =
                          typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
                            ? sessionIdParam.trim()
                            : null;
                        if (!normalizedSessionId) {
                          return null;
                        }

                        const publicChatMode =
                          typeof window !== 'undefined' &&
                          (window as any).__PUBLIC_CHAT_MODE__ === true;
                        const resolvedAgentId = targetAgentId ?? agentId ?? null;

                        if (publicChatMode) {
                          const basePath = `/sessions/${encodeURIComponent(normalizedSessionId)}/history`;
                          if (resolvedAgentId) {
                            return `${basePath}?agentId=${encodeURIComponent(resolvedAgentId)}`;
                          }
                          return basePath;
                        }

                        if (
                          forkSessionId &&
                          normalizedSessionId === forkSessionId &&
                          resolvedAgentId
                        ) {
                          return `/sessions/${encodeURIComponent(normalizedSessionId)}?agentId=${encodeURIComponent(resolvedAgentId)}`;
                        }

                        return null;
                      },
                      buildApproveToolPath: (toolExecutionId, _agentId) =>
                        `/tools/approval/${encodeURIComponent(toolExecutionId)}/approve`,
                      buildRejectToolPath: (toolExecutionId, _agentId) =>
                        `/tools/approval/${encodeURIComponent(toolExecutionId)}/reject`,
                      buildCancelStreamPath: (streamId, _agentId) =>
                        `/provider-invocations/streams/${encodeURIComponent(streamId)}/cancel`,
                      buildCancelSessionPath: (sessionIdParam, _agentId) =>
                        `/provider-invocations/sessions/${encodeURIComponent(sessionIdParam)}/cancel`,
                    }}
                  />
                </div>
              </div>
            </div>
          </div>

          {activeStreamCard ? (
            <SessionViewerLiveStreamWindow
              stream={activeStreamCard}
              onDismiss={handleCloseStream}
              onMinimize={handleReturnToMiniStream}
              onClose={handleCloseStream}
              formatRelativeTime={formatRelativeStreamTime}
              mode={isCompactViewport ? 'modal' : 'floating'}
            />
          ) : null}

          <div className="h-10 sm:h-12" />
        </div>
      ) : null}
    </div>
  );
}
