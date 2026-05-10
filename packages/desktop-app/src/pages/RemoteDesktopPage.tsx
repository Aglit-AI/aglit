import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';
import type { LiveStream } from '@aglit-ai/types';

import { apiClient } from '../api/api-client';
import { runtimeAPI, type InitSessionParams } from '../api/runtime-api';
import { snapshotToLiveStreamEvent } from '../components/chat/dialog/chatDialogStateLiveStreams';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { WebRTCLiveStreamWindow } from '../components/chat/live-stream/WebRTCLiveStreamWindow';
import { RemoteSurfaceStatusScreen } from '../components/remote/RemoteSurfaceStatusScreen';
import {
  REMOTE_API_PREFIX,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteWorkspaceIdFromLocation,
  getRemoteUserAuthHeaders,
} from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useRemoteSurfaceAuthGate } from '../hooks/useRemoteSurfaceAuthGate';
import { RemoteTwoFactorPage } from '../pages/RemoteTwoFactorPage';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import { isCanonicalRemoteDeviceSurfaceLocation } from '../utils/remoteSurfaceScope';
import { buildRemoteWorkspaceAuthQuery } from '../utils/remoteWorkspaceAuthParams';
import {
  detectMobileEmbed,
  handleRemoteSurfaceBackNavigation,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';
import {
  generateEncryptionKeyPair,
  hasEncryptionKey,
  storeEncryptionKeyPair,
} from '../utils/requestEncryption';
import { generateKeyPair, storeKeyPair } from '../utils/requestSigning';

const desktopStreamStartPromises = new Map<string, Promise<void>>();

const buildUnavailableDeviceMessage = (deviceId: string | null): string => {
  void deviceId;
  return 'No desktop device is available right now. Open Aglit on a desktop device and retry.';
};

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
    agentId: agentId?.trim() || 'root-agent',
    createdAt: timestamp,
    updatedAt: timestamp,
    status: 'running',
    frames: [],
    annotations: [],
  };
};

const inferRestoredSigningAlgorithm = (
  publicKeyBase64?: string | null
): 'Ed25519' | 'RSA-SHA256' | undefined => {
  if (!publicKeyBase64) {
    return undefined;
  }
  const trimmed = publicKeyBase64.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('MCowBQYDK2Vw')) {
    return 'Ed25519';
  }
  if (trimmed.startsWith('MIIBIjANBgkq')) {
    return 'RSA-SHA256';
  }
  return undefined;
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

