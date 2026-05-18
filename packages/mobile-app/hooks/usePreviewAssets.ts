import { useCallback, useMemo } from 'react';

import {
  APP_DOMAIN,
  REMOTE_ACCESS_API_URL,
  REMOTE_SURFACE_HOST_URL,
} from '../config/mobileRuntimeConfig';
import { arrayBufferToBase64, decryptPayload, isEncryptedEnvelope } from '../crypto';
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
  buildPreviewAssetHeaders: () => Record<string, string>;
  buildProtectedAssetImageHeaders: () => Record<string, string>;
  ensurePreviewAesKey: () => Uint8Array | null;
  previewDebug: (message: string, details?: Record<string, unknown>) => void;
};

const DEVICE_API_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const buildDeviceApiOrigin = (deviceId: string | null | undefined): string | null => {
  const normalizedDeviceId =
    typeof deviceId === 'string' ? deviceId.trim().toLowerCase() : '';
  if (!normalizedDeviceId || !DEVICE_API_LABEL_PATTERN.test(normalizedDeviceId)) {
    return null;
  }
  const domain = APP_DOMAIN.trim().toLowerCase() || 'aglit.ai';
  return `https://${normalizedDeviceId}-api.${domain}`;
};

const resolveDeviceApiProtectedAssetUrl = (
  value: string | null | undefined,
  deviceId: string | null | undefined
): string | null => {
  const resolved = resolveRemoteProtectedAssetUrl(value);
  if (!resolved || !isProtectedSessionAssetUrl(resolved)) {
    return resolved;
  }
  const deviceApiOrigin = buildDeviceApiOrigin(deviceId);
  if (!deviceApiOrigin) {
    return resolved;
  }
  try {
    const parsed = new URL(resolved, REMOTE_ACCESS_API_URL);
    if (!/^\/remote-access\/api(?:\/|$)/i.test(parsed.pathname)) {
      return resolved;
    }
    const rebased = new URL(parsed.pathname, deviceApiOrigin);
    rebased.search = parsed.search;
    rebased.hash = parsed.hash;
    return rebased.toString();
  } catch {
    return resolved;
  }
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
      const requestHeaders = buildPreviewAssetHeaders();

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

      const responseClone = response.clone();
      const responseEncrypted = response.headers.get('x-aglit-encrypted') === '1';
      const contentTypeHeader = response.headers.get('content-type') ?? '';
      const normalizedContentType = contentTypeHeader.split(';')[0]?.trim() || 'image/png';
      previewDebug('preview asset response', {
        url: previewUrlWithRouting,
        status: response.status,
        encrypted: responseEncrypted,
        contentType: contentTypeHeader || null,
      });

      if (responseEncrypted || contentTypeHeader.includes('application/json')) {
        const payload = await response.json().catch(() => null);
        const decryptedPayload = isEncryptedEnvelope(payload)
          ? (() => {
              const aesKey = ensurePreviewAesKey();
              if (!aesKey) {
                console.warn('[preview] Missing AES key for encrypted preview payload', {
                  url: previewUrlWithRouting,
                });
                return null;
              }
              try {
                return decryptPayload(aesKey, payload);
              } catch (error) {
                console.warn('[preview] Failed to decrypt preview image payload:', error);
                return null;
              }
            })()
          : payload;

        const binaryPayload =
          decryptedPayload && typeof decryptedPayload === 'object'
            ? (decryptedPayload as Record<string, unknown>)
            : null;
        if (
          !binaryPayload ||
          binaryPayload._binary !== true ||
          typeof binaryPayload.data !== 'string'
        ) {
          try {
            const arrayBuffer = await responseClone.arrayBuffer();
            if (arrayBuffer.byteLength > 0) {
              return `data:${normalizedContentType};base64,${arrayBufferToBase64(arrayBuffer)}`;
            }
          } catch (fallbackError) {
            console.warn('[preview] Binary fallback failed for preview payload:', fallbackError, {
              url: previewUrlWithRouting,
              responseEncrypted,
              contentTypeHeader,
            });
          }
          console.warn('[preview] Preview payload missing binary frame data', {
            url: previewUrlWithRouting,
            responseEncrypted,
            contentTypeHeader,
            hasPayload: !!payload,
            decryptedType: decryptedPayload === null ? 'null' : typeof decryptedPayload,
          });
          return null;
        }

        const payloadContentType =
          typeof binaryPayload.contentType === 'string' &&
          binaryPayload.contentType.trim().length > 0
            ? binaryPayload.contentType.trim()
            : normalizedContentType;
        const dataUrl = `data:${payloadContentType};base64,${binaryPayload.data}`;
        previewDebug('decoded preview payload', {
          url: previewUrlWithRouting,
          payloadContentType,
          dataLength: binaryPayload.data.length,
          dataUrlLength: dataUrl.length,
          fromEncryptedEnvelope: isEncryptedEnvelope(payload),
        });
        return dataUrl;
      }

      try {
        const arrayBuffer = await response.arrayBuffer();
        if (arrayBuffer.byteLength === 0) {
          return null;
        }
        const base64 = arrayBufferToBase64(arrayBuffer);
        const dataUrl = `data:${normalizedContentType};base64,${base64}`;
        previewDebug('decoded raw preview bytes', {
          url: previewUrlWithRouting,
          contentType: normalizedContentType,
          byteLength: arrayBuffer.byteLength,
          dataUrlLength: dataUrl.length,
        });
        return dataUrl;
      } catch (error) {
        console.warn('[preview] Failed to read preview image bytes:', error);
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
