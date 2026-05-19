import { useCallback, useMemo } from 'react';
import type { MutableRefObject } from 'react';

import { arrayBufferToBase64 } from '../crypto';
import {
  ANDROID_GA_MEASUREMENT_ID,
  IOS_GA_MEASUREMENT_ID,
  WEB_GA_MEASUREMENT_ID,
} from '../config/mobileRuntimeConfig';
import { buildMobileRemoteSurfaceUrl } from '../lib/mobileRemoteRoutes';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import type { ActiveRemoteSurfaceTarget } from '../types/mobileApp';
import { buildMobileWebViewBridgeScript } from './useMobileWebViewBridgeScript';

type RemoteSurfaceSource = {
  uri: string;
  headers?: Record<string, string>;
};

type SigningKeysRecord = {
  privateKeyBase64?: string;
  publicKeyBase64?: string;
  algorithm?: string;
};

type EncryptionKeysRecord = {
  publicKeyBase64?: string;
  privateKeyBase64?: string;
  serverPublicKeyBase64?: string;
};

type UseMobileRemoteSurfaceOverlayStateProps = {
  activeRemoteSurface: ActiveRemoteSurfaceTarget | null;
  accessTokenVersion: number;
  accessTokenRef: MutableRefObject<string | null>;
  publicSessionIdRef: MutableRefObject<string | null>;
  csrfTokenRef: MutableRefObject<string | null>;
  spoofTokenRef: MutableRefObject<string | null>;
  remoteSessionTokenRef: MutableRefObject<string | null>;
  remoteSessionIdRef: MutableRefObject<string | null>;
  clientInstanceIdRef: MutableRefObject<string | null>;
  signingKeysRef: MutableRefObject<SigningKeysRecord | null>;
  encryptionKeysRef: MutableRefObject<EncryptionKeysRecord | null>;
  derivedAesKeyRef: MutableRefObject<ArrayBuffer | Uint8Array | null>;
  userEmail: string | null;
  spoofEmail?: string | null;
  remoteSessionCookieResetKey: number;
  buildAuthHeaders: (body?: unknown) => Record<string, string>;
  onCloseRemoteSurface: () => void;
};

const buildCookieBackedRemoteSurfaceHeaders = (
  publicSessionId: string | null,
  csrfToken: string | null
): Record<string, string> => {
  const sessionId = trimNonEmpty(publicSessionId);
  if (!sessionId) {
    return {};
  }
  const cookieParts = [`aglit_session_id=${encodeURIComponent(sessionId)}`];
  const headers: Record<string, string> = {
    Cookie: cookieParts.join('; '),
  };
  const normalizedCsrfToken = trimNonEmpty(csrfToken);
  if (normalizedCsrfToken) {
    cookieParts.push(`aglit_csrf_token=${encodeURIComponent(normalizedCsrfToken)}`);
    headers.Cookie = cookieParts.join('; ');
    headers['X-AGLIT-CSRF'] = normalizedCsrfToken;
  }
  return headers;
};

const trimNonEmpty = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const buildRemoteSurfaceTargetKey = (target: ActiveRemoteSurfaceTarget | null): string | null => {
  if (!target) {
    return null;
  }
  return JSON.stringify({
    agentId: target.agentId,
    sessionId: target.sessionId ?? null,
    workspaceId: target.workspaceId ?? null,
    surface: target.surface,
    deviceId: trimNonEmpty(target.deviceId),
    urlPath: target.urlPath ?? null,
    reloadNonce: target.reloadNonce ?? null,
  });
};

