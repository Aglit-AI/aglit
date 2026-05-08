import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { apiClient } from '../api/api-client';
import { runtimeAPI } from '../api/runtime-api';
import { snapshotToLiveStreamEvent } from '../components/chat/dialog/chatDialogStateLiveStreams';
import { WebRTCLiveStreamWindow } from '../components/chat/live-stream/WebRTCLiveStreamWindow';
import { RemoteSurfaceStatusScreen } from '../components/remote/RemoteSurfaceStatusScreen';
import { REMOTE_API_PREFIX, getRemoteDeviceId, getRemoteUserAuthHeaders } from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useRemoteSurfaceAuthGate } from '../hooks/useRemoteSurfaceAuthGate';
import { RemoteTwoFactorPage } from '../pages/RemoteTwoFactorPage';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import {
  detectMobileEmbed,
  handleRemoteSurfaceBackNavigation,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';

const REMOTE_DEVICE_FALLBACK_AGENT_ID = 'root-agent';
const isCanonicalRemoteDeviceSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  return /^\/devices\/[^/]+\/(computer|terminal)\/?$/.test(pathname);
};

const buildUnavailableDeviceMessage = (deviceId: string | null): string => {
  void deviceId;
  return 'No desktop device is available right now. Open Aglit on a desktop device and retry.';
};

