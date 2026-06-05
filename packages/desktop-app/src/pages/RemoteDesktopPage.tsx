/* eslint-disable max-lines */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';
import type { LiveStream } from '@aglit-ai/types';

import { type InitSessionParams, runtimeAPI } from '../api/runtime-api';
import { CompanyEmailLoginDialog } from '../components/CompanyEmailLoginDialog';
import { ChatDialog } from '../components/chat/dialog/ChatDialog';
import { snapshotToLiveStreamEvent } from '../components/chat/dialog/chatDialogStateLiveStreams';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { WebRTCLiveStreamWindow } from '../components/chat/live-stream/WebRTCLiveStreamWindow';
import { RemoteMobileSurfaceFrame } from '../components/remote/RemoteMobileSurfaceFrame';
import { RemoteSurfaceStatusScreen } from '../components/remote/RemoteSurfaceStatusScreen';
import { REMOTE_API_PREFIX } from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useRemoteSurfaceAuthGate } from '../hooks/useRemoteSurfaceAuthGate';
import { RemoteTwoFactorPage } from '../pages/RemoteTwoFactorPage';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  detectMobileEmbed,
  handleRemoteSurfaceBackNavigation,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';
import {
  notifyRemoteChatSessionChanged,
  setPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatSurface,
} from '../utils/remoteScopedNavigation';
import { isCanonicalRemoteDeviceSurfaceLocation } from '../utils/remoteSurfaceScope';

const desktopStreamStartPromises = new Map<string, Promise<void>>();
const DESKTOP_STREAM_START_REUSE_TIMEOUT_MS = 15000;
const DESKTOP_STREAM_REQUEST_TIMEOUT_MS = 8000;
const DESKTOP_STREAM_FRAME_REFRESH_INTERVAL_MS = 1200;
const MIN_DESKTOP_STREAM_VIEWPORT_WIDTH = 640;
const MIN_DESKTOP_STREAM_VIEWPORT_HEIGHT = 360;
const REMOTE_DESKTOP_SESSION_CONTEXT = 'remote-desktop';
const DEFAULT_DESKTOP_STREAM_ID = 'display-1';

const getDesktopStreamNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const createRemoteDesktopSessionId = (): string => {
  const cryptoRandomUUID =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID.bind(crypto)
      : null;
  if (cryptoRandomUUID) {
    return cryptoRandomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, marker => {
    const random = Math.floor(Math.random() * 16);
    const value = marker === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
};

const waitForExistingDesktopStreamStart = async (
  existingStart: Promise<void>
): Promise<'completed' | 'failed' | 'timed-out'> => {
  return Promise.race([
    existingStart.then(
      () => 'completed' as const,
      () => 'failed' as const
    ),
    new Promise<'timed-out'>(resolve => {
      window.setTimeout(() => resolve('timed-out'), DESKTOP_STREAM_START_REUSE_TIMEOUT_MS);
    }),
  ]);
};

const waitForDesktopStreamRetry = (delayMs: number): Promise<void> =>
  new Promise(resolve => {
    window.setTimeout(resolve, delayMs);
  });

const withDesktopStreamTimeout = async <T,>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  onTimeout?: () => void
): Promise<T> => {
  let timeoutId: number | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          onTimeout?.();
          reject(new Error(message));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }
};

const getRemoteSurfaceErrorStatus = (error: unknown): number | null =>
  typeof (error as { status?: unknown })?.status === 'number'
    ? ((error as { status: number }).status as number)
    : null;

const buildUnavailableDeviceMessage = (deviceId: string | null): string => {
  void deviceId;
  return 'Device unreachable. The desktop app did not respond while starting the interactive stream. Retry in a moment.';
};

const isLikelyHtmlErrorMessage = (message: string): boolean =>
  /<!doctype\s+html|<html[\s>]|<\/html>/i.test(message);

const isLikelyRemoteTransportFailure = (message: string, status: number | null): boolean => {
  const normalizedMessage = message.toLowerCase();
  return (
    isLikelyHtmlErrorMessage(message) ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 524 ||
    status === 530 ||
    normalizedMessage.includes('bad gateway') ||
    normalizedMessage.includes('gateway timeout') ||
    normalizedMessage.includes('tunnel_unreachable') ||
    normalizedMessage.includes('remote tunnel') ||
    normalizedMessage.includes('cloudflare') ||
    normalizedMessage.includes('fetch failed')
  );
};

const toUserFacingRemoteDesktopError = (error: unknown, deviceId: string | null): string => {
  const status = getRemoteSurfaceErrorStatus(error);
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (isLikelyRemoteTransportFailure(message, status)) {
    return buildUnavailableDeviceMessage(deviceId);
  }
  return message || buildUnavailableDeviceMessage(deviceId);
};

const isDeadDesktopStream = (stream: LiveStream | null | undefined): boolean =>
  Boolean(stream && stream.status && stream.status !== 'running');

const buildPendingDesktopStream = (
  sessionId: string,
  streamId: string,
  agentId?: string | null
): LiveStream => {
  const timestamp = Date.now();
  return {
    streamId,
    appId: 'desktop',
    appName: 'Desktop',
    appIcon: null,
    windowId: 'display:1',
    windowName: 'Desktop',
    timestamp,
    sessionId,
    agentId: agentId?.trim() || '',
    createdAt: timestamp,
    updatedAt: timestamp,
    status: 'running',
    frames: [],
    annotations: [],
  };
};

const isEncryptedEnvelopeErrorMessage = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes('_aglitEncrypted') ||
    message.includes('"algorithm":"AES-256-GCM"') ||
    message.includes('Failed to decrypt encrypted response') ||
    message.includes('Failed to decrypt public chat response') ||
    message.includes('Encryption key missing or invalid')
  );
};

const shouldDebugRemoteComputer = (): boolean =>
  typeof window !== 'undefined' && (window as any).__AGLIT_DEBUG_REMOTE_COMPUTER__ === true;

const normalizeWorkspaceScopedAgentId = (
  agentId: string | null | undefined,
  workspaceId: string | null
): string | null => {
  const trimmed = agentId?.trim() || null;
  if (!trimmed) {
    return null;
  }
  if (workspaceId && trimmed === ROOT_AGENT_ID) {
    return null;
  }
  return trimmed;
};

const readRemoteSurfaceQueryParam = (name: string): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const value = new URLSearchParams(window.location.search).get(name)?.trim();
  return value || null;
};