export function RemoteDesktopPage() {
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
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
  const canonicalRemoteDeviceSurface = isCanonicalRemoteDeviceSurfaceLocation();
  const remoteSurfaceReady = mobileBridgeReady && mobileAuthReady;
  const effectiveWorkspaceId =
    routeWorkspaceId?.trim() ||
    getRemoteWorkspaceIdFromLocation() ||
    remoteResolvedContext?.workspaceId?.trim() ||
    null;
  const effectiveDeviceId = routeDeviceId?.trim() || getRemoteDeviceId() || null;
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
  } = useRemoteSurfaceAuthGate(remoteSurfaceReady, {
    workspaceId: effectiveWorkspaceId,
    deviceId: effectiveDeviceId,
  });
  const bypassMobileSurfaceAuthGate = isMobileEmbed && hasMobileRemoteAuthMaterial();
  const effectiveAuthStatus = bypassMobileSurfaceAuthGate ? 'ready' : authStatus;
  const effectiveAuthError = bypassMobileSurfaceAuthGate ? null : authError;
  const effectiveAuthReady = bypassMobileSurfaceAuthGate || authReady;
  const effectiveRequiresTwoFactor = bypassMobileSurfaceAuthGate ? false : requiresTwoFactor;

  useEffect(() => {
    if (canonicalRemoteDeviceSurface) {
      return;
    }
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [canonicalRemoteDeviceSurface, routeSessionId, sessionId]);

  const sessionInitializationAgentId =
    routeSessionInitAgentId?.trim() ||
    routeAgentId?.trim() ||
    remoteResolvedContext?.resolvedAgentId?.trim() ||
    (effectiveWorkspaceId ? null : ROOT_AGENT_ID);
  const requestAgentId = sessionInitializationAgentId;
  const effectiveAgentId = canonicalRemoteDeviceSurface ? null : sessionInitializationAgentId;
  const explicitAgentId = (effectiveAgentId ?? requestAgentId)?.trim() || undefined;
  const liveStreamStateAgentId = canonicalRemoteDeviceSurface ? undefined : effectiveAgentId;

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
      effectiveDeviceId,
      explicitAgentId,
      sessionId,
      streamId,
      starting,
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
    error,
    explicitAgentId,
    hydratedStream,
    routeAgentId,
    routeDeviceId,
    routeSessionId,
    routeWorkspaceId,
    sessionId,
    starting,
    streamId,
  ]);

  const ensureRemoteBrowserSession = useCallback(async (): Promise<boolean> => {
    if (typeof window === 'undefined') {
      return false;
    }

    const clientInstanceId = getRemoteSessionClientId();
    const existingRemoteSessionToken = getRemoteSessionToken();
    const restoredSigningKeys =
      typeof window !== 'undefined' ? (window as any).__AGLIT_RESTORED_SIGNING_KEYS__ : null;
    const restoredEncryptionKeys =
      typeof window !== 'undefined' ? (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ : null;
    const hasMobileSigner =
      typeof window !== 'undefined' &&
      typeof (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ === 'function';
    const restoredSigningAlgorithm =
      restoredSigningKeys?.algorithm === 'RSA-SHA256'
        ? 'RSA-SHA256'
        : restoredSigningKeys?.algorithm === 'Ed25519'
          ? 'Ed25519'
          : inferRestoredSigningAlgorithm(restoredSigningKeys?.publicKeyBase64);
    const usingRestoredSigningKeys =
      hasMobileSigner &&
      typeof restoredSigningKeys?.publicKeyBase64 === 'string' &&
      restoredSigningKeys.publicKeyBase64.trim().length > 0 &&
      !!restoredSigningAlgorithm;

    let signingKeyPair:
      | {
          privateKey: CryptoKey;
          publicKeyBase64: string;
          algorithm: 'Ed25519' | 'RSA-SHA256';
        }
      | undefined;
    if (!usingRestoredSigningKeys) {
      try {
        signingKeyPair = await generateKeyPair();
      } catch (error) {
        console.warn('[RemoteComputerPage] Failed to generate signing keypair:', error);
      }
    }

    const usingRestoredEncryptionKeys =
      typeof restoredEncryptionKeys?.publicKeyBase64 === 'string' &&
      restoredEncryptionKeys.publicKeyBase64.trim().length > 0 &&
      typeof restoredEncryptionKeys?.privateKeyBase64 === 'string' &&
      restoredEncryptionKeys.privateKeyBase64.trim().length > 0;
    const encryptionKeyPair = usingRestoredEncryptionKeys
      ? null
      : await generateEncryptionKeyPair();
    const headers: Record<string, string> = {
      'X-Requested-With': 'XMLHttpRequest',
      ...getRemoteUserAuthHeaders(),
    };
    if (clientInstanceId) {
      headers['X-Aglit-Client-Instance'] = clientInstanceId;
    }
    if (effectiveDeviceId) {
      headers['X-Aglit-Device-Label'] = `remote-device:${effectiveDeviceId}`;
    }
    if (existingRemoteSessionToken) {
      headers['X-Aglit-Remote-Session'] = existingRemoteSessionToken;
    }

    const authCheckResponse = await requestRuntimeApi({
      baseUrl: window.location.origin,
      endpoint: RuntimeApiEndpoint.CHECK_AUTH,
      params: {},
      query: buildRemoteWorkspaceAuthQuery({
        workspaceId: effectiveWorkspaceId ?? undefined,
        deviceId: effectiveDeviceId ?? undefined,
      }),
      context: 'remote',
      headers,
      credentials: 'include',
    });

    let authCheckPayload: any = null;
    try {
      authCheckPayload = await authCheckResponse.json();
    } catch {
      authCheckPayload = null;
    }

    if (authCheckResponse.ok && authCheckPayload?.authenticated === true) {
      const bootstrapResult = await applyRemoteSessionBootstrapPayload(authCheckPayload, {
        logPrefix: '[RemoteComputerPage]',
      });
      const encryptionReady = await hasEncryptionKey();
      if (bootstrapResult.sessionId && bootstrapResult.sessionToken && encryptionReady) {
        return true;
      }
    }

    const response = await requestRuntimeApi({
      baseUrl: window.location.origin,
      endpoint: RuntimeApiEndpoint.AUTHENTICATE,
      params: {},
      query: buildRemoteWorkspaceAuthQuery({
        workspaceId: effectiveWorkspaceId ?? undefined,
        deviceId: effectiveDeviceId ?? undefined,
      }),
      context: 'remote',
      headers,
      body: {
        clientInstanceId,
        signingPublicKey: usingRestoredSigningKeys
          ? restoredSigningKeys.publicKeyBase64
          : signingKeyPair?.publicKeyBase64,
        signingKeyAlgorithm: usingRestoredSigningKeys
          ? restoredSigningAlgorithm
          : signingKeyPair?.algorithm,
        encryptionPublicKey: usingRestoredEncryptionKeys
          ? restoredEncryptionKeys.publicKeyBase64
          : encryptionKeyPair?.publicKeyBase64,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        ...(effectiveDeviceId ? { deviceId: effectiveDeviceId } : {}),
      },
      credentials: 'include',
    });

    let payload: any = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok || payload?.authenticated !== true) {
      console.warn('[RemoteComputerPage] Browser-side auth bootstrap failed', {
        status: response.status,
        payload,
      });
      return false;
    }

    const bootstrapResult = await applyRemoteSessionBootstrapPayload(payload, {
      logPrefix: '[RemoteComputerPage]',
    });
    const authenticatedEmail =
      typeof payload?.authenticatedEmail === 'string' ? payload.authenticatedEmail.trim() : '';
    if (signingKeyPair && authenticatedEmail) {
      await storeKeyPair(
        authenticatedEmail,
        signingKeyPair.privateKey,
        signingKeyPair.publicKeyBase64,
        signingKeyPair.algorithm
      ).catch(error =>
        console.warn('[RemoteComputerPage] Failed to store signing keypair:', error)
      );
    }
    if (
      encryptionKeyPair &&
      authenticatedEmail &&
      bootstrapResult.serverEncryptionPublicKey
    ) {
      await storeEncryptionKeyPair(
        authenticatedEmail,
        encryptionKeyPair.privateKey,
        encryptionKeyPair.publicKeyBase64,
        {
          serverPublicKeyBase64: bootstrapResult.serverEncryptionPublicKey,
        }
      ).catch(error =>
        console.warn('[RemoteComputerPage] Failed to store encryption keypair:', error)
      );
    }

    return Boolean(bootstrapResult.sessionId && bootstrapResult.sessionToken);
  }, [effectiveDeviceId, effectiveWorkspaceId]);

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: effectiveWorkspaceId,
      apiBasePath: REMOTE_API_PREFIX,
      pageBasePath: REMOTE_API_PREFIX.replace(/\/api$/, ''),
      authReady: true,
    });
  }, [effectiveWorkspaceId]);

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
  const activeStream = storeStream ?? hydratedStream ?? optimisticStream;
  const hasResolvedStreamState = Boolean(storeStream || hydratedStream);
  const usingPlaceholderStream = Boolean(!hasResolvedStreamState && optimisticStream);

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
          canonicalRemoteDeviceSurface ? undefined : (targetAgentId ?? undefined),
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
          canonicalRemoteDeviceSurface ? undefined : (targetAgentId ?? undefined)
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
          if (
            !canonicalRemoteDeviceSurface &&
            routeWorkspaceId &&
            !directAssetUrl.searchParams.has('workspaceId')
          ) {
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
    [canonicalRemoteDeviceSurface, effectiveDeviceId, routeWorkspaceId, streamId]
  );

  const ensureSession = useCallback(async (): Promise<string> => {
    if (sessionId) {
      return sessionId;
    }
    if (!sessionInitializationAgentId && !effectiveWorkspaceId) {
      throw new Error('No primary assistant is available for this device.');
    }
    const initParams: InitSessionParams = canonicalRemoteDeviceSurface
      ? sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            userInitiated: true,
          }
        : {
            useDefaultAgent: true,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            userInitiated: true,
          }
      : sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            userInitiated: true,
          }
        : {
            workspaceId: effectiveWorkspaceId as string,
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

  const startStream = useCallback(async () => {
    if (!mobileBridgeReady || !mobileAuthReady) {
      return;
    }
    if (!bypassMobileSurfaceAuthGate && (!effectiveAuthReady || effectiveRequiresTwoFactor)) {
      return;
    }
    if (starting) {
      return;
    }
    const startKey =
      typeof window !== 'undefined' && window.location.pathname.trim().length > 0
        ? window.location.pathname.trim()
        : [
            canonicalRemoteDeviceSurface ? 'canonical' : 'scoped',
            effectiveDeviceId ?? 'no-device',
            effectiveWorkspaceId ?? 'no-workspace',
            sessionId ?? 'no-session',
            sessionInitializationAgentId ?? 'no-agent',
          ].join(':');
    const existingStart = desktopStreamStartPromises.get(startKey);
    if (existingStart) {
      await existingStart;
      return;
    }

    const nextStart = (async (): Promise<void> => {
      setStarting(true);
      setError(null);
      try {
        const attemptStart = async (): Promise<void> => {
        const shouldSkipRemoteBrowserSessionPreflight =
          bypassMobileSurfaceAuthGate &&
          Boolean(getRemoteSessionToken()) &&
          hasMobileRemoteAuthMaterial();

        const repaired = shouldSkipRemoteBrowserSessionPreflight
          ? true
          : await ensureRemoteBrowserSession();
        if (!repaired) {
          const preflightAuthCheck = await runtimeAPI.checkAuth(undefined).catch(() => null);
          if (preflightAuthCheck?.authenticated) {
            await applyRemoteSessionBootstrapPayload(preflightAuthCheck, {
              logPrefix: '[RemoteComputerPage]',
            });
          } else {
            throw new Error('Failed to establish remote session.');
          }
        }

        const resolvedSessionId = await ensureSession();
        console.error('[RemoteComputerPage] startStream:session-ready', {
          resolvedSessionId,
          effectiveAgentId,
        });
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
        await hydrateDesktopStream(resolvedSessionId, liveStreamStateAgentId);
        };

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
        try {
          await attemptStart();
        } catch (initialError) {
          const status =
            typeof (initialError as { status?: unknown })?.status === 'number'
              ? ((initialError as { status: number }).status as number)
              : null;
          if (status === 401 || isEncryptedEnvelopeErrorMessage(initialError)) {
            console.warn('[RemoteComputerPage] startStream:auth-retrying-after-401');
            setSessionId(null);
            setHydratedStream(null);
            setStreamId(null);
            const repairedByAuthGate = await refreshAuthGate({ silent: true }).catch(() => false);
            if (!repairedByAuthGate) {
              await runtimeAPI.checkAuth(sessionId ?? undefined).catch(() => null);
              await ensureRemoteBrowserSession().catch(() => false);
            }
            await attemptStart();
          } else {
            throw initialError;
          }
        }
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
    effectiveDeviceId,
    effectiveWorkspaceId,
    explicitAgentId,
    ensureSession,
    refreshAuthGate,
    hydrateDesktopStream,
    bypassMobileSurfaceAuthGate,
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
    if (!bypassMobileSurfaceAuthGate && (!effectiveAuthReady || effectiveRequiresTwoFactor)) {
      return;
    }
    if (!streamId && !starting && !error) {
      void startStream();
    }
  }, [
    bypassMobileSurfaceAuthGate,
    effectiveAuthReady,
    effectiveRequiresTwoFactor,
    error,
    mobileAuthReady,
    mobileBridgeReady,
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
        if (canonicalRemoteDeviceSurface && streamId) {
          console.warn(
            '[RemoteComputerPage] No hydrated desktop snapshot yet; keeping optimistic WebRTC stream mounted for canonical device surface',
            {
              sessionId,
              streamId,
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
    effectiveAgentId,
    effectiveDeviceId,
    hasResolvedStreamState,
    hydrateDesktopStream,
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

    if (activeStream) {
      return (
        <WebRTCLiveStreamWindow
          event={activeStream}
          variant="full"
          showControls
          onBack={handleRemoteSurfaceBackNavigation}
          forceWindowChrome={isMobileEmbed ? false : undefined}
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