export function RemoteComputerPage() {
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const [streamId, setStreamId] = useState<string | null>(null);
  const [hydratedStream, setHydratedStream] = useState<LiveStream | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoRecoveryAttemptedSessionRef = useRef<string | null>(null);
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
  const canonicalRemoteDeviceSurface = isCanonicalRemoteDeviceSurface();
  const remoteSurfaceReady = mobileBridgeReady && mobileAuthReady;
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? null : routeSessionId
  );
  const {
    status: authStatus,
    error: authError,
    isReady: authReady,
    requiresTwoFactor,
    refresh: refreshAuthGate,
    handleTwoFactorComplete,
  } = useRemoteSurfaceAuthGate(remoteSurfaceReady);
  const effectiveAuthStatus = authStatus;
  const effectiveAuthError = authError;
  const effectiveAuthReady = authReady;
  const effectiveRequiresTwoFactor = requiresTwoFactor;

  useEffect(() => {
    if (canonicalRemoteDeviceSurface) {
      return;
    }
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [canonicalRemoteDeviceSurface, routeSessionId, sessionId]);

  const effectiveAgentId = canonicalRemoteDeviceSurface
    ? REMOTE_DEVICE_FALLBACK_AGENT_ID
    : routeAgentId?.trim() ||
      activeAccess?.primaryAssistantAgentId?.trim() ||
      REMOTE_DEVICE_FALLBACK_AGENT_ID;
  const effectiveDeviceId = routeDeviceId?.trim() || getRemoteDeviceId() || null;
  const explicitAgentId =
    effectiveAgentId && effectiveAgentId !== REMOTE_DEVICE_FALLBACK_AGENT_ID
      ? effectiveAgentId
      : null;

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: routeWorkspaceId ?? null,
      apiBasePath: REMOTE_API_PREFIX,
      pageBasePath: REMOTE_API_PREFIX.replace(/\/api$/, ''),
      authReady: true,
    });
  }, [routeWorkspaceId]);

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

  const activeStream = storeStream ?? hydratedStream;
  const usingPlaceholderStream = Boolean(
    !storeStream &&
    hydratedStream &&
    hydratedStream.appId === 'desktop' &&
    (hydratedStream.frames?.length ?? 0) === 0 &&
    hydratedStream.streamId === streamId
  );

  const hydrateDesktopStream = useCallback(
    async (targetSessionId: string, targetAgentId: string | null | undefined) => {
      console.log('[RemoteComputerPage] hydrateDesktopStream:start', {
        targetSessionId,
        targetAgentId: targetAgentId ?? null,
        streamId,
        effectiveDeviceId,
      });
      let rawSnapshots: Record<string, LiveStream> | null = null;

      if (!rawSnapshots || Object.keys(rawSnapshots).length === 0) {
        const response = await runtimeAPI.getLiveStreamSnapshots(
          targetSessionId,
          targetAgentId ?? undefined,
          {
            tail: 20,
            includeSnapshots: true,
          }
        );

        rawSnapshots = response?.snapshots ?? null;
        console.log('[RemoteComputerPage] hydrateDesktopStream:snapshots-response', {
          targetSessionId,
          targetAgentId: targetAgentId ?? null,
          snapshotKeys: rawSnapshots ? Object.keys(rawSnapshots) : [],
        });
      }

      if (!rawSnapshots || Object.keys(rawSnapshots).length === 0) {
        const state = await runtimeAPI.getLiveStreamState(
          targetSessionId,
          targetAgentId ?? undefined
        );
        rawSnapshots =
          state && typeof state === 'object'
            ? 'snapshots' in state && state.snapshots && typeof state.snapshots === 'object'
              ? (state.snapshots as Record<string, LiveStream>)
              : (state as Record<string, LiveStream>)
            : null;
        console.log('[RemoteComputerPage] hydrateDesktopStream:state-response', {
          targetSessionId,
          targetAgentId: targetAgentId ?? null,
          stateKeys: rawSnapshots ? Object.keys(rawSnapshots) : [],
        });
      }

      if (!rawSnapshots || Object.keys(rawSnapshots).length === 0) {
        try {
          const normalizedTargetAgentId = targetAgentId?.trim() || null;
          const directAssetUrl = new URL(
            normalizedTargetAgentId
              ? `/session-assets/${encodeURIComponent(normalizedTargetAgentId)}/${encodeURIComponent(
                  targetSessionId
                )}/live-streams/state.json`
              : `/session-assets/${encodeURIComponent(targetSessionId)}/live-streams/state.json`,
            window.location.origin
          );
          if (routeWorkspaceId && !directAssetUrl.searchParams.has('workspaceId')) {
            directAssetUrl.searchParams.set('workspaceId', routeWorkspaceId);
          }
          if (effectiveDeviceId && !directAssetUrl.searchParams.has('deviceId')) {
            directAssetUrl.searchParams.set('deviceId', effectiveDeviceId);
          }
          const directResponse = await fetch(directAssetUrl, {
            credentials: 'include',
            cache: 'no-store',
          });
          if (directResponse.ok) {
            const directState = (await directResponse.json()) as Record<string, LiveStream>;
            rawSnapshots = directState && typeof directState === 'object' ? directState : null;
          }
          console.log('[RemoteComputerPage] hydrateDesktopStream:direct-asset-response', {
            targetSessionId,
            targetAgentId: targetAgentId ?? null,
            directAssetUrl,
            ok: directResponse.ok,
            status: directResponse.status,
            stateKeys: rawSnapshots ? Object.keys(rawSnapshots) : [],
          });
        } catch (error) {
          console.warn('[RemoteComputerPage] hydrateDesktopStream:direct-asset-failed', {
            targetSessionId,
            targetAgentId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const snapshots = rawSnapshots
        ? Object.values(rawSnapshots)
            .map(snapshot =>
              snapshotToLiveStreamEvent(
                snapshot as LiveStream,
                targetSessionId,
                targetAgentId ?? 'root-agent'
              )
            )
            .filter((entry): entry is LiveStream => Boolean(entry))
        : [];

      console.log('[RemoteComputerPage] hydrateDesktopStream:normalized', {
        targetSessionId,
        targetAgentId: targetAgentId ?? null,
        normalizedCount: snapshots.length,
        normalizedStreamIds: snapshots.map(entry => entry.streamId),
      });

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
          console.log('[RemoteComputerPage] hydrateDesktopStream:selected-stream', {
            targetSessionId,
            targetAgentId: targetAgentId ?? null,
            selectedStreamId: preferredDesktopStream.streamId,
            status: preferredDesktopStream.status,
            frameCount: preferredDesktopStream.frames?.length ?? 0,
          });
        }
      }
    },
    [effectiveDeviceId, streamId]
  );

  const ensureSession = useCallback(async (): Promise<string> => {
    if (sessionId) {
      return sessionId;
    }
    if (!effectiveAgentId) {
      throw new Error('No primary assistant is available for this device.');
    }
    const initResult = await runtimeAPI.initSession({
      agentId: effectiveAgentId,
      ...(routeWorkspaceId ? { workspaceId: routeWorkspaceId } : {}),
      userInitiated: true,
    });
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: canonicalRemoteDeviceSurface ? null : initResult.sessionId,
      agentId: explicitAgentId,
      ...(routeWorkspaceId ? { workspaceId: routeWorkspaceId } : {}),
      view: 'computer',
    });
    return initResult.sessionId;
  }, [
    canonicalRemoteDeviceSurface,
    effectiveAgentId,
    explicitAgentId,
    replaceRoute,
    routeWorkspaceId,
    sessionId,
  ]);

  const startStream = useCallback(async () => {
    if (starting) {
      return;
    }
    setStarting(true);
    setError(null);
    try {
      console.error('[RemoteComputerPage] startStream:begin', {
        routeSessionId,
        routeAgentId,
        effectiveAgentId,
        effectiveDeviceId,
        remoteRuntime:
          typeof window !== 'undefined' ? ((window as any).__REMOTE_RUNTIME__ ?? null) : null,
        localDesktopDirect:
          typeof window !== 'undefined'
            ? (window as any).__AGLIT_LOCAL_DESKTOP_DIRECT__ === true
            : null,
        apiBaseUrl:
          typeof window !== 'undefined' ? ((window as any).__API_BASE_URL__ ?? null) : null,
        locationPathname: typeof window !== 'undefined' ? window.location.pathname : null,
        locationSearch: typeof window !== 'undefined' ? window.location.search : null,
        remoteAuthHeaderKeys: Object.keys(getRemoteUserAuthHeaders()),
        hasRemoteUserEmailHeader:
          typeof getRemoteUserAuthHeaders()['X-Aglit-User-Email'] === 'string' &&
          getRemoteUserAuthHeaders()['X-Aglit-User-Email'].length > 0,
        hasAuthorizationHeader:
          typeof getRemoteUserAuthHeaders().Authorization === 'string' &&
          getRemoteUserAuthHeaders().Authorization.length > 0,
      });
      const resolvedSessionId = await ensureSession();
      console.error('[RemoteComputerPage] startStream:session-ready', {
        resolvedSessionId,
        effectiveAgentId,
      });
      await runtimeAPI.checkAuth(resolvedSessionId).catch(() => undefined);
      const result = await apiClient.call<{
        success?: boolean;
        error?: string;
        streamId?: string;
      }>({
        method: 'POST',
        path: `/chats/${encodeURIComponent(resolvedSessionId)}/live-streams/desktop/start${
          explicitAgentId ? `?agentId=${encodeURIComponent(explicitAgentId)}` : ''
        }`,
        body: {
          displayId: 1,
          streamTransport: 'webrtc',
          reason: 'UI: Open remote computer page',
          ...(explicitAgentId ? { agentId: explicitAgentId } : {}),
        },
      });
      if (!result?.success) {
        throw new Error(result?.error || 'Failed to start desktop stream.');
      }
      console.error('[RemoteComputerPage] startStream:api-result', {
        resolvedSessionId,
        effectiveAgentId,
        result,
      });
      const nextStreamId =
        typeof result.streamId === 'string' && result.streamId.trim().length > 0
          ? result.streamId.trim()
          : 'display-1';
      setStreamId(nextStreamId);
      await hydrateDesktopStream(resolvedSessionId, effectiveAgentId);
    } catch (streamError) {
      console.error('[RemoteComputerPage] startStream:error', {
        name: streamError instanceof Error ? streamError.name : null,
        message: streamError instanceof Error ? streamError.message : String(streamError),
        stack: streamError instanceof Error ? streamError.stack : null,
      });
      setError(streamError instanceof Error ? streamError.message : String(streamError));
    } finally {
      setStarting(false);
    }
  }, [
    effectiveAgentId,
    effectiveDeviceId,
    explicitAgentId,
    ensureSession,
    hydrateDesktopStream,
    routeAgentId,
    routeSessionId,
    starting,
  ]);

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
            ...(routeWorkspaceId ? { workspaceId: routeWorkspaceId } : {}),
            view: 'computer',
          });
        }
      }
    },
    [canonicalRemoteDeviceSurface, explicitAgentId, replaceRoute, routeWorkspaceId]
  );

  useEffect(() => {
    if (!mobileBridgeReady || !mobileAuthReady) {
      return;
    }
    if (!streamId && !starting && !error) {
      void startStream();
    }
  }, [error, mobileAuthReady, mobileBridgeReady, startStream, starting, streamId]);

  useEffect(() => {
    if (
      !mobileBridgeReady ||
      !mobileAuthReady ||
      !sessionId ||
      starting ||
      (activeStream && !usingPlaceholderStream)
    ) {
      return;
    }

    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 15;

    const poll = async () => {
      while (!cancelled && attempts < maxAttempts) {
        attempts += 1;
        await hydrateDesktopStream(sessionId, effectiveAgentId);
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
        if (
          canonicalRemoteDeviceSurface &&
          autoRecoveryAttemptedSessionRef.current !== sessionRecoveryKey
        ) {
          autoRecoveryAttemptedSessionRef.current = sessionRecoveryKey;
          resetStreamBootstrapState(
            'Desktop stream state was lost. Recreating the remote session…',
            {
              recreateSession: true,
            }
          );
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
    activeStream,
    effectiveAgentId,
    effectiveDeviceId,
    hydrateDesktopStream,
    canonicalRemoteDeviceSurface,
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

  const body = useMemo(() => {
    if (!mobileBridgeReady || !mobileAuthReady) {
      return (
        <RemoteSurfaceStatusScreen
          title="Preparing secure remote session..."
          message="Restoring mobile signing keys before the desktop stream starts."
          busy
          showBack={isMobileEmbed}
        />
      );
    }

    if (!isMobileEmbed && effectiveRequiresTwoFactor) {
      return <RemoteTwoFactorPage onComplete={handleTwoFactorComplete} />;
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

    if (activeStream && !usingPlaceholderStream) {
      return (
        <WebRTCLiveStreamWindow
          event={activeStream}
          variant="full"
          showControls
          onBack={handleRemoteSurfaceBackNavigation}
          forceWindowChrome={isMobileEmbed}
          transparentHeader={isMobileEmbed}
          showFooter={false}
          className="h-full w-full rounded-none border-0 bg-transparent shadow-none"
        />
      );
    }

    return (
      <RemoteSurfaceStatusScreen
        title={
          usingPlaceholderStream ? 'Reconnecting desktop stream...' : 'Starting desktop stream...'
        }
        message={error || 'This can take a moment while the host captures the screen.'}
        busy={starting}
        actionLabel={starting ? 'Starting...' : 'Retry'}
        onAction={() => void startStream()}
        showBack={isMobileEmbed}
      />
    );
  }, [
    activeStream,
    error,
    effectiveAuthError,
    effectiveAuthReady,
    effectiveAuthStatus,
    effectiveRequiresTwoFactor,
    handleTwoFactorComplete,
    mobileAuthReady,
    mobileBridgeReady,
    refreshAuthGate,
    startStream,
    starting,
  ]);

  return <div className="absolute inset-0 overflow-hidden bg-slate-950">{body}</div>;
}
