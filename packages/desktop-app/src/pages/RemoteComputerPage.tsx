import { useCallback, useEffect, useMemo, useState } from 'react';

import { RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';
import type { LiveStream } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import { apiClient } from '../api/api-client';
import { runtimeAPI } from '../api/runtime-api';
import { snapshotToLiveStreamEvent } from '../components/chat/dialog/chatDialogStateLiveStreams';
import { WebRTCLiveStreamWindow } from '../components/chat/live-stream/WebRTCLiveStreamWindow';
import {
  REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
  getRemoteDeviceId,
  resolveRemoteRuntimeApiBaseUrl,
  setRemoteSessionId,
  setRemoteSessionToken,
} from '../config/api';
import { applyRemoteRuntimeWindowState, getRemoteRuntime } from '../config/remote-runtime';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { buildRemoteWorkspaceAuthQuery } from '../utils/remoteWorkspaceAuthParams';
import { setServerEncryptionPublicKey } from '../utils/requestEncryption';

const parseWorkspaceIdFromScopedAgentId = (agentId: string | null | undefined): string | null => {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  if (!trimmed.startsWith('ws_')) {
    return null;
  }
  const separatorIndex = trimmed.indexOf('-');
  if (separatorIndex <= 3) {
    return null;
  }
  return trimmed.slice(3, separatorIndex).trim() || null;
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
  if (deviceId) {
    return `The selected desktop device, "${deviceId}", is offline or unreachable right now. Open Aglit on that computer or choose another device, then retry.`;
  }
  return 'No desktop device is available right now. Open Aglit on a desktop device and retry.';
};

export function RemoteComputerPage() {
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const [sessionId, setSessionId] = useState<string | null>(routeSessionId);
  const [streamId, setStreamId] = useState<string | null>(null);
  const [hydratedStream, setHydratedStream] = useState<LiveStream | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [routeSessionId, sessionId]);

  const primaryAgentId = activeAccess?.primaryAssistantAgentId?.trim() || null;
  const effectiveAgentId = routeAgentId?.trim() || primaryAgentId;
  const effectiveWorkspaceId =
    activeAccess?.workspaceId?.trim() ||
    routeWorkspaceId?.trim() ||
    parseWorkspaceIdFromScopedAgentId(effectiveAgentId) ||
    getRemoteRuntime().workspaceId ||
    null;
  const effectiveDeviceId = routeDeviceId?.trim() || getRemoteDeviceId() || null;

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: effectiveWorkspaceId,
      apiBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
      pageBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX.replace(/\/api$/, ''),
      authReady: true,
    });
    if (typeof window !== 'undefined' && effectiveWorkspaceId) {
      (window as any).__AGLIT_WORKSPACE_AUTH_READY__ = true;
      (window as any).__AGLIT_ACCESS__ = {
        ...(((window as any).__AGLIT_ACCESS__ as Record<string, unknown> | undefined) ?? {}),
        workspaceId: effectiveWorkspaceId,
      };
    }
  }, [effectiveWorkspaceId]);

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
        effectiveWorkspaceId,
        effectiveDeviceId,
      });
      let rawSnapshots: Record<string, LiveStream> | null = null;

      if (effectiveWorkspaceId && effectiveDeviceId) {
        try {
          const directStateUrl = new URL(
            `/remote-access/api/session-assets/${encodeURIComponent(
              targetSessionId
            )}/live-streams/state.json`,
            window.location.origin
          );
          directStateUrl.searchParams.set('workspaceId', effectiveWorkspaceId);
          directStateUrl.searchParams.set('deviceId', effectiveDeviceId);
          const directStateResponse = await fetch(directStateUrl.toString(), {
            credentials: 'include',
            cache: 'no-store',
          });
          if (directStateResponse.ok) {
            const directState = (await directStateResponse.json()) as Record<string, LiveStream>;
            rawSnapshots = directState && typeof directState === 'object' ? directState : null;
          }
          console.log('[RemoteComputerPage] hydrateDesktopStream:scoped-state-response', {
            targetSessionId,
            targetAgentId: targetAgentId ?? null,
            directStateUrl: directStateUrl.toString(),
            ok: directStateResponse.ok,
            status: directStateResponse.status,
            stateKeys: rawSnapshots ? Object.keys(rawSnapshots) : [],
          });
        } catch (error) {
          console.warn('[RemoteComputerPage] hydrateDesktopStream:scoped-state-failed', {
            targetSessionId,
            targetAgentId: targetAgentId ?? null,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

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
          const directAssetUrl = `/session-assets/${encodeURIComponent(
            targetSessionId
          )}/live-streams/state.json`;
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
    [effectiveDeviceId, effectiveWorkspaceId, streamId]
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
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      userInitiated: true,
    });
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: initResult.sessionId,
      agentId: effectiveAgentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      view: 'computer',
    });
    return initResult.sessionId;
  }, [effectiveAgentId, effectiveWorkspaceId, replaceRoute, sessionId]);

  const primeRemoteWorkspaceAuth = useCallback(async () => {
    if (!effectiveWorkspaceId || !effectiveDeviceId) {
      return;
    }

    const response = await requestRuntimeApi({
      baseUrl: resolveRemoteRuntimeApiBaseUrl(REMOTE_WORKSPACE_RUNTIME_API_PREFIX),
      endpoint: RuntimeApiEndpoint.CHECK_AUTH,
      params: {},
      query: buildRemoteWorkspaceAuthQuery({
        workspaceId: effectiveWorkspaceId,
        deviceId: effectiveDeviceId,
        sessionId: null,
        loginToken: null,
        apiKey: null,
      }),
      context: 'remote',
      credentials: 'include',
    });

    let payload: Record<string, unknown> | null = null;
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = null;
    }

    const sessionToken =
      typeof payload?.sessionToken === 'string' && payload.sessionToken.trim().length > 0
        ? payload.sessionToken.trim()
        : null;
    const payloadSessionId =
      typeof payload?.sessionId === 'string' && payload.sessionId.trim().length > 0
        ? payload.sessionId.trim()
        : null;
    const serverPublicKey =
      typeof payload?.serverEncryptionPublicKey === 'string' &&
      payload.serverEncryptionPublicKey.trim().length > 0
        ? payload.serverEncryptionPublicKey.trim()
        : null;

    if (sessionToken) {
      setRemoteSessionToken(sessionToken);
    }
    if (payloadSessionId) {
      setRemoteSessionId(payloadSessionId);
    }
    if (serverPublicKey) {
      await setServerEncryptionPublicKey(serverPublicKey).catch(() => undefined);
    }
  }, [effectiveDeviceId, effectiveWorkspaceId]);

  const startStream = useCallback(async () => {
    if (starting) {
      return;
    }
    setStarting(true);
    setError(null);
    try {
      console.log('[RemoteComputerPage] startStream:begin', {
        routeSessionId,
        routeAgentId,
        routeWorkspaceId,
        effectiveAgentId,
        effectiveWorkspaceId,
        effectiveDeviceId,
      });
      await primeRemoteWorkspaceAuth().catch(() => undefined);
      const resolvedSessionId = await ensureSession();
      console.log('[RemoteComputerPage] startStream:session-ready', {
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
        path: `/chats/${encodeURIComponent(resolvedSessionId)}/live-streams/desktop/start`,
        body: {
          displayId: 1,
          streamTransport: 'webrtc',
          reason: 'UI: Open remote computer page',
          ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
        },
      });
      if (!result?.success) {
        throw new Error(result?.error || 'Failed to start desktop stream.');
      }
      console.log('[RemoteComputerPage] startStream:api-result', {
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
    effectiveWorkspaceId,
    ensureSession,
    hydrateDesktopStream,
    primeRemoteWorkspaceAuth,
    routeAgentId,
    routeSessionId,
    routeWorkspaceId,
    starting,
  ]);

  useEffect(() => {
    if (!streamId && !starting) {
      void startStream();
    }
  }, [startStream, starting, streamId]);

  useEffect(() => {
    if (!sessionId || starting || (activeStream && !usingPlaceholderStream)) {
      return;
    }

    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 15;

    const poll = async () => {
      while (!cancelled && attempts < maxAttempts) {
        attempts += 1;
        await hydrateDesktopStream(sessionId, effectiveAgentId);
        const storeStreamId =
          streamId ??
          useLiveStreamStore
            .getState()
            .getSessionStreams(sessionId)
            .find(entry => entry.appId === 'desktop' || entry.streamId === 'display-1')?.streamId ??
          null;
        if (storeStreamId) {
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 1000));
      }

      if (!cancelled) {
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
    routeDeviceId,
    sessionId,
    starting,
    streamId,
    usingPlaceholderStream,
  ]);

  const body = useMemo(() => {
    if (activeStream && !(usingPlaceholderStream && error)) {
      return (
        <WebRTCLiveStreamWindow
          event={activeStream}
          variant="full"
          showControls={false}
          borderless
          className="h-full w-full rounded-none border-0 bg-transparent shadow-none"
        />
      );
    }

    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
        <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
          <Loader2 className={`h-8 w-8 text-slate-300 ${starting ? 'animate-spin' : ''}`} />
          <div className="text-sm font-medium">Starting desktop stream...</div>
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
  }, [activeStream, error, startStream, starting, usingPlaceholderStream]);

  return <div className="absolute inset-0 overflow-hidden bg-slate-950">{body}</div>;
}
