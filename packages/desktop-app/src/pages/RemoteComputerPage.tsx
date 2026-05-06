import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import { apiClient } from '../api/api-client';
import { runtimeAPI } from '../api/runtime-api';
import { snapshotToLiveStreamEvent } from '../components/chat/dialog/chatDialogStateLiveStreams';
import { WebRTCLiveStreamWindow } from '../components/chat/live-stream/WebRTCLiveStreamWindow';
import {
  REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
  getRemoteDeviceId,
  getRemoteUserAuthHeaders,
} from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { detectMobileEmbed, handleMobileBackNavigation } from '../utils/mobileEmbed';

const REMOTE_DEVICE_FALLBACK_AGENT_ID = 'root-agent';
const isCanonicalRemoteDeviceSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  return /^\/devices\/[^/]+\/(computer|terminal)\/?$/.test(pathname);
};

const hasMobileRemoteAuthMaterial = (): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const win = window as any;
  const injectedEncryptionKeys = win.__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  const hasInjectedAesKey =
    injectedEncryptionKeys &&
    typeof injectedEncryptionKeys === 'object' &&
    typeof injectedEncryptionKeys.aesKeyBase64 === 'string' &&
    injectedEncryptionKeys.aesKeyBase64.trim().length > 0;

  return (
    typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function' &&
    hasInjectedAesKey &&
    win.__AGLIT_MOBILE_BRIDGE_READY__ === true
  );
};

const buildPlaceholderDesktopStream = (
  sessionId: string,
  streamId: string,
  agentId: string | null | undefined
): LiveStream => {
  const timestamp = Date.now();
  return {
    streamId,
    appId: 'desktop',
    appName: 'Desktop',
    appIcon: null,
    windowId: '1',
    windowName: 'Desktop',
    timestamp,
    sessionId,
    agentId: agentId?.trim() || 'root-agent',
    createdAt: timestamp,
    updatedAt: timestamp,
    status: 'running',
    frames: [],
    annotations: [],
  };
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
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? null : routeSessionId
  );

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
      apiBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
      pageBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX.replace(/\/api$/, ''),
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
          const directAssetUrl = normalizedTargetAgentId
            ? `/session-assets/${encodeURIComponent(normalizedTargetAgentId)}/${encodeURIComponent(
                targetSessionId
              )}/live-streams/state.json`
            : `/session-assets/${encodeURIComponent(targetSessionId)}/live-streams/state.json`;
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
      setHydratedStream(
        buildPlaceholderDesktopStream(resolvedSessionId, nextStreamId, effectiveAgentId)
      );
      await hydrateDesktopStream(resolvedSessionId, effectiveAgentId);
    } catch (streamError) {
      console.error('[RemoteComputerPage] startStream:error', streamError);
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
    if (!streamId && !starting) {
      void startStream();
    }
  }, [mobileAuthReady, mobileBridgeReady, startStream, starting, streamId]);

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
        <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
          <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-slate-300" />
            <div className="text-sm font-medium">Preparing secure remote session...</div>
            <div className="text-xs text-slate-400">
              Restoring mobile signing keys before the desktop stream starts.
            </div>
          </div>
        </div>
      );
    }

    if (activeStream && !usingPlaceholderStream) {
      return (
        <WebRTCLiveStreamWindow
          event={activeStream}
          variant="full"
          showControls
          onBack={isMobileEmbed ? handleMobileBackNavigation : undefined}
          forceWindowChrome={isMobileEmbed}
          transparentHeader={isMobileEmbed}
          showFooter={false}
          className="h-full w-full rounded-none border-0 bg-transparent shadow-none"
        />
      );
    }

    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
        <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
          <Loader2 className={`h-8 w-8 text-slate-300 ${starting ? 'animate-spin' : ''}`} />
          <div className="text-sm font-medium">
            {usingPlaceholderStream
              ? 'Reconnecting desktop stream...'
              : 'Starting desktop stream...'}
          </div>
          <div className="text-xs text-slate-400">
            {error || 'This can take a moment while the host captures the screen.'}
          </div>
          <button
            type="button"
            onClick={() => void startStream()}
            disabled={starting}
            className="mt-1 rounded-full border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-800 disabled:opacity-60"
          >
            {starting ? 'Starting...' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }, [
    activeStream,
    error,
    isMobileEmbed,
    mobileAuthReady,
    mobileBridgeReady,
    startStream,
    starting,
  ]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-slate-950">
      {body}
      {typeof import.meta !== 'undefined' && import.meta.env?.DEV ? (
        <div className="pointer-events-none absolute left-3 top-3 z-[9999] rounded bg-rose-500/90 px-2 py-1 text-[10px] font-semibold text-white">
          RemoteComputerPage mounted
        </div>
      ) : null}
    </div>
  );
}
