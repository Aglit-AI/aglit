import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { AgentConfig, Provider } from '@aglit-ai/types';
import type { FileStreamHistoryEntry } from '@aglit-ai/types/dist/live-stream-types';
import { Loader2, ShieldCheck, WifiOff } from 'lucide-react';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import { SessionDialog } from '../components/session-viewer/session-dialog/SessionDialog';
import {
  clearRemoteSessionToken,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  setRemoteSessionToken,
} from '../config/api';
import api from '../hooks/api';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { useActiveSessionsConnectionState } from '../hooks/useConnectionState';
import { type LiveStreamEntry, useSessionStreamingStore } from '../stores/sessionStreamingStore';
import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';
import { getAssetPath } from '../utils/assets';
import { resolveSessionAssetSrc } from '../utils/sessionAssetUtils';

interface PersistedStreamSnapshot {
  kind: 'image' | 'video' | 'text';
  src?: string | null;
  path?: string | null;
  mimeType?: string | null;
  text?: string | null;
  format?: 'plain' | 'ansi' | 'markdown';
  label?: string | null;
  updatedAt?: number | null;
  streamId?: string | null;
  sessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  interaction?: StreamInteractionDefinition | null;
  fileHistory?: FileStreamHistoryEntry[];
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

const normalizeSnapshotCollection = (
  collection: PersistedSnapshotCollection
): PersistedStreamSnapshot[] => {
  if (!collection) {
    return [];
  }
  if (Array.isArray(collection)) {
    return collection.filter((snapshot): snapshot is PersistedStreamSnapshot =>
      Boolean(snapshot && snapshot.kind)
    );
  }
  if (typeof collection === 'object') {
    return Object.values(collection).filter((snapshot): snapshot is PersistedStreamSnapshot =>
      Boolean(snapshot && snapshot.kind)
    );
  }
  return [];
};

const inferImageMimeType = (value: string | null | undefined): string => {
  if (!value) {
    return 'image/png';
  }
  const lower = value.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (lower.endsWith('.gif')) {
    return 'image/gif';
  }
  return 'image/png';
};

const inferVideoMimeType = (value: string | null | undefined): string => {
  if (!value) {
    return 'video/mp4';
  }
  const lower = value.toLowerCase();
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.m4v')) return 'video/x-m4v';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  return 'video/mp4';
};

const snapshotToLiveStreamEntry = (
  sessionId: string,
  snapshot: PersistedStreamSnapshot,
  streamType: LiveStreamEntry['streamType']
): LiveStreamEntry | null => {
  if (!snapshot || !snapshot.kind) {
    return null;
  }
  const streamId =
    (typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
      ? snapshot.streamId.trim()
      : null) ??
    `${streamType}:${snapshot.kind}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const timestamp =
    typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt)
      ? snapshot.updatedAt
      : Date.now();
  const metadata =
    snapshot.metadata && typeof snapshot.metadata === 'object'
      ? (snapshot.metadata as Record<string, unknown>)
      : null;
  const metadataStreamType =
    metadata && typeof metadata.streamType === 'string'
      ? metadata.streamType.trim().toLowerCase()
      : null;
  const resolvedStreamType =
    metadataStreamType &&
    ['browser', 'desktop', 'app', 'terminal', 'file', 'image', 'video'].includes(metadataStreamType)
      ? (metadataStreamType as LiveStreamEntry['streamType'])
      : streamType;
  const title =
    (typeof snapshot.label === 'string' && snapshot.label.trim().length > 0
      ? snapshot.label.trim()
      : null) ?? (resolvedStreamType === 'terminal' ? 'Terminal' : 'Live Stream');

  if (snapshot.kind === 'text') {
    const textContent =
      typeof snapshot.text === 'string' && snapshot.text.length > 0
        ? snapshot.text
        : '(no output captured)';
    return {
      streamId,
      sessionId,
      title,
      streamType: resolvedStreamType,
      status: 'running',
      createdAt: timestamp,
      updatedAt: timestamp,
      interaction: snapshot.interaction ?? null,
      media: {
        kind: 'text',
        text: textContent,
        format: snapshot.format ?? 'plain',
        metadata,
      },
      fileHistory:
        Array.isArray(snapshot.fileHistory) && snapshot.fileHistory.length > 0
          ? snapshot.fileHistory
          : undefined,
    };
  }

  const assetPath = snapshot.path ?? snapshot.src ?? null;
  if (!assetPath) {
    return null;
  }
  const resolvedPath = resolveSessionAssetSrc([assetPath]);
  if (!resolvedPath) {
    return null;
  }

  const mimeType =
    snapshot.mimeType ??
    (snapshot.kind === 'video' ? inferVideoMimeType(assetPath) : inferImageMimeType(assetPath));

  return {
    streamId,
    sessionId,
    title,
    streamType: resolvedStreamType,
    status: 'running',
    createdAt: timestamp,
    updatedAt: timestamp,
    interaction: snapshot.interaction ?? null,
    media:
      snapshot.kind === 'video'
        ? {
            kind: 'video',
            path: resolvedPath,
            mimeType,
            metadata,
          }
        : {
            kind: 'image',
            path: resolvedPath,
            mimeType,
            metadata,
          },
    fileHistory:
      Array.isArray(snapshot.fileHistory) && snapshot.fileHistory.length > 0
        ? snapshot.fileHistory
        : undefined,
  };
};

interface TwoFactorChallengePayload {
  challengeId: string;
  deviceLabel: string;
  userAgentSummary: string | null;
  createdAt: string;
  expiresAt: string;
}

const TWO_FACTOR_CODE_LENGTH = 6;

const mapPlatformLabel = (platform: string): string | null => {
  const value = platform.toLowerCase();
  if (value.includes('mac')) return 'Mac';
  if (value.includes('win')) return 'Windows';
  if (value.includes('iphone')) return 'iPhone';
  if (value.includes('ipad')) return 'iPad';
  if (value.includes('ipod')) return 'iOS';
  if (value.includes('android')) return 'Android';
  if (value.includes('linux')) return 'Linux';
  if (value.includes('cros')) return 'ChromeOS';
  return platform.trim() || null;
};

const detectBrowserLabel = (userAgent: string): string | null => {
  const value = userAgent.toLowerCase();
  if (value.includes('edg/')) return 'Edge';
  if (value.includes('crios/')) return 'Chrome iOS';
  if (value.includes('fxios/')) return 'Firefox iOS';
  if (value.includes('firefox/')) return 'Firefox';
  if (value.includes('chrome/')) return 'Chrome';
  if (value.includes('safari/')) return 'Safari';
  if (value.includes('opera') || value.includes('opr/')) return 'Opera';
  return null;
};

const buildDefaultDeviceLabel = (): string => {
  if (typeof navigator === 'undefined') {
    return 'Remote Device';
  }

  const userAgent = navigator.userAgent ?? '';
  const platformSource =
    (navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? '';

  const platformLabel =
    typeof platformSource === 'string' && platformSource.trim().length > 0
      ? mapPlatformLabel(platformSource.trim())
      : null;
  const browserLabel = detectBrowserLabel(userAgent);

  const parts = [platformLabel, browserLabel].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );

  const unique = Array.from(new Set(parts));
  return unique.length > 0 ? unique.join(' · ') : 'Remote Device';
};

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
        const trimmedPhrase = (entry as { phrase: string }).phrase.trim();

        // Preserve tags if they exist
        const rawTags = (entry as { tags?: unknown }).tags;
        if (Array.isArray(rawTags)) {
          const sanitizedTags = rawTags
            .filter((tag): tag is string => typeof tag === 'string')
            .map(tag => tag.trim())
            .filter(Boolean);

          return sanitizedTags.length > 0
            ? { phrase: trimmedPhrase, tags: sanitizedTags }
            : { phrase: trimmedPhrase };
        }

        return { phrase: trimmedPhrase };
      }
      return null;
    })
    .filter((item): item is { phrase: string; tags?: string[] } => Boolean(item?.phrase));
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

  // Loading screen transition state
  const [isLoadingScreenVisible, setIsLoadingScreenVisible] = useState(true);
  const [isLoadingScreenFadingOut, setIsLoadingScreenFadingOut] = useState(false);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [hasInjectedAgent, setHasInjectedAgent] = useState(false);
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
  const [isMobileEmbed, setIsMobileEmbed] = useState(false);
  const [requiresTwoFactor, setRequiresTwoFactor] = useState(false);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<TwoFactorChallengePayload | null>(
    null
  );
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);
  const [verifyingTwoFactor, setVerifyingTwoFactor] = useState(false);
  const [twoFactorDeviceLabel, setTwoFactorDeviceLabel] = useState<string>(() =>
    buildDefaultDeviceLabel()
  );
  const clientInstanceIdRef = useRef<string>(getRemoteSessionClientId());
  const deviceLabelRef = useRef(twoFactorDeviceLabel);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const sessionStatusRef = useRef<Record<string, string | undefined>>({});
  const [forkSessionId, setForkSessionId] = useState<string | null>(null);
  const hasExplicitForkParamRef = useRef(false);
  const [sessionIdParam, setSessionIdParam] = useState<string | null>(null);
  const [sessionContextParam, setSessionContextParam] = useState<string | null>(null);
  const [sessionExampleFilterParam, setSessionExampleFilterParam] = useState<
    string | string[] | null
  >(null);
  const allowLocalBypass = useMemo(
    () => typeof window !== 'undefined' && (window as any).__ALLOW_LOCAL_REMOTE_CHAT__ === true,
    []
  );

  // Handle smooth loading screen transition (door opening effect)
  useEffect(() => {
    // Transition out when no longer initializing and not showing login
    const shouldHideLoader = !isInitializing || showLoginDialog;
    if (shouldHideLoader && isLoadingScreenVisible && !isLoadingScreenFadingOut) {
      setIsLoadingScreenFadingOut(true);
      const timer = setTimeout(() => {
        setIsLoadingScreenVisible(false);
      }, 700); // Match the CSS door transition duration
      return () => clearTimeout(timer);
    }
  }, [isInitializing, showLoginDialog, isLoadingScreenVisible, isLoadingScreenFadingOut]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__PUBLIC_CHAT_MODE__ = true;
    return () => {
      delete (window as any).__PUBLIC_CHAT_MODE__;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const bridge = (window as any).ReactNativeWebView;
    setIsMobileEmbed(typeof bridge?.postMessage === 'function');
  }, []);

  useEffect(() => {
    deviceLabelRef.current = twoFactorDeviceLabel;
  }, [twoFactorDeviceLabel]);

  const handleMobileBack = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const bridge = (window as any).ReactNativeWebView;
    if (bridge && typeof bridge.postMessage === 'function') {
      bridge.postMessage(JSON.stringify({ type: 'mobileBackTapped' }));
      return;
    }
    window.history.back();
  }, []);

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

  const [requestingNewCode, setRequestingNewCode] = useState(false);
  const twoFactorCodeInputId = useId();

  const runSessionValidation = useCallback(
    async (options?: { silent?: boolean; forceChallengeReset?: boolean }) => {
      if (allowLocalBypass) {
        setIsAuthenticated(true);
        setRequiresTwoFactor(false);
        setShowLoginDialog(false);
        setIsInitializing(false);
        return;
      }

      if (!options?.silent) {
        setIsInitializing(true);
      }

      try {
        const headers: Record<string, string> = {
          ...getRemoteUserAuthHeaders(),
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
        };

        const clientInstanceId = clientInstanceIdRef.current;
        if (clientInstanceId) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }

        const effectiveLabel = (deviceLabelRef.current ?? twoFactorDeviceLabel)?.trim();
        const resolvedLabel =
          effectiveLabel && effectiveLabel.length > 0 ? effectiveLabel : buildDefaultDeviceLabel();
        headers['X-Aglit-Device-Label'] = resolvedLabel;

        const existingToken = getRemoteSessionToken();
        if (existingToken) {
          headers['X-Aglit-Remote-Session'] = existingToken;
        }

        const authUrl =
          options?.forceChallengeReset === true
            ? `${remoteChatAuthPath}${remoteChatAuthPath.includes('?') ? '&' : '?'}resetChallenge=1`
            : remoteChatAuthPath;

        const response = await fetch(authUrl, {
          method: 'GET',
          credentials: 'include',
          headers,
        });

        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        if (payload?.authenticated) {
          if (typeof payload.sessionToken === 'string' && payload.sessionToken.trim().length > 0) {
            setRemoteSessionToken(payload.sessionToken.trim());
          }
          setIsAuthenticated(true);
          setShowLoginDialog(false);
          setRequiresTwoFactor(false);
          setTwoFactorChallenge(null);
          setTwoFactorError(null);
          return;
        }

        const reason = typeof payload?.reason === 'string' ? payload.reason : null;
        const requiresTwoFactorAuth =
          payload?.requiresTwoFactor === true ||
          reason === 'challenge_required' ||
          reason === 'missing_session' ||
          reason === 'invalid_session' ||
          reason === 'revoked' ||
          reason === 'expired';

        if (requiresTwoFactorAuth) {
          if (reason === 'invalid_session' || reason === 'revoked' || reason === 'expired') {
            clearRemoteSessionToken();
          }

          setRequiresTwoFactor(true);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          setTwoFactorCode('');
          setTwoFactorError(null);
          setVerifyingTwoFactor(false);

          if (payload?.challenge) {
            const challengePayload = payload.challenge as TwoFactorChallengePayload;
            setTwoFactorChallenge(challengePayload);
            if (challengePayload.deviceLabel && challengePayload.deviceLabel.trim().length > 0) {
              setTwoFactorDeviceLabel(challengePayload.deviceLabel.trim());
            }
          } else {
            setTwoFactorChallenge(null);
          }

          if (reason === 'invalid_session') {
            setTwoFactorError('Session expired. Enter a new code to continue.');
          }

          return;
        }

        if (payload?.requiresApiKey === true) {
          setShowLoginDialog(true);
          setIsAuthenticated(false);
          return;
        }

        if (payload?.requiresApiKey === false) {
          setIsAuthenticated(true);
          setShowLoginDialog(false);
          return;
        }

        setIsAuthenticated(false);
        setShowLoginDialog(true);
      } catch (validationError) {
        console.error('Failed to validate remote chat session:', validationError);
        setIsAuthenticated(false);
        setRequiresTwoFactor(false);
        setShowLoginDialog(true);
      } finally {
        if (!options?.silent) {
          setIsInitializing(false);
        }
      }
    },
    [allowLocalBypass, remoteChatAuthPath, twoFactorDeviceLabel]
  );

  useEffect(() => {
    void runSessionValidation();
  }, [runSessionValidation]);

  const handleTwoFactorCodeChange = useCallback((value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, TWO_FACTOR_CODE_LENGTH);
    setTwoFactorCode(digits);
    setTwoFactorError(null);
  }, []);

  const handleTwoFactorDeviceLabelChange = useCallback((value: string) => {
    const trimmed = value.replace(/\s+/g, ' ').trimStart();
    setTwoFactorDeviceLabel(trimmed);
    deviceLabelRef.current = trimmed;
  }, []);

  const handleResendTwoFactor = useCallback(() => {
    setTwoFactorCode('');
    setTwoFactorError(null);
    setVerifyingTwoFactor(false);
    setRequestingNewCode(true);
    void (async () => {
      try {
        await runSessionValidation({ silent: true, forceChallengeReset: true });
      } catch (error) {
        console.error('Failed to request new two-factor code:', error);
        setTwoFactorError('Unable to send a new code. Please try again.');
      } finally {
        setRequestingNewCode(false);
      }
    })();
  }, [runSessionValidation]);

  const handleSubmitTwoFactor = useCallback(
    async (event?: FormEvent<HTMLFormElement>) => {
      event?.preventDefault();
      if (!twoFactorChallenge) {
        void runSessionValidation();
        return;
      }

      const digits = twoFactorCode.replace(/\D/g, '').slice(0, TWO_FACTOR_CODE_LENGTH);
      if (digits.length !== TWO_FACTOR_CODE_LENGTH) {
        setTwoFactorError('Enter the 6-digit code shown on your desktop.');
        return;
      }

      const resolvedLabel =
        twoFactorDeviceLabel.trim().length > 0
          ? twoFactorDeviceLabel.trim()
          : buildDefaultDeviceLabel();
      deviceLabelRef.current = resolvedLabel;

      try {
        setVerifyingTwoFactor(true);
        setTwoFactorError(null);

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...getRemoteUserAuthHeaders(),
          'X-Requested-With': 'XMLHttpRequest',
        };

        const clientInstanceId = clientInstanceIdRef.current;
        if (clientInstanceId) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }
        headers['X-Aglit-Device-Label'] = resolvedLabel;

        const existingToken = getRemoteSessionToken();
        if (existingToken) {
          headers['X-Aglit-Remote-Session'] = existingToken;
        }

        const response = await fetch(remoteChatAuthPath, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            challengeId: twoFactorChallenge.challengeId,
            code: digits,
            deviceLabel: resolvedLabel,
            clientInstanceId,
          }),
        });

        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        if (response.ok && payload?.authenticated) {
          if (typeof payload.sessionToken === 'string' && payload.sessionToken.trim().length > 0) {
            setRemoteSessionToken(payload.sessionToken.trim());
          }
          setTwoFactorCode('');
          setTwoFactorError(null);
          setRequiresTwoFactor(false);
          setTwoFactorChallenge(null);
          setVerifyingTwoFactor(false);
          await runSessionValidation({ silent: true });
          return;
        }

        const reason = payload?.reason ?? null;
        if (reason === 'invalid_code') {
          setTwoFactorError(payload?.message ?? 'Invalid code. Please try again.');
        } else if (
          reason === 'challenge_expired' ||
          reason === 'challenge_not_found' ||
          reason === 'challenge_revoked'
        ) {
          setTwoFactorError(payload?.message ?? 'Code expired. Request a new one.');
          void runSessionValidation({ silent: true });
        } else {
          setTwoFactorError(payload?.message ?? 'Unable to verify the code. Please try again.');
        }
      } catch (error) {
        console.error('Failed to verify two-factor code:', error);
        setTwoFactorError('Unable to verify the code. Check your connection and try again.');
      } finally {
        setVerifyingTwoFactor(false);
      }
    },
    [
      runSessionValidation,
      remoteChatAuthPath,
      twoFactorChallenge,
      twoFactorCode,
      twoFactorDeviceLabel,
    ]
  );

  const normalizeProvider = useCallback((provider?: string | null): Provider => {
    if (!provider) {
      return 'claude';
    }
    const normalized = provider.toLowerCase();
    if (normalized === 'codex' || normalized === 'openai' || normalized === 'chatgpt') {
      return 'codex';
    }
    if (normalized === 'claude' || normalized === 'anthropic') {
      return 'claude';
    }
    if (normalized === 'gemini') {
      return 'gemini';
    }
    return 'claude';
  }, []);

  const resolvedProvider = useMemo(
    () => normalizeProvider(agent?.provider),
    [agent?.provider, normalizeProvider]
  );

  const resolvedModel = useMemo(() => {
    if (typeof agent?.model === 'string' && agent.model.trim().length > 0) {
      return agent.model.trim();
    }
    return null;
  }, [agent?.model]);

  useActiveSessionsStream(isAuthenticated || allowLocalBypass);

  // Track connection state for reconnection indicator
  const { connectionState, isReconnecting } = useActiveSessionsConnectionState();

  const handleReconnectClick = useCallback(() => {
    window.location.reload();
  }, []);

  const handleSessionIdChange = useCallback(
    (nextSessionId: string | null) => {
      if (typeof nextSessionId !== 'string') {
        return;
      }
      const trimmed = nextSessionId.trim();
      if (!trimmed) {
        return;
      }

      setSessionIdParam(prev => (prev === trimmed ? prev : trimmed));

      if (typeof window === 'undefined') {
        return;
      }

      try {
        const currentUrl = new URL(window.location.href);
        const existing = currentUrl.searchParams.get('sessionId');
        if (existing === trimmed) {
          return;
        }
        currentUrl.searchParams.set('sessionId', trimmed);
        const nextUrl = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`;
        window.history.replaceState({}, '', nextUrl);
      } catch (error) {
        console.warn('[RemoteChatPage] Failed to update sessionId in URL', error);
      }
    },
    [setSessionIdParam]
  );

  const hasActiveRemoteSession = useMemo(() => {
    if (!activeSessions || Object.keys(activeSessions).length === 0) {
      return false;
    }
    const normalizedAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
    return Object.values(activeSessions).some(session => {
      if (!session || session.status !== 'active') {
        return false;
      }
      if (normalizedAgentId) {
        return typeof session.agentId === 'string' && session.agentId === normalizedAgentId;
      }
      return true;
    });
  }, [activeSessions, agentId]);

  const showDisconnectedOverlay =
    isAuthenticated &&
    hasActiveRemoteSession &&
    (isReconnecting || connectionState === 'disconnected');

  useEffect(() => {
    if (!persistedSnapshotConfig) {
      return;
    }
    const hydrateCategory = (
      mapping: Record<string, PersistedSnapshotCollection> | undefined,
      fallbackType: LiveStreamEntry['streamType']
    ) => {
      if (!mapping) {
        return;
      }
      const store = useSessionStreamingStore.getState();
      Object.entries(mapping).forEach(([sessionKey, collection]) => {
        const normalizedSessionId =
          typeof sessionKey === 'string' && sessionKey.trim().length > 0 ? sessionKey.trim() : null;
        if (!normalizedSessionId) {
          return;
        }
        const snapshots = normalizeSnapshotCollection(collection);
        snapshots.forEach(snapshot => {
          const entry = snapshotToLiveStreamEntry(normalizedSessionId, snapshot, fallbackType);
          if (entry) {
            store.updateLiveStream(normalizedSessionId, entry);
          }
        });
      });
    };

    hydrateCategory(persistedSnapshotConfig.browserSnapshotsBySession, 'desktop');
    hydrateCategory(persistedSnapshotConfig.terminalSnapshotsBySession, 'terminal');
  }, [persistedSnapshotConfig]);

  // Check for injected config first (always available, even without auth)
  useEffect(() => {
    const injectedAgentId = (window as any).__AGENT_ID__;
    const injectedAgentConfig = (window as any).__AGENT_CONFIG__;

    if (injectedAgentId && injectedAgentConfig) {
      console.log('[RemoteChatPage] Using injected agent config:', {
        agentId: injectedAgentId,
        examplePhrasesCount: Array.isArray(injectedAgentConfig.examplePhrases)
          ? injectedAgentConfig.examplePhrases.length
          : 0,
        examplePhrases: Array.isArray(injectedAgentConfig.examplePhrases)
          ? injectedAgentConfig.examplePhrases
          : [],
      });
      setAgentId(injectedAgentId);
      const normalized = normalizeAgentForRemoteChat(injectedAgentConfig as AgentConfig);
      console.log('[RemoteChatPage] Normalized agent config:', {
        examplePhrasesCount: normalized?.examplePhrases?.length ?? 0,
        examplePhrases: normalized?.examplePhrases ?? [],
      });
      setAgent(normalized);
      setHasInjectedAgent(true);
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

  // Fetch chat config once on mount (config is static and doesn't change during session)
  useEffect(() => {
    if (!agentId) {
      return;
    }

    if (!allowLocalBypass && !isAuthenticated) {
      return;
    }

    const fetchChatConfig = async () => {
      try {
        const payload = await api.call<{ config?: RemoteChatConfigPayload } | null>({
          method: 'GET',
          path: '/agents/:agentId/chat-config',
          params: { agentId },
        });

        if (payload?.config) {
          setPersistedSnapshotConfig(payload.config as RemoteChatConfigPayload);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.toLowerCase().includes('404')) {
          console.warn(
            '[RemoteChat] Chat config endpoint unavailable for remote chat environment.'
          );
          return;
        }
        console.warn('[RemoteChat] Failed to load chat config:', error);
      }
    };

    void fetchChatConfig();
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
    const normalizedForkParam = forkParam && forkParam.trim().length > 0 ? forkParam.trim() : null;
    if (normalizedForkParam) {
      hasExplicitForkParamRef.current = true;
    }
    setForkSessionId(normalizedForkParam);
    const sessionParam = params.get('sessionId');
    setSessionIdParam(sessionParam && sessionParam.trim().length > 0 ? sessionParam.trim() : null);
    const contextParam = params.get('context');
    setSessionContextParam(
      contextParam && contextParam.trim().length > 0 ? contextParam.trim() : null
    );
    const exampleFilters = params.getAll('examplePhraseFilter');
    console.log('[RemoteChatPage] Parsing URL params:', {
      url: window.location.href,
      exampleFilters,
      allParams: Object.fromEntries(params.entries()),
    });
    if (exampleFilters.length === 0) {
      setSessionExampleFilterParam(null);
      console.log('[RemoteChatPage] No example phrase filter in URL');
    } else if (exampleFilters.length === 1) {
      const raw = exampleFilters[0];
      const parts = raw
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      if (parts.length === 0) {
        setSessionExampleFilterParam(null);
        console.log('[RemoteChatPage] Empty example phrase filter');
      } else if (parts.length === 1) {
        setSessionExampleFilterParam(parts[0]);
        console.log('[RemoteChatPage] Single example phrase filter:', parts[0]);
      } else {
        setSessionExampleFilterParam(parts);
        console.log('[RemoteChatPage] Multiple example phrase filters:', parts);
      }
    } else {
      const normalized = exampleFilters.map(value => value.trim()).filter(Boolean);
      setSessionExampleFilterParam(normalized.length > 0 ? normalized : null);
      console.log('[RemoteChatPage] Normalized example phrase filters:', normalized);
    }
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
    if (!sessionIdParam) {
      return;
    }
    if (hasExplicitForkParamRef.current) {
      return;
    }
    setForkSessionId(prev => {
      const prevTrimmed = typeof prev === 'string' ? prev.trim() : '';
      if (prevTrimmed === sessionIdParam) {
        return prev;
      }
      return sessionIdParam;
    });
  }, [sessionIdParam]);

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

      if (currentStatus !== 'ended' || previousStatus === 'ended') {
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

  // Load agent info from API if not injected (fallback)
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    if (hasInjectedAgent) {
      return; // Already hydrated from server-rendered payload
    }

    const hasAgentWithProvider =
      agent && typeof agent.provider === 'string' && agent.provider.trim().length > 0;
    if (hasAgentWithProvider) {
      return; // Already hydrated with full agent data
    }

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
  }, [isAuthenticated, agent, hasInjectedAgent]);

  // Get live streams for the current session (simple pattern like SessionDialog)
  // Subscribe directly to the store for the specific session
  const [liveStreamMap, setLiveStreamMap] = useState<Record<string, LiveStreamEntry> | null>(() => {
    if (!sessionIdParam) {
      return null;
    }
    return useSessionStreamingStore.getState().liveStreams[sessionIdParam] ?? null;
  });

  useEffect(() => {
    if (!sessionIdParam) {
      setLiveStreamMap(null);
      return;
    }

    setLiveStreamMap(useSessionStreamingStore.getState().liveStreams[sessionIdParam] ?? null);

    const unsubscribe = useSessionStreamingStore.subscribe(state => {
      const next = state.liveStreams[sessionIdParam] ?? null;
      setLiveStreamMap(next);
    });

    return unsubscribe;
  }, [sessionIdParam]);

  const handleLoginSuccess = () => {
    setShowLoginDialog(false);
    setIsAuthenticated(true);
  };

  if (requiresTwoFactor) {
    const challenge = twoFactorChallenge;
    return (
      <div className="safe-area-container flex min-h-screen w-full items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-black px-4 py-8 text-blue-100">
        <div className="w-full max-w-md space-y-6 rounded-3xl border border-blue-500/30 bg-slate-900/75 p-8 shadow-xl backdrop-blur-2xl">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-500/20 text-blue-200">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div className="space-y-1">
              <h1 className="text-xl font-semibold text-blue-50">Verify this device</h1>
              <p className="text-xs text-blue-200/70">
                Enter the one-time code shown on your desktop app to continue.
              </p>
            </div>
          </div>

          {challenge ? (
            <form className="space-y-6" onSubmit={handleSubmitTwoFactor}>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label
                    htmlFor={twoFactorCodeInputId}
                    className="text-xs font-semibold uppercase tracking-[0.15em] text-blue-200/70"
                  >
                    6-digit code
                  </label>
                  <button
                    type="button"
                    onClick={handleResendTwoFactor}
                    disabled={verifyingTwoFactor || requestingNewCode}
                    className="text-[11px] font-semibold uppercase tracking-[0.2em] text-blue-200/80 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                  >
                    {requestingNewCode ? 'Sending…' : 'Send new code'}
                  </button>
                </div>
                <input
                  id={twoFactorCodeInputId}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  value={twoFactorCode}
                  onChange={event => handleTwoFactorCodeChange(event.target.value)}
                  maxLength={TWO_FACTOR_CODE_LENGTH}
                  disabled={verifyingTwoFactor}
                  className="w-full rounded-2xl border border-blue-400/40 bg-slate-950/80 px-4 py-3 text-center text-2xl font-semibold tracking-[0.4em] text-blue-50 shadow-inner focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold uppercase tracking-[0.15em] text-blue-200/70">
                  Device name
                </label>
                <input
                  type="text"
                  placeholder="Friendly name for this device"
                  value={twoFactorDeviceLabel}
                  onChange={event => handleTwoFactorDeviceLabelChange(event.target.value)}
                  disabled={verifyingTwoFactor}
                  className="w-full rounded-2xl border border-blue-400/30 bg-slate-950/60 px-4 py-2.5 text-sm text-blue-100 shadow-inner focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 disabled:opacity-60"
                />
                <p className="text-[11px] text-blue-200/60">
                  This name appears in the desktop app when approving remote devices.
                </p>
              </div>

              {twoFactorError ? (
                <div className="rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs text-red-200">
                  {twoFactorError}
                </div>
              ) : null}

              <button
                type="submit"
                disabled={verifyingTwoFactor}
                className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-blue-600 via-sky-500 to-cyan-500 px-4 py-3 text-sm font-semibold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] transition hover:shadow-[0_0_60px_rgba(59,130,246,0.7)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {verifyingTwoFactor ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Verifying…
                  </>
                ) : (
                  'Verify & Connect'
                )}
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-3 rounded-2xl border border-blue-400/40 bg-blue-500/10 px-4 py-3 text-sm text-blue-100/80">
              <Loader2 className="h-4 w-4 animate-spin" />
              Waiting for a code from your desktop app…
            </div>
          )}

          <p className="text-[11px] text-blue-200/60">
            Need the code? Open the Aglit desktop app and look for the Anywhere Access approval
            dialog.
          </p>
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
          <div className="pt-2">
            <button
              type="button"
              onClick={() => {
                if (isMobileEmbed) {
                  handleMobileBack();
                  return;
                }
                if (window.history.length > 1) {
                  window.history.back();
                  return;
                }
                window.location.assign('/');
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300/60 bg-white px-12 py-3 min-w-[160px] text-lg font-semibold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 dark:border-slate-600/60 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-slate-500 dark:hover:bg-slate-700"
            >
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Render the session dialog in always-open mode, full screen
  return (
    <div className="remote-chat-page safe-area-container flex min-h-screen w-full flex-col bg-slate-950">
      {/* Loading screen overlay with door opening transition */}
      {isLoadingScreenVisible && (
        <div
          className="fixed inset-0 z-[99999] pointer-events-none"
          style={{ perspective: '1500px' }}
        >
          {/* Left door panel */}
          <div
            className="absolute inset-y-0 left-0 w-1/2 bg-gradient-to-br from-slate-900 via-slate-950 to-black overflow-hidden transition-transform duration-700 ease-in-out"
            style={{
              transformOrigin: 'left center',
              transform: isLoadingScreenFadingOut ? 'rotateY(-95deg)' : 'rotateY(0deg)',
              backfaceVisibility: 'hidden',
            }}
          >
            {/* Ambient background layers - left half */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none">
              <div className="absolute -top-36 left-1/2 h-[380px] w-[380px] rounded-full bg-sky-500/15 blur-[125px]"></div>
              <div className="absolute bottom-[-170px] right-[-20%] h-[440px] w-[440px] rounded-full bg-blue-500/12 blur-[160px]"></div>
              <div className="absolute top-1/2 left-full -translate-y-1/2 h-[620px] w-[620px] rounded-full bg-slate-800/20 blur-[180px]"></div>
            </div>
            {/* Door edge highlight */}
            <div className="absolute inset-y-0 right-0 w-[2px] bg-gradient-to-b from-blue-400/20 via-blue-400/40 to-blue-400/20"></div>
          </div>

          {/* Right door panel */}
          <div
            className="absolute inset-y-0 right-0 w-1/2 bg-gradient-to-br from-slate-900 via-slate-950 to-black overflow-hidden transition-transform duration-700 ease-in-out"
            style={{
              transformOrigin: 'right center',
              transform: isLoadingScreenFadingOut ? 'rotateY(95deg)' : 'rotateY(0deg)',
              backfaceVisibility: 'hidden',
            }}
          >
            {/* Ambient background layers - right half */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none">
              <div className="absolute -top-36 right-1/2 h-[380px] w-[380px] rounded-full bg-sky-500/15 blur-[125px]"></div>
              <div className="absolute bottom-[-170px] left-[-20%] h-[440px] w-[440px] rounded-full bg-blue-500/12 blur-[160px]"></div>
              <div className="absolute top-1/2 right-full -translate-y-1/2 h-[620px] w-[620px] rounded-full bg-slate-800/20 blur-[180px]"></div>
            </div>
            {/* Door edge highlight */}
            <div className="absolute inset-y-0 left-0 w-[2px] bg-gradient-to-b from-blue-400/20 via-blue-400/40 to-blue-400/20"></div>
          </div>

          {/* Loading content - centered, fades out as doors open */}
          <div
            className={`absolute inset-0 flex items-center justify-center transition-opacity duration-300 ease-out ${
              isLoadingScreenFadingOut ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <div className="relative z-10 flex flex-col items-center gap-6">
              {/* App logo */}
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-400 shadow-lg shadow-blue-500/30 flex items-center justify-center">
                <img
                  src={getAssetPath('logo.png')}
                  alt="Aglit AI"
                  className="h-9 w-9 brightness-0 invert"
                />
              </div>

              {/* Loading text */}
              <p className="text-sm font-medium text-slate-400">Loading chat interface...</p>

              {/* Animated progress bar */}
              <div className="w-48 h-1 bg-slate-700/60 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 via-cyan-400 to-blue-500 rounded-full"
                  style={{
                    backgroundSize: '200% 100%',
                    animation:
                      'startup-progress 2.5s ease-out forwards, startup-shimmer 1.5s ease-in-out infinite',
                  }}
                />
              </div>
            </div>
          </div>

          {/* Inline keyframes for the progress animation */}
          <style>{`
            @keyframes startup-progress {
              0% { width: 0%; }
              60% { width: 65%; }
              80% { width: 85%; }
              100% { width: 95%; }
            }
            @keyframes startup-shimmer {
              0%, 100% { background-position: 200% 0; }
              50% { background-position: -200% 0; }
            }
          `}</style>
        </div>
      )}
      <ApiKeyLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />

      {/* Connection status indicator - shows when a running session loses connection */}
      {showDisconnectedOverlay && (
        <div className="fixed inset-0 z-[100000] flex items-center justify-center bg-slate-950/85 backdrop-blur-sm px-4">
          <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-white/15 bg-slate-900/90 px-8 py-6 text-center text-white shadow-2xl">
            <div className="flex items-center gap-3 text-white">
              <WifiOff className="h-5 w-5" />
              <span className="text-lg font-semibold">Disconnected from desktop app</span>
            </div>
            <p className="text-sm text-white/70">
              Your remote session lost its connection. Reconnect when the desktop app is back
              online.
            </p>
            <button
              type="button"
              onClick={handleReconnectClick}
              className="inline-flex w-full items-center justify-center rounded-xl bg-white/90 px-4 py-2.5 text-base font-semibold text-slate-900 transition hover:bg-white"
            >
              Reconnect
            </button>
          </div>
        </div>
      )}

      {isAuthenticated && agent && agentId ? (
        <main className="flex flex-1 min-h-0 max-h-full flex-col overflow-hidden">
          <SessionDialog
            isOpen={true}
            onClose={() => {
              // Remote chat is a dedicated page; closing is a no-op.
            }}
            agentId={agentId}
            provider={resolvedProvider}
            defaultModel={resolvedModel}
            initialMessage=""
            autoLaunch={false}
            onAutoLaunchComplete={() => {}}
            initialSession={null}
            forkSessionId={forkSessionId}
            allowSessionActions={false}
            streamPreferencesOverride={streamPreferencesOverride ?? undefined}
            hideToolEvents={streamPreferencesOverride?.hideToolUse === true}
            agentConfigOverride={agent}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="flex flex-1 min-h-0 max-h-full bg-transparent"
            layout="public"
            showInlineLiveStreamDock={true}
            allowAgentNavigation={false}
            headerVariant="publicChat"
            onBack={isMobileEmbed ? handleMobileBack : undefined}
            sessionContext={sessionContextParam}
            examplePhraseTagFilter={sessionExampleFilterParam}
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
                  typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__ === true;
                const resolvedAgentId = targetAgentId ?? agentId ?? null;

                if (publicChatMode) {
                  const basePath = `/sessions/${encodeURIComponent(normalizedSessionId)}/history`;
                  if (resolvedAgentId) {
                    return `${basePath}?agentId=${encodeURIComponent(resolvedAgentId)}`;
                  }
                  return basePath;
                }

                if (forkSessionId && normalizedSessionId === forkSessionId && resolvedAgentId) {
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
            onSessionIdChange={handleSessionIdChange}
          />
        </main>
      ) : null}
    </div>
  );
}
