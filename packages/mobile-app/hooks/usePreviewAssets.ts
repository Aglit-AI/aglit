import { useCallback, useMemo } from 'react';

import {
  REMOTE_ACCESS_API_URL,
  REMOTE_SURFACE_HOST_URL,
} from '../config/mobileRuntimeConfig';
import {
  createRemoteSessionResponseDecoder,
  readRemoteSessionJsonResponse,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import {
  isProtectedSessionAssetUrl,
  resolveRemoteProtectedAssetUrl,
  resolveSessionAssetAgentIdFromUrl,
} from '../lib/mobilePreviewHelpers';

type UsePreviewAssetsProps = {
  activeRemoteDeviceId: string | null;
  accessTokenVersion: number;
  remoteSessionCookieResetKey: number;
  appendRemoteAccessDeviceId: (url: string, deviceIdOverride?: string | null) => string;
  buildPreviewAssetHeaders: (path: string) => Record<string, string>;
  buildProtectedAssetImageHeaders: () => Record<string, string>;
  ensurePreviewAesKey: () => Uint8Array | null;
  previewDebug: (message: string, details?: Record<string, unknown>) => void;
};

const resolveDeviceApiProtectedAssetUrl = (
  value: string | null | undefined,
  deviceId: string | null | undefined
): string | null => {
  void deviceId;
  const resolved = resolveRemoteProtectedAssetUrl(value);
  if (!resolved || !isProtectedSessionAssetUrl(resolved)) {
    return resolved;
  }
  return resolved;
};

export function usePreviewAssets(props: UsePreviewAssetsProps) {
  const {
    activeRemoteDeviceId,
    accessTokenVersion,
    remoteSessionCookieResetKey,
    appendRemoteAccessDeviceId,
    buildPreviewAssetHeaders,
    buildProtectedAssetImageHeaders,
    ensurePreviewAesKey,
    previewDebug,
  } = props;

  const chatLandingPreviewImageHeaders = useMemo(
    () => buildProtectedAssetImageHeaders(),
    [
      activeRemoteDeviceId,
      accessTokenVersion,
      buildProtectedAssetImageHeaders,
      remoteSessionCookieResetKey,
    ]
  );

  const resolveChatLandingProtectedAssetCacheKey = useCallback(
    (value?: string | null): string | null => {
      const normalized = resolveDeviceApiProtectedAssetUrl(value ?? undefined, activeRemoteDeviceId);
      if (!normalized || !isProtectedSessionAssetUrl(normalized)) {
        return null;
      }

      try {
        const resolvedUrl = resolveRemoteProtectedAssetUrl(normalized) ?? normalized;
        const parsed = new URL(resolvedUrl, REMOTE_SURFACE_HOST_URL);

        const nextSearchParams = new URLSearchParams();
        const agentId =
          parsed.searchParams.get('agentId') ||
          resolveSessionAssetAgentIdFromUrl(parsed.toString());
        if (agentId) {
          nextSearchParams.set('agentId', agentId);
        }
        const previewSource = parsed.searchParams.get('previewSource');
        if (previewSource) {
          nextSearchParams.set('previewSource', previewSource);
        }

        const query = nextSearchParams.toString();
        return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}`;
      } catch {
        return normalized;
      }
    },
    [activeRemoteDeviceId]
  );

  const resolveChatLandingRenderableAssetUrl = useCallback(
    (value?: string | null): string | undefined => {
      const normalized = resolveDeviceApiProtectedAssetUrl(value ?? undefined, activeRemoteDeviceId);
      if (!normalized) {
        return undefined;
      }
      if (!isProtectedSessionAssetUrl(normalized)) {
        return normalized;
      }

      const urlWithDeviceId = appendRemoteAccessDeviceId(normalized);
      try {
        const parsed = new URL(urlWithDeviceId);
        if (!parsed.searchParams.has('agentId')) {
          const agentId = resolveSessionAssetAgentIdFromUrl(urlWithDeviceId);
          if (agentId) {
            parsed.searchParams.set('agentId', agentId);
          }
        }
        if (!parsed.searchParams.has('previewSource')) {
          parsed.searchParams.set('previewSource', 'mobile_chat_landing');
        }
        return parsed.toString();
      } catch {
        return urlWithDeviceId;
      }
    },
    [activeRemoteDeviceId, appendRemoteAccessDeviceId]
  );

  const fetchChatPreviewDataUrl = useCallback(
    async (previewUrl: string): Promise<string | null> => {
      if (!previewUrl) {
        return null;
      }
      const previewUrlWithDevice = (() => {
        try {
          const parsed = new URL(previewUrl, REMOTE_ACCESS_API_URL);
          if (parsed.searchParams.has('deviceId')) {
            return parsed.toString();
          }
        } catch {
          // Fall through to the existing helper for non-URL inputs.
        }
        return appendRemoteAccessDeviceId(previewUrl);
      })();
      const previewUrlWithRouting = (() => {
        try {
          const parsed = new URL(previewUrlWithDevice);
          if (!parsed.searchParams.has('agentId')) {
            const agentId = resolveSessionAssetAgentIdFromUrl(previewUrlWithDevice);
            if (agentId) {
              parsed.searchParams.set('agentId', agentId);
            }
          }
          if (!parsed.searchParams.has('previewSource')) {
            parsed.searchParams.set('previewSource', 'mobile_recent_chats');
          }
          return parsed.toString();
        } catch {
          return previewUrlWithDevice;
        }
      })();
      const requestHeaders = buildPreviewAssetHeaders(previewUrlWithRouting);
      const aesKey = ensurePreviewAesKey();
      if (!aesKey) return null;
      const decodeResponse = createRemoteSessionResponseDecoder(aesKey, requestHeaders['x-aglit-request-nonce']);

      previewDebug('requesting preview asset', {
        url: previewUrlWithRouting,
        hasAuthHeader: Boolean(requestHeaders.Authorization),
        hasRemoteSession: Boolean(requestHeaders['X-Aglit-Remote-Session']),
      });

      let response: Response;
      try {
        response = await fetch(previewUrlWithRouting, {
          method: 'GET',
          headers: requestHeaders,
        });
      } catch (error) {
        console.warn('[preview] Failed to fetch preview image:', error, previewUrlWithRouting);
        return null;
      }

      if (!response.ok) {
        console.warn('[preview] Preview image request failed', {
          status: response.status,
          url: previewUrlWithRouting,
        });
        return null;
      }


      try {
        const payload = await readRemoteSessionJsonResponse<Record<string, unknown>>(response, decodeResponse);
        if (!payload || payload._binary !== true || payload.encoding !== 'base64' || typeof payload.data !== 'string') return null;
        const contentType = typeof payload.contentType === 'string' ? payload.contentType : 'image/png';
        return `data:${contentType};base64,${payload.data}`;
      } catch (error) {
        console.warn('[preview] Rejected unauthenticated preview response', error);
        return null;
      }
    },
    [appendRemoteAccessDeviceId, buildPreviewAssetHeaders, ensurePreviewAesKey, previewDebug]
  );

  return {
    chatLandingPreviewImageHeaders,
    resolveChatLandingProtectedAssetCacheKey,
    resolveChatLandingRenderableAssetUrl,
    fetchChatPreviewDataUrl,
  };
}