export function useMobileRemoteSurfaceOverlayState({
  activeRemoteSurface,
  accessTokenVersion,
  accessTokenRef,
  publicSessionIdRef,
  csrfTokenRef,
  spoofTokenRef,
  remoteSessionTokenRef,
  remoteSessionIdRef,
  clientInstanceIdRef,
  signingKeysRef,
  encryptionKeysRef,
  derivedAesKeyRef,
  userEmail,
  spoofEmail,
  remoteSessionCookieResetKey,
  buildAuthHeaders,
  onCloseRemoteSurface,
}: UseMobileRemoteSurfaceOverlayStateProps): {
  remoteSurfaceSource: RemoteSurfaceSource | null;
  remoteSurfaceBridgeScript: string;
  remoteSurfaceTargetKey: string | null;
  closeRemoteSurface: () => void;
} {
  const remoteSurfaceTargetKey = useMemo(
    () => buildRemoteSurfaceTargetKey(activeRemoteSurface),
    [activeRemoteSurface]
  );

  const remoteSurfaceSource = useMemo(() => {
    if (!activeRemoteSurface) {
      return null;
    }
    const uri = buildMobileRemoteSurfaceUrl({
      deviceId: activeRemoteSurface.deviceId,
      workspaceId: activeRemoteSurface.workspaceId,
      surface: activeRemoteSurface.surface,
      urlPath: activeRemoteSurface.urlPath,
      sessionId: activeRemoteSurface.sessionId,
      agentId: activeRemoteSurface.agentId,
    });
    const authHeaders = {
      ...buildCookieBackedRemoteSurfaceHeaders(publicSessionIdRef.current, csrfTokenRef.current),
      ...buildAuthHeaders(),
    };
    if (__DEV__) {
      console.log('[remote-surface] resolved source', {
        uri,
        deviceId: activeRemoteSurface.deviceId ?? null,
        workspaceId: activeRemoteSurface.workspaceId ?? null,
        surface: activeRemoteSurface.surface,
        hasCookieHeader: Boolean(authHeaders.Cookie),
        hasAuthorizationHeader: Boolean(authHeaders.Authorization || authHeaders.authorization),
      });
    }
    return Object.keys(authHeaders).length > 0 ? { uri, headers: authHeaders } : { uri };
  }, [
    accessTokenVersion,
    activeRemoteSurface?.deviceId,
    activeRemoteSurface?.reloadNonce,
    activeRemoteSurface?.agentId,
    activeRemoteSurface?.sessionId,
    activeRemoteSurface?.surface,
    activeRemoteSurface?.urlPath,
    activeRemoteSurface?.workspaceId,
    buildAuthHeaders,
    csrfTokenRef,
    publicSessionIdRef,
  ]);

  const remoteSessionIdToRestore = remoteSessionIdRef.current;
  const remoteSessionTokenToRestore = remoteSessionTokenRef.current;
  const publicSessionIdToRestore = publicSessionIdRef.current;
  const csrfTokenToRestore = csrfTokenRef.current;
  const signingKeysToRestore = signingKeysRef.current;
  const encryptionKeysToRestore = encryptionKeysRef.current;
  const clientInstanceIdToRestore = clientInstanceIdRef.current;
  const derivedAesKeyBase64ToRestore = derivedAesKeyRef.current
    ? arrayBufferToBase64(derivedAesKeyRef.current)
    : null;
  const remoteSurfaceBridgeScript = useMemo(() => {
    return buildMobileWebViewBridgeScript({
      currentAccessToken: spoofTokenRef.current || accessTokenRef.current,
      userEmail: spoofEmail ?? userEmail,
      publicSessionIdToRestore,
      csrfTokenToRestore,
      renderedChatTarget: activeRemoteSurface,
      surfaceMode: 'remote-control',
      parseCompositeAgentId,
      remoteSessionIdToRestore,
      remoteSessionTokenToRestore,
      remoteSessionCookieResetKey,
      clientInstanceIdToRestore,
      signingKeysToRestore,
      encryptionKeysToRestore,
      derivedAesKeyBase64: derivedAesKeyBase64ToRestore,
      webGaMeasurementId: WEB_GA_MEASUREMENT_ID,
      iosGaMeasurementId: IOS_GA_MEASUREMENT_ID,
      androidGaMeasurementId: ANDROID_GA_MEASUREMENT_ID,
    });
  }, [
    accessTokenRef,
    accessTokenVersion,
    activeRemoteSurface?.agentId,
    activeRemoteSurface?.deviceId,
    activeRemoteSurface?.reloadNonce,
    activeRemoteSurface?.sessionId,
    activeRemoteSurface?.surface,
    activeRemoteSurface?.urlPath,
    activeRemoteSurface?.workspaceId,
    clientInstanceIdToRestore,
    csrfTokenToRestore,
    derivedAesKeyBase64ToRestore,
    encryptionKeysToRestore,
    publicSessionIdToRestore,
    remoteSessionCookieResetKey,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    signingKeysToRestore,
    spoofEmail,
    spoofTokenRef,
    userEmail,
  ]);

  const closeRemoteSurface = useCallback(() => {
    onCloseRemoteSurface();
  }, [onCloseRemoteSurface]);

  return {
    remoteSurfaceSource,
    remoteSurfaceBridgeScript,
    remoteSurfaceTargetKey,
    closeRemoteSurface,
  };
}