export function RemoteDesktopPage() {
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const querySessionId = readRemoteSurfaceQueryParam('sessionId');
  const queryAgentId = readRemoteSurfaceQueryParam('agentId');
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const [streamId, setStreamId] = useState<string | null>(null);
  const [hydratedStream, setHydratedStream] = useState<LiveStream | null>(null);
  const [starting, setStarting] = useState(false);
  const [startPhase, setStartPhase] = useState<string | null>(null);
  const [startElapsedMs, setStartElapsedMs] = useState<number | null>(null);
  const [chatPaneOpen, setChatPaneOpen] = useState(false);
  const [chatPaneSessionId, setChatPaneSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window === 'undefined' ? MIN_DESKTOP_STREAM_VIEWPORT_WIDTH : window.innerWidth,
    height: typeof window === 'undefined' ? MIN_DESKTOP_STREAM_VIEWPORT_HEIGHT : window.innerHeight,
  }));
  const autoRecoveryAttemptedSessionRef = useRef<string | null>(null);
  const streamOnlySessionIdsRef = useRef<Set<string>>(new Set());
  const isMobileEmbed = detectMobileEmbed();
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return !isMobileEmbed || (window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true;
  });
  const [mobileAuthReady, setMobileAuthReady] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return !isMobileEmbed || hasMobileRemoteAuthMaterial();
  });
  const canonicalRemoteDeviceSurface = isCanonicalRemoteDeviceSurfaceLocation();
  const remoteSurfaceReady = mobileBridgeReady && mobileAuthReady;
  const effectiveWorkspaceId = remoteScopeWorkspaceId?.trim() || routeWorkspaceId?.trim() || null;
  const effectiveDeviceId = remoteScopeDeviceId?.trim() || routeDeviceId?.trim() || null;
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? querySessionId : routeSessionId
  );
  const {
    status: authStatus,
    error: authError,
    isReady: authReady,
    requiresEmail,
    requiresTwoFactor,
    refresh: refreshAuthGate,
    handleTwoFactorComplete,
  } = useRemoteSurfaceAuthGate(isMobileEmbed ? remoteSurfaceReady : true, {
    workspaceId: effectiveWorkspaceId,
    deviceId: effectiveDeviceId,
  });
  const effectiveAuthStatus = authStatus;
  const effectiveAuthError = authError;
  const effectiveAuthReady = authReady;
  const effectiveRequiresEmail = requiresEmail;
  const effectiveRequiresTwoFactor = requiresTwoFactor;

  useEffect(() => {
    if (canonicalRemoteDeviceSurface) {
      return;
    }
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [canonicalRemoteDeviceSurface, routeSessionId, sessionId]);

  const sessionInitializationAgentId =
    normalizeWorkspaceScopedAgentId(routeSessionInitAgentId, effectiveWorkspaceId) ||
    normalizeWorkspaceScopedAgentId(routeAgentId, effectiveWorkspaceId) ||
    normalizeWorkspaceScopedAgentId(queryAgentId, effectiveWorkspaceId) ||
    normalizeWorkspaceScopedAgentId(remoteResolvedContext?.resolvedAgentId, effectiveWorkspaceId) ||
    ROOT_AGENT_ID;
  const effectiveAgentId = sessionInitializationAgentId?.trim() || undefined;
  const remoteDesktopAgentId = sessionInitializationAgentId?.trim() || undefined;
  const explicitAgentId = effectiveAgentId;
  const liveStreamStateAgentId = remoteDesktopAgentId ?? null;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__AGLIT_REMOTE_COMPUTER_DEBUG__ = {
      routeDeviceId,
      routeWorkspaceId,
      routeSessionId,
      routeAgentId,
      canonicalRemoteDeviceSurface,
      effectiveWorkspaceId,
      effectiveAgentId,
      remoteDesktopAgentId,
      effectiveDeviceId,
      explicitAgentId,
      sessionId,
      streamId,
      starting,
      startPhase,
      startElapsedMs,
      error,
      authStatus: effectiveAuthStatus,
      authReady: effectiveAuthReady,
      requiresTwoFactor: effectiveRequiresTwoFactor,
      activeWorkspaceAccessId: remoteResolvedContext?.workspaceId ?? null,
      hydratedStreamId: hydratedStream?.streamId ?? null,
      hydratedStreamStatus: hydratedStream?.status ?? null,
      hydratedFrameCount: hydratedStream?.frames?.length ?? 0,
    };
  }, [
    remoteResolvedContext?.workspaceId,
    canonicalRemoteDeviceSurface,
    effectiveAgentId,
    effectiveAuthReady,
    effectiveAuthStatus,
    effectiveDeviceId,
    effectiveRequiresTwoFactor,
    effectiveWorkspaceId,
    remoteDesktopAgentId,
    error,
    explicitAgentId,
    hydratedStream,
    routeAgentId,
    routeDeviceId,
    routeSessionId,
    routeWorkspaceId,
    sessionId,
    startElapsedMs,
    startPhase,
    starting,
    streamId,
  ]);

  const ensureRemoteBrowserSession = useCallback(async (): Promise<boolean> => {
    if (
      effectiveAuthReady &&
      !effectiveRequiresTwoFactor &&
      !effectiveRequiresEmail &&
      effectiveAuthStatus === 'ready'
    ) {
      console.log('[RemoteComputerPage] ensureRemoteBrowserSession already ready', {
        effectiveWorkspaceId,
        effectiveDeviceId,
      });
      return true;
    }

    const result = await refreshAuthGate({
      silent: true,
      forceValidateMobileBootstrap: false,
    });
    console.log('[RemoteComputerPage] ensureRemoteBrowserSession', {
      result,
      effectiveWorkspaceId,
      effectiveDeviceId,
      authStatus: effectiveAuthStatus,
      authReady: effectiveAuthReady,
      requiresTwoFactor: effectiveRequiresTwoFactor,
      requiresEmail: effectiveRequiresEmail,
    });
    return result;
  }, [
    canonicalRemoteDeviceSurface,
    effectiveAuthReady,
    effectiveAuthStatus,
    effectiveDeviceId,
    effectiveRequiresEmail,
    effectiveRequiresTwoFactor,
    effectiveWorkspaceId,
    isMobileEmbed,
    refreshAuthGate,
  ]);

  useEffect(() => {
    if (!isMobileEmbed || typeof window === 'undefined') {
      return;
    }
    if (!mobileBridgeReady) {
      return;
    }
    const authBlocked =
      effectiveRequiresTwoFactor ||
      effectiveRequiresEmail ||
      (!effectiveAuthReady && effectiveAuthStatus === 'error');
    if (!authBlocked) {
      return;
    }

    setStarting(false);
    const reason = effectiveRequiresTwoFactor
      ? 'challenge_required'
      : effectiveRequiresEmail
        ? 'missing_session'
        : 'invalid_session';
    window.dispatchEvent(
      new CustomEvent('remoteSessionAuthRequired', {
        detail: {
          reason,
          source: 'remote-desktop-auth-gate',
          requiresTwoFactor: effectiveRequiresTwoFactor,
          requiresEmail: effectiveRequiresEmail,
          message: effectiveAuthError ?? null,
        },
      })
    );
  }, [
    effectiveAuthError,
    effectiveAuthReady,
    effectiveAuthStatus,
    effectiveRequiresEmail,
    effectiveRequiresTwoFactor,
    isMobileEmbed,
    mobileBridgeReady,
  ]);

  useEffect(() => {
    const remoteApiBasePath = REMOTE_API_PREFIX;
    applyRemoteRuntimeWindowState({
      apiBasePath: remoteApiBasePath,
      pageBasePath: remoteApiBasePath.replace(/\/api$/, ''),
      authReady: effectiveAuthReady,
    });
  }, [effectiveAuthReady, effectiveWorkspaceId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileBridgeReady(true);
      return;
    }

    if (!isMobileEmbed) {
      setMobileBridgeReady(true);
      return;
    }

    if ((window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true) {
      setMobileBridgeReady(true);
      return;
    }

    const handleReady = () => {
      setMobileBridgeReady(true);
    };
    window.addEventListener('aglitMobileBridgeReady', handleReady);

    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleReady);
    };
  }, [isMobileEmbed]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileAuthReady(true);
      return;
    }

    if (!isMobileEmbed) {
      setMobileAuthReady(true);
      return;
    }

    if (hasMobileRemoteAuthMaterial()) {
      setMobileAuthReady(true);
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;

    const finish = (ready: boolean) => {
      if (cancelled) {
        return;
      }
      setMobileAuthReady(ready);
    };

    const check = () => {
      if (cancelled) {
        return;
      }
      if (hasMobileRemoteAuthMaterial()) {
        if (pollTimer !== null) {
          window.clearInterval(pollTimer);
        }
        finish(true);
      }
    };

    const handleRuntimeUpdate = () => {
      check();
    };

    window.addEventListener('aglitMobileBridgeReady', handleRuntimeUpdate);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleRuntimeUpdate);
    pollTimer = window.setInterval(check, 100);

    return () => {
      cancelled = true;
      window.removeEventListener('aglitMobileBridgeReady', handleRuntimeUpdate);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleRuntimeUpdate);
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
    };
  }, [isMobileEmbed]);

  const storeStream = useLiveStreamStore(
    useCallback(
      state =>
        sessionId && streamId
          ? ((state.streams[sessionId]?.[streamId] as LiveStream | undefined) ?? null)
          : null,
      [sessionId, streamId]
    )
  );

  const optimisticStream = useMemo(
    () =>
      sessionId && streamId
        ? buildPendingDesktopStream(sessionId, streamId, liveStreamStateAgentId)
        : null,
    [liveStreamStateAgentId, sessionId, streamId]
  );
  const hydratedStreamForSession =
    sessionId && hydratedStream?.sessionId === sessionId ? hydratedStream : null;
  const resolvedStreamCandidate = storeStream ?? hydratedStreamForSession;
  const shouldIgnoreStaleResolvedDesktopStream = Boolean(
    canonicalRemoteDeviceSurface &&
    streamId &&
    resolvedStreamCandidate &&
    isDeadDesktopStream(resolvedStreamCandidate)
  );
  const shouldMountOptimisticStream = Boolean(optimisticStream);
  const activeStream = shouldIgnoreStaleResolvedDesktopStream
    ? shouldMountOptimisticStream
      ? (optimisticStream ?? resolvedStreamCandidate)
      : null
    : (resolvedStreamCandidate ?? (shouldMountOptimisticStream ? optimisticStream : null));
  const hasResolvedStreamState = Boolean(
    resolvedStreamCandidate && !shouldIgnoreStaleResolvedDesktopStream
  );
  const usingPlaceholderStream = Boolean(!hasResolvedStreamState && optimisticStream);
  const hasStaleDesktopBootstrapState = Boolean(
    (streamId && !sessionId) || (!canonicalRemoteDeviceSurface && isDeadDesktopStream(activeStream))
  );
  const activeStreamFrameCount = activeStream?.frames?.length ?? 0;
  const activeStreamHasFrames = activeStreamFrameCount > 0;
  const desktopStreamViewportLargeEnough = true;
  const shouldUseSmallScreenWebFrame =
    !isMobileEmbed &&
    viewportSize.width > 0 &&
    viewportSize.height > 0 &&
    viewportSize.width < MIN_DESKTOP_STREAM_VIEWPORT_WIDTH &&
    viewportSize.height >= MIN_DESKTOP_STREAM_VIEWPORT_WIDTH;
  const shouldUseSurfaceFrame = isMobileEmbed || shouldUseSmallScreenWebFrame;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateViewportSize = () => {
      setViewportSize({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };
    updateViewportSize();
    window.addEventListener('resize', updateViewportSize);
    window.addEventListener('orientationchange', updateViewportSize);
    return () => {
      window.removeEventListener('resize', updateViewportSize);
      window.removeEventListener('orientationchange', updateViewportSize);
    };
  }, []);

  const hydrateDesktopStream = useCallback(
    async (targetSessionId: string, targetAgentId: string | null | undefined) => {
      const resolvedAgentId =
        typeof targetAgentId === 'string' && targetAgentId.trim().length > 0
          ? targetAgentId.trim()
          : null;
      if (!resolvedAgentId) {
        throw new Error('Agent ID is required before loading desktop stream state.');
      }
      if (shouldDebugRemoteComputer()) {
        console.log('[RemoteComputerPage] hydrateDesktopStream:start', {
          targetSessionId,
          targetAgentId: resolvedAgentId,
          streamId,
          effectiveDeviceId,
        });
      }
      let rawSnapshots: Record<string, LiveStream> | null = null;

      if (!rawSnapshots || Object.keys(rawSnapshots).length === 0) {
        const response = await runtimeAPI.getLiveStreamSnapshots(
          targetSessionId,
          resolvedAgentId,
          {
            tail: 20,
            includeSnapshots: true,
          },
          effectiveWorkspaceId
        );

        rawSnapshots = response?.snapshots ?? null;
        if (shouldDebugRemoteComputer()) {
          console.log('[RemoteComputerPage] hydrateDesktopStream:snapshots-response', {
            targetSessionId,
            targetAgentId: resolvedAgentId,
            snapshotKeys: rawSnapshots ? Object.keys(rawSnapshots) : [],
          });
        }
      }

      if (!rawSnapshots || Object.keys(rawSnapshots).length === 0) {
        const state = await runtimeAPI.getLiveStreamState(
          targetSessionId,
          resolvedAgentId,
          effectiveWorkspaceId
        );
        rawSnapshots =
          state && typeof state === 'object'
            ? 'snapshots' in state && state.snapshots && typeof state.snapshots === 'object'
              ? (state.snapshots as Record<string, LiveStream>)
              : (state as Record<string, LiveStream>)
            : null;
        if (shouldDebugRemoteComputer()) {
          console.log('[RemoteComputerPage] hydrateDesktopStream:state-response', {
            targetSessionId,
            targetAgentId: targetAgentId ?? null,
            stateKeys: rawSnapshots ? Object.keys(rawSnapshots) : [],
          });
        }
      }

      const snapshots = rawSnapshots
        ? Object.values(rawSnapshots)
            .map(snapshot =>
              snapshotToLiveStreamEvent(
                snapshot as LiveStream,
                targetSessionId,
                targetAgentId ?? ''
              )
            )
            .filter((entry): entry is LiveStream => Boolean(entry))
        : [];

      if (shouldDebugRemoteComputer()) {
        console.log('[RemoteComputerPage] hydrateDesktopStream:normalized', {
          targetSessionId,
          targetAgentId: targetAgentId ?? null,
          normalizedCount: snapshots.length,
          normalizedStreamIds: snapshots.map(entry => entry.streamId),
        });
      }

      if (snapshots.length > 0) {
        useLiveStreamStore
          .getState()
          .hydrateStreams(targetSessionId, snapshots, targetAgentId ?? undefined);

        const preferredDesktopStream = snapshots.find(
          entry => entry.appId === 'desktop' || entry.streamId === 'display-1'
        );
        if (preferredDesktopStream) {
          setHydratedStream(preferredDesktopStream);
          if (!streamId || streamId !== preferredDesktopStream.streamId) {
            setStreamId(preferredDesktopStream.streamId);
          }
          if (shouldDebugRemoteComputer()) {
            console.log('[RemoteComputerPage] hydrateDesktopStream:selected-stream', {
              targetSessionId,
              targetAgentId: targetAgentId ?? null,
              selectedStreamId: preferredDesktopStream.streamId,
              status: preferredDesktopStream.status,
              frameCount: preferredDesktopStream.frames?.length ?? 0,
            });
          }
        }
      }
    },
    [canonicalRemoteDeviceSurface, effectiveDeviceId, routeWorkspaceId, streamId]
  );

  const ensureSession = useCallback(async (): Promise<string> => {
    if (sessionId) {
      return sessionId;
    }
    if (canonicalRemoteDeviceSurface) {
      const streamOnlySessionId = createRemoteDesktopSessionId();
      streamOnlySessionIdsRef.current.add(streamOnlySessionId);
      setSessionId(streamOnlySessionId);
      replaceRoute({
        sessionId: null,
        agentId: explicitAgentId ?? sessionInitializationAgentId,
        sessionInitAgentId: sessionInitializationAgentId,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        view: 'computer',
      });
      return streamOnlySessionId;
    }
    if (!sessionInitializationAgentId && !effectiveWorkspaceId) {
      throw new Error('No primary assistant is available for this device.');
    }
    const initParams: InitSessionParams = canonicalRemoteDeviceSurface
      ? sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            context: REMOTE_DESKTOP_SESSION_CONTEXT,
            focus: false,
            remotelyInitiated: true,
          }
        : {
            agentId: ROOT_AGENT_ID,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            context: REMOTE_DESKTOP_SESSION_CONTEXT,
            focus: false,
            remotelyInitiated: true,
          }
      : sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            focus: false,
            userInitiated: true,
          }
        : {
            agentId: ROOT_AGENT_ID,
            workspaceId: effectiveWorkspaceId as string,
            focus: false,
            userInitiated: true,
          };
    const initResult = await runtimeAPI.initSession(initParams);
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: canonicalRemoteDeviceSurface ? null : initResult.sessionId,
      agentId: explicitAgentId ?? sessionInitializationAgentId,
      sessionInitAgentId: sessionInitializationAgentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      view: 'computer',
    });
    return initResult.sessionId;
  }, [
    canonicalRemoteDeviceSurface,
    effectiveAgentId,
    explicitAgentId,
    replaceRoute,
    effectiveWorkspaceId,
    sessionId,
    sessionInitializationAgentId,
  ]);

  const ensureChatSession = useCallback(async (): Promise<string | null> => {
    const repaired = await ensureRemoteBrowserSession();
    if (!repaired) {
      return null;
    }

    if (chatPaneSessionId) {
      return chatPaneSessionId;
    }

    if (canonicalRemoteDeviceSurface) {
      const initResult = await runtimeAPI.initSession({
        agentId: sessionInitializationAgentId || ROOT_AGENT_ID,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        context: REMOTE_DESKTOP_SESSION_CONTEXT,
        focus: false,
        userInitiated: true,
      });
      replaceRoute({
        sessionId: null,
        agentId: explicitAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID,
        sessionInitAgentId: sessionInitializationAgentId ?? ROOT_AGENT_ID,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        view: 'computer',
      });
      return initResult.sessionId;
    }

    if (sessionId) {
      if (streamOnlySessionIdsRef.current.has(sessionId)) {
        // Keep the active desktop stream mounted on its stream-only id, but create a real
        // chat session for the split pane.
      } else {
        return sessionId;
      }
    }

    if (sessionId && streamOnlySessionIdsRef.current.has(sessionId)) {
      const initResult = await runtimeAPI.initSession({
        agentId: sessionInitializationAgentId || ROOT_AGENT_ID,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        context: REMOTE_DESKTOP_SESSION_CONTEXT,
        focus: false,
        remotelyInitiated: true,
      });
      replaceRoute({
        sessionId: null,
        agentId: explicitAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID,
        sessionInitAgentId: sessionInitializationAgentId ?? ROOT_AGENT_ID,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        view: 'computer',
      });
      return initResult.sessionId;
    }

    if (sessionId) {
      return sessionId;
    }

    if (!canonicalRemoteDeviceSurface || querySessionId) {
      return ensureSession();
    }

    const initResult = await runtimeAPI.initSession({
      agentId: sessionInitializationAgentId || ROOT_AGENT_ID,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      context: REMOTE_DESKTOP_SESSION_CONTEXT,
      focus: false,
      remotelyInitiated: true,
    });
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: null,
      agentId: explicitAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID,
      sessionInitAgentId: sessionInitializationAgentId ?? ROOT_AGENT_ID,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      view: 'computer',
    });
    return initResult.sessionId;
  }, [
    canonicalRemoteDeviceSurface,
    effectiveWorkspaceId,
    ensureRemoteBrowserSession,
    ensureSession,
    chatPaneSessionId,
    explicitAgentId,
    querySessionId,
    replaceRoute,
    sessionId,
    sessionInitializationAgentId,
  ]);

  const handleChatPaneSessionIdChange = useCallback(
    (nextSessionId: string | null) => {
      const normalizedSessionId = nextSessionId?.trim() || null;
      if (!normalizedSessionId) {
        return;
      }
      setChatPaneSessionId(currentSessionId =>
        currentSessionId === normalizedSessionId ? currentSessionId : normalizedSessionId
      );
      const chatAgentId = explicitAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID;
      notifyRemoteChatSessionChanged(
        normalizedSessionId,
        effectiveWorkspaceId && chatAgentId === ROOT_AGENT_ID ? null : chatAgentId
      );
    },
    [effectiveWorkspaceId, explicitAgentId, sessionInitializationAgentId]
  );

  const handleOpenChat = useCallback(async () => {
    const chatSessionId = await ensureChatSession();
    if (!chatSessionId) {
      return;
    }
    setPreferredRemoteChatDesktopSnapshot(chatSessionId, activeStream);
    setPreferredRemoteChatSurface(chatSessionId, 'desktop');
    const chatAgentId = explicitAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID;
    setChatPaneSessionId(chatSessionId);
    setChatPaneOpen(true);
    notifyRemoteChatSessionChanged(
      chatSessionId,
      effectiveWorkspaceId && chatAgentId === ROOT_AGENT_ID ? null : chatAgentId
    );
  }, [
    effectiveWorkspaceId,
    activeStream,
    ensureChatSession,
    explicitAgentId,
    sessionInitializationAgentId,
  ]);

  const handleToggleChat = useCallback(() => {
    if (chatPaneOpen) {
      setChatPaneOpen(false);
      return;
    }
    void handleOpenChat();
  }, [chatPaneOpen, handleOpenChat]);

  useEffect(() => {
    const listener = () => {
      void handleOpenChat();
    };
    window.addEventListener('aglit:remote-surface-open-chat', listener);
    return () => {
      window.removeEventListener('aglit:remote-surface-open-chat', listener);
    };
  }, [handleOpenChat]);

  const startStream = useCallback(async () => {
    if (!mobileBridgeReady || !mobileAuthReady) {
      return;
    }
    if (!effectiveAuthReady || effectiveRequiresTwoFactor) {
      return;
    }
    if (starting) {
      return;
    }
    if (!desktopStreamViewportLargeEnough) {
      return;
    }
    const startKey =
      typeof window !== 'undefined' && window.location.pathname.trim().length > 0
        ? `${window.location.pathname.trim()}${window.location.search}`
        : [
            canonicalRemoteDeviceSurface ? 'canonical' : 'scoped',
            effectiveDeviceId ?? 'no-device',
            effectiveWorkspaceId ?? 'no-workspace',
            sessionId ?? 'no-session',
            sessionInitializationAgentId ?? 'no-agent',
          ].join(':');
    const existingStart = desktopStreamStartPromises.get(startKey);
    if (existingStart) {
      const existingOutcome = await waitForExistingDesktopStreamStart(existingStart);
      if (existingOutcome === 'completed') {
        return;
      }
      desktopStreamStartPromises.delete(startKey);
    }

    const nextStart = (async (): Promise<void> => {
      const startStartedAt = getDesktopStreamNow();
      let phaseStartedAt = startStartedAt;
      const logStartPhase = (phase: string, extra?: Record<string, unknown>) => {
        const now = getDesktopStreamNow();
        setStartPhase(phase);
        setStartElapsedMs(Math.round(now - startStartedAt));
        console.log(`[RemoteComputerPage] startStream:${phase}`, {
          elapsedMs: Math.round(now - startStartedAt),
          phaseElapsedMs: Math.round(now - phaseStartedAt),
          sessionId,
          canonicalRemoteDeviceSurface,
          effectiveWorkspaceId,
          effectiveDeviceId,
          explicitAgentId,
          liveStreamStateAgentId,
          ...(extra ?? {}),
        });
        phaseStartedAt = now;
      };
      setStarting(true);
      setStartPhase('starting');
      setStartElapsedMs(0);
      setError(null);
      try {
        const attemptStart = async (): Promise<void> => {
          logStartPhase('begin');
          const repaired = isMobileEmbed ? true : await ensureRemoteBrowserSession();
          logStartPhase('preflight:done', {
            repaired,
          });
          if (!repaired) {
            const preflightAuthCheck = await runtimeAPI
              .checkAuth(undefined, effectiveWorkspaceId)
              .catch(() => null);
            logStartPhase('checkAuth-fallback:done', {
              preflightAuthCheck,
            });
            if (preflightAuthCheck?.authenticated) {
              await runtimeAPI.applySecurityBootstrapPayload(preflightAuthCheck, {
                logPrefix: '[RemoteComputerPage]',
              });
            } else {
              throw new Error('Failed to establish remote session.');
            }
          }

          logStartPhase('ensureSession:begin');
          const resolvedSessionId = await ensureSession();
          logStartPhase('ensureSession:done', {
            resolvedSessionId,
          });
          const defaultStreamId = DEFAULT_DESKTOP_STREAM_ID;
          const requestDesktopLiveStream = async (): Promise<{
            success?: boolean;
            streamId?: string;
            status?: string;
            error?: string;
          } | null> => {
            const startAbortController = new AbortController();
            return withDesktopStreamTimeout(
              runtimeAPI.requestEndpoint(RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM, {
                input: {
                  sessionId: resolvedSessionId,
                  displayId: 1,
                  streamTransport: 'webrtc',
                  reason: 'UI: Open remote computer page',
                  ...((explicitAgentId ?? liveStreamStateAgentId)
                    ? { agentId: (explicitAgentId ?? liveStreamStateAgentId)! }
                    : {}),
                },
                query: effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : undefined,
                signal: startAbortController.signal,
              }),
              DESKTOP_STREAM_REQUEST_TIMEOUT_MS,
              'Starting the desktop stream timed out. Please retry.',
              () => {
                startAbortController.abort();
                console.warn('[RemoteComputerPage] startStream:timeout', {
                  elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
                  sessionId: resolvedSessionId,
                  explicitAgentId,
                  liveStreamStateAgentId,
                });
              }
            );
          };

          if (canonicalRemoteDeviceSurface) {
            setError(null);
            setStreamId(defaultStreamId);
            setHydratedStream(current =>
              current?.sessionId === resolvedSessionId && current.streamId === defaultStreamId
                ? current
                : buildPendingDesktopStream(
                    resolvedSessionId,
                    defaultStreamId,
                    liveStreamStateAgentId
                  )
            );
            logStartPhase('optimisticStream:mounted', {
              resolvedSessionId,
              streamId: defaultStreamId,
              mobileEmbed: isMobileEmbed,
            });
            const handleStartedDesktopStream = async (): Promise<void> => {
              const result = await requestDesktopLiveStream();
              if (!result?.success) {
                throw new Error(result?.error || 'Failed to start desktop stream.');
              }
              console.log('[RemoteComputerPage] startStream:background-start-done', {
                elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
                resolvedSessionId,
                streamId:
                  typeof result.streamId === 'string' && result.streamId.trim().length > 0
                    ? result.streamId.trim()
                    : defaultStreamId,
                status: typeof result.status === 'string' ? result.status : null,
              });
              const resultStreamId =
                typeof result.streamId === 'string' && result.streamId.trim().length > 0
                  ? result.streamId.trim()
                  : defaultStreamId;
              setStreamId(resultStreamId);
              await hydrateDesktopStream(resolvedSessionId, liveStreamStateAgentId).catch(error => {
                console.warn(
                  '[RemoteComputerPage] Failed to hydrate desktop stream after background start:',
                  {
                    elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
                    error,
                  }
                );
              });
            };
            logStartPhase('startDesktopLiveStream:begin', {
              resolvedSessionId,
              mobileEmbed: isMobileEmbed,
            });
            void handleStartedDesktopStream().catch(error => {
              console.warn('[RemoteComputerPage] startStream:background-start-failed', {
                elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
                resolvedSessionId,
                error,
              });
              setError(toUserFacingRemoteDesktopError(error, effectiveDeviceId));
            });
            logStartPhase('complete', {
              resolvedSessionId,
              streamId: defaultStreamId,
              optimistic: true,
            });
            return;
          }

          logStartPhase('startDesktopLiveStream:begin', {
            resolvedSessionId,
          });
          const result = await requestDesktopLiveStream();
          if (!result?.success) {
            throw new Error(result?.error || 'Failed to start desktop stream.');
          }
          logStartPhase('startDesktopLiveStream:done', {
            success: result.success,
            streamId: typeof result.streamId === 'string' ? result.streamId : null,
            status:
              typeof (result as { status?: unknown }).status === 'string'
                ? (result as { status: string }).status
                : null,
            error: typeof result.error === 'string' ? result.error : null,
          });
          const nextStreamId =
            typeof result.streamId === 'string' && result.streamId.trim().length > 0
              ? result.streamId.trim()
              : defaultStreamId;
          setStreamId(nextStreamId);
          logStartPhase('hydrateDesktopStream:queued', {
            resolvedSessionId,
            streamId: nextStreamId,
          });
          void hydrateDesktopStream(resolvedSessionId, liveStreamStateAgentId).catch(error => {
            console.warn('[RemoteComputerPage] Failed to hydrate desktop stream after start:', {
              elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
              error,
            });
          });
          logStartPhase('complete', {
            resolvedSessionId,
            streamId: nextStreamId,
          });
        };

        try {
          await attemptStart();
        } catch (initialError) {
          let retryError: unknown = initialError;
          for (const retryDelayMs of [750, 1500]) {
            const retryStatus = getRemoteSurfaceErrorStatus(retryError);
            const retryMessage =
              retryError instanceof Error ? retryError.message : String(retryError);
            if (!isLikelyRemoteTransportFailure(retryMessage, retryStatus)) {
              break;
            }
            console.warn('[RemoteComputerPage] startStream:transport-retry', {
              elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
              status: retryStatus,
              retryDelayMs,
              message: retryMessage,
            });
            await waitForDesktopStreamRetry(retryDelayMs);
            try {
              await attemptStart();
              return;
            } catch (nextError) {
              retryError = nextError;
            }
          }
          const status = getRemoteSurfaceErrorStatus(retryError);
          if (status === 401 || isEncryptedEnvelopeErrorMessage(retryError)) {
            console.warn('[RemoteComputerPage] startStream:auth-retrying-after-401', {
              elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
              status,
              message: retryError instanceof Error ? retryError.message : String(retryError),
            });
            setSessionId(null);
            setHydratedStream(null);
            setStreamId(null);
            const repairedByAuthGate = await refreshAuthGate({
              silent: true,
              forceValidateMobileBootstrap: isMobileEmbed,
            }).catch(() => false);
            if (!repairedByAuthGate) {
              await runtimeAPI
                .checkAuth(sessionId ?? undefined, effectiveWorkspaceId)
                .catch(() => null);
              await ensureRemoteBrowserSession().catch(() => false);
            }
            await attemptStart();
          } else {
            throw retryError;
          }
        }
      } catch (streamError) {
        console.error('[RemoteComputerPage] startStream:error', {
          elapsedMs: Math.round(getDesktopStreamNow() - startStartedAt),
          name: streamError instanceof Error ? streamError.name : null,
          message: streamError instanceof Error ? streamError.message : String(streamError),
          stack: streamError instanceof Error ? streamError.stack : null,
        });
        const streamErrorMessage = toUserFacingRemoteDesktopError(
          streamError,
          effectiveDeviceId ?? routeDeviceId ?? null
        );
        setError(streamErrorMessage);
      } finally {
        setStartPhase(null);
        setStartElapsedMs(null);
        setStarting(false);
      }
    })();

    desktopStreamStartPromises.set(startKey, nextStart);
    try {
      await nextStart;
    } finally {
      desktopStreamStartPromises.delete(startKey);
    }
  }, [
    canonicalRemoteDeviceSurface,
    ensureRemoteBrowserSession,
    effectiveAgentId,
    effectiveAuthReady,
    effectiveDeviceId,
    effectiveRequiresTwoFactor,
    effectiveWorkspaceId,
    explicitAgentId,
    ensureSession,
    refreshAuthGate,
    hydrateDesktopStream,
    liveStreamStateAgentId,
    desktopStreamViewportLargeEnough,
    mobileAuthReady,
    mobileBridgeReady,
    routeAgentId,
    routeSessionId,
    sessionId,
    sessionInitializationAgentId,
    starting,
  ]);

  useEffect(() => {
    if (!effectiveAuthReady || !error || starting) {
      return;
    }
    if (!isEncryptedEnvelopeErrorMessage(error)) {
      return;
    }
    setError(null);
  }, [effectiveAuthReady, error, starting]);

  const resetStreamBootstrapState = useCallback(
    (reason?: string, options?: { recreateSession?: boolean }) => {
      if (reason) {
        setError(reason);
      }
      setHydratedStream(null);
      setStreamId(null);
      if (options?.recreateSession) {
        setSessionId(null);
        if (!canonicalRemoteDeviceSurface) {
          replaceRoute({
            sessionId: null,
            agentId: explicitAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            view: 'computer',
          });
        }
      }
    },
    [canonicalRemoteDeviceSurface, explicitAgentId, replaceRoute, effectiveWorkspaceId]
  );

  useEffect(() => {
    if (!mobileBridgeReady || !mobileAuthReady) {
      return;
    }
    if (!effectiveAuthReady || effectiveRequiresTwoFactor) {
      return;
    }
    if (!desktopStreamViewportLargeEnough || starting || error) {
      return;
    }
    if (hasStaleDesktopBootstrapState) {
      console.warn('[RemoteComputerPage] Resetting stale desktop bootstrap state before start', {
        sessionId,
        streamId,
        activeStreamStatus: activeStream?.status ?? null,
      });
      resetStreamBootstrapState(undefined, { recreateSession: true });
      return;
    }
    if (!streamId) {
      void startStream();
    }
  }, [
    activeStream?.status,
    desktopStreamViewportLargeEnough,
    effectiveAuthReady,
    effectiveRequiresTwoFactor,
    error,
    hasStaleDesktopBootstrapState,
    mobileAuthReady,
    mobileBridgeReady,
    resetStreamBootstrapState,
    sessionId,
    startStream,
    starting,
    streamId,
  ]);

  useEffect(() => {
    if (
      !mobileBridgeReady ||
      !mobileAuthReady ||
      !sessionId ||
      starting ||
      hasResolvedStreamState
    ) {
      return;
    }

    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 15;

    const poll = async () => {
      while (!cancelled && attempts < maxAttempts) {
        attempts += 1;
        await hydrateDesktopStream(sessionId, liveStreamStateAgentId);
        const resolvedStream =
          useLiveStreamStore
            .getState()
            .getSessionStreams(sessionId)
            .find(entry => entry.appId === 'desktop' || entry.streamId === 'display-1') ?? null;
        if (resolvedStream) {
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 1000));
      }

      if (!cancelled) {
        const sessionRecoveryKey = sessionId;
        if (canonicalRemoteDeviceSurface && streamId && !isMobileEmbed) {
          console.warn(
            '[RemoteComputerPage] No hydrated desktop snapshot yet; keeping optimistic WebRTC stream mounted for canonical device surface',
            {
              sessionId,
              streamId,
              mobileEmbed: isMobileEmbed,
              attempts,
            }
          );
          return;
        }
        if (
          canonicalRemoteDeviceSurface &&
          autoRecoveryAttemptedSessionRef.current !== sessionRecoveryKey
        ) {
          autoRecoveryAttemptedSessionRef.current = sessionRecoveryKey;
          console.warn(
            '[RemoteComputerPage] Desktop stream state was not hydrated; recreating remote session automatically',
            {
              sessionId,
              streamId,
              attempts,
            }
          );
          resetStreamBootstrapState(undefined, {
            recreateSession: true,
          });
          return;
        }
        setError(
          currentError =>
            currentError ||
            buildUnavailableDeviceMessage(effectiveDeviceId ?? routeDeviceId ?? null)
        );
      }
    };

    void poll();

    return () => {
      cancelled = true;
    };
  }, [
    effectiveAgentId,
    effectiveDeviceId,
    hasResolvedStreamState,
    hydrateDesktopStream,
    isMobileEmbed,
    canonicalRemoteDeviceSurface,
    liveStreamStateAgentId,
    resetStreamBootstrapState,
    routeDeviceId,
    sessionId,
    mobileBridgeReady,
    mobileAuthReady,
    starting,
    streamId,
    usingPlaceholderStream,
  ]);

  useEffect(() => {
    if (streamId || starting) {
      return;
    }
    autoRecoveryAttemptedSessionRef.current = null;
  }, [starting, streamId]);

  const handleOpenStream = useCallback(
    (targetSessionId: string | null, targetStreamId: string) => {
      const normalizedSessionId = targetSessionId?.trim() || sessionId;
      const normalizedStreamId = targetStreamId.trim();
      if (!normalizedSessionId || !normalizedStreamId) {
        return;
      }
      const selectedStream =
        useLiveStreamStore.getState().streams[normalizedSessionId]?.[normalizedStreamId] ?? null;
      setStreamId(normalizedStreamId);
      if (selectedStream) {
        setHydratedStream({
          ...selectedStream,
          sessionId: selectedStream.sessionId ?? normalizedSessionId,
          agentId: selectedStream.agentId ?? liveStreamStateAgentId ?? '',
        });
      }
    },
    [liveStreamStateAgentId, sessionId]
  );

  useEffect(() => {
    if (
      !activeStream ||
      !sessionId ||
      !mobileBridgeReady ||
      !mobileAuthReady ||
      activeStream.status !== 'running'
    ) {
      return;
    }
    const isDesktopLiveStream =
      activeStream.appId === 'desktop' || activeStream.streamId === 'display-1';
    if (!isDesktopLiveStream) {
      return;
    }

    let cancelled = false;
    const refresh = () => {
      if (cancelled) {
        return;
      }
      void hydrateDesktopStream(sessionId, liveStreamStateAgentId).catch(error => {
        if (!cancelled) {
          console.warn('[RemoteComputerPage] Failed to refresh desktop frame state:', error);
        }
      });
    };
    const intervalId = window.setInterval(refresh, DESKTOP_STREAM_FRAME_REFRESH_INTERVAL_MS);
    refresh();

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    activeStream?.appId,
    activeStream?.status,
    activeStream?.streamId,
    hydrateDesktopStream,
    liveStreamStateAgentId,
    mobileAuthReady,
    mobileBridgeReady,
    sessionId,
  ]);

  const body = useMemo(() => {
    if (!mobileBridgeReady || !mobileAuthReady) {
      return (
        <RemoteSurfaceStatusScreen
          title="Preparing secure remote session..."
          message="Restoring mobile signing keys before the desktop stream starts."
          busy
          showBack={false}
        />
      );
    }

    if (
      isMobileEmbed &&
      (effectiveRequiresTwoFactor ||
        effectiveRequiresEmail ||
        (!effectiveAuthReady && effectiveAuthStatus === 'error'))
    ) {
      const statusMessage =
        effectiveAuthStatus === 'error'
          ? effectiveAuthError || 'Unable to verify remote access.'
          : 'Restoring mobile signing keys before the desktop stream starts.';
      return (
        <RemoteSurfaceStatusScreen
          title={
            effectiveAuthStatus === 'error'
              ? 'Remote access unavailable'
              : 'Verifying secure remote session...'
          }
          message={statusMessage}
          busy={effectiveAuthStatus !== 'error'}
          actionLabel={effectiveAuthStatus === 'error' ? 'Retry' : undefined}
          onAction={
            effectiveAuthStatus === 'error'
              ? () => {
                  void refreshAuthGate({
                    silent: true,
                    forceValidateMobileBootstrap: isMobileEmbed,
                  });
                }
              : undefined
          }
          showBack={false}
        />
      );
    }

    if (!desktopStreamViewportLargeEnough) {
      return (
        <RemoteSurfaceStatusScreen
          title="Desktop stream paused"
          message="Expand the window or rotate your device before starting the desktop stream."
          busy={false}
          showBack={false}
        />
      );
    }

    if (!isMobileEmbed && effectiveRequiresTwoFactor) {
      return <RemoteTwoFactorPage onComplete={handleTwoFactorComplete} />;
    }

    if (!isMobileEmbed && effectiveRequiresEmail) {
      return (
        <CompanyEmailLoginDialog
          isOpen
          onSuccess={() => {
            void refreshAuthGate();
          }}
        />
      );
    }

    if (!isMobileEmbed && !effectiveAuthReady) {
      const statusMessage =
        effectiveAuthStatus === 'error'
          ? effectiveAuthError || 'Unable to verify remote access.'
          : 'Checking secure remote access...';
      return (
        <RemoteSurfaceStatusScreen
          title={
            effectiveAuthStatus === 'error'
              ? 'Remote access unavailable'
              : 'Checking secure remote access...'
          }
          message={statusMessage}
          busy={effectiveAuthStatus === 'checking'}
          actionLabel={effectiveAuthStatus === 'checking' ? 'Checking...' : 'Retry'}
          onAction={() => void refreshAuthGate()}
        />
      );
    }

    if (activeStream) {
      const streamPane = (
        <WebRTCLiveStreamWindow
          event={activeStream}
          variant="full"
          showControls
          onBack={shouldUseSurfaceFrame ? undefined : handleRemoteSurfaceBackNavigation}
          forceWindowChrome={isMobileEmbed ? false : undefined}
          transparentHeader={isMobileEmbed}
          showFooter={false}
          deviceId={effectiveDeviceId}
          workspaceId={effectiveWorkspaceId}
          allowFrameFallback={activeStreamHasFrames}
          suppressInternalLandscapeRotation={shouldUseSurfaceFrame}
          suppressStatusOverlay={shouldUseSurfaceFrame}
          allowOpenChatButton
          onOpenChat={handleToggleChat}
          borderless={isMobileEmbed}
          className="h-full w-full rounded-none border-0 bg-transparent shadow-none"
          onOpenStream={handleOpenStream}
        />
      );

      const chatAgentId = explicitAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID;
      const showChatPane = chatPaneOpen && Boolean(chatPaneSessionId);
      return (
        <div className="flex h-full min-h-0 w-full overflow-hidden bg-slate-950">
          <section className="min-w-0 flex-1 overflow-hidden">{streamPane}</section>
          {showChatPane && chatPaneSessionId ? (
            <aside className="flex h-full min-h-0 w-[min(420px,38vw)] min-w-[340px] flex-none overflow-hidden border-l border-slate-800/70 bg-slate-950">
              <ChatDialog
                isOpen={true}
                onClose={() => setChatPaneOpen(false)}
                agentId={chatAgentId}
                sessionId={chatPaneSessionId}
                workspaceId={effectiveWorkspaceId}
                deviceId={effectiveDeviceId}
                publicStreamSessionId={sessionId}
                initialActiveStreamId={activeStream.streamId}
                streamPreferencesOverride={{
                  browser: false,
                  app: false,
                  desktop: false,
                  terminal: false,
                }}
                onSessionIdChange={handleChatPaneSessionIdChange}
                allowPublicStreamChatButton={false}
                suppressPublicStreamPane
                publicChatPaneOpen={true}
                allowSessionActions={true}
                useOverlayChrome={false}
                useCardChrome={false}
                containerClassName="flex h-full min-h-0 flex-1 bg-transparent"
                layout="public"
                allowAgentNavigation={false}
                headerVariant="publicChat"
                suppressHeaderBorder={isMobileEmbed}
                onBack={() => setChatPaneOpen(false)}
                sessionContext={REMOTE_DESKTOP_SESSION_CONTEXT}
                sessionApiConfig={{
                  buildInitSessionPath: targetAgentId => (targetAgentId ? '/chats/init' : null),
                  buildStopChatPath: targetSessionId =>
                    `/chats/${encodeURIComponent(targetSessionId)}/stop`,
                }}
                voiceInputModeOverride="voice"
                allowAppCapture={true}
              />
            </aside>
          ) : null}
        </div>
      );
    }

    return (
      <RemoteSurfaceStatusScreen
        title={error ? 'Interactive desktop unavailable' : 'Connecting to interactive desktop...'}
        message={error || ''}
        busy={starting}
        actionLabel={starting ? null : 'Retry'}
        onAction={() => void startStream()}
        showBack={false}
      />
    );
  }, [
    activeStream,
    activeStreamHasFrames,
    chatPaneOpen,
    chatPaneSessionId,
    desktopStreamViewportLargeEnough,
    error,
    effectiveDeviceId,
    effectiveAuthError,
    effectiveAuthReady,
    effectiveAuthStatus,
    effectiveRequiresEmail,
    effectiveRequiresTwoFactor,
    effectiveWorkspaceId,
    explicitAgentId,
    handleChatPaneSessionIdChange,
    handleToggleChat,
    handleTwoFactorComplete,
    handleOpenStream,
    isMobileEmbed,
    mobileAuthReady,
    mobileBridgeReady,
    refreshAuthGate,
    sessionId,
    sessionInitializationAgentId,
    shouldUseSurfaceFrame,
    startStream,
    starting,
  ]);

  if (shouldUseSurfaceFrame) {
    return (
      <RemoteMobileSurfaceFrame rotateOnSmallScreen={false} showBack>
        {body}
      </RemoteMobileSurfaceFrame>
    );
  }

  return <div className="absolute inset-0 overflow-hidden bg-slate-950">{body}</div>;
}
